import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import { reaches, standingOf } from "../../auth/door.ts"
import { type AgentApps, decodeAgentApps, storedApps } from "@openbelt/model"
import { shutUntilClaimed } from "./trials.ts"
import type { WorkspaceBase } from "./context.ts"

export const openWorkspaceAppsUsage = (base: WorkspaceBase) => {
  const { state, sql, filesUsed, dataUsed, quota, standable, people, outsideOf } = base

  /** An app the public host may show: none in a trial nobody has claimed (trials.ts), whose apps open only in check_app. */
  const publicApp = Effect.fn("WorkspaceDO.publicApp")(function* (name: string) {
    if (shutUntilClaimed(state.storage) !== undefined) return null

    // A Personal workspace's apps are its own: the public host answers none of them until it upgrades.
    if (!(yield* quota.publicApps())) return null

    const found = yield* standable(name)

    if (found === null || found.view === "private") return null

    const [look] = yield* (yield* sql.exec<{ title: string | null }>(
      "SELECT title FROM directory WHERE app_id = ? LIMIT 1",
      found.record.id,
    )).toArray()

    return { ...found.record, title: look?.title ?? null }
  })

  /** Whether this workspace's apps may be public (its plan): the app panel asks before it makes one public. */
  const publicAppsAllowed = Effect.fn("WorkspaceDO.publicAppsAllowed")(function* () {
    return yield* quota.publicApps()
  })

  /** The first of `names` an agent holding `apps` for person `id` may not use, if any (door.ts reaches). */
  const outsideApps = Effect.fn("WorkspaceDO.outsideApps")(function* (
    appsArg: AgentApps,
    id: string,
    names: ReadonlyArray<string>,
  ) {
    if (appsArg === "every") return undefined

    const person = yield* people.find(id).pipe(Effect.orElseSucceed(() => null))

    return person === null ? names[0] : yield* outsideOf(appsArg, person, names)
  })

  /** Whether anyone made this workspace: it has people (the first admin, a token's) or apps. A made-up name has neither. */
  const inUse = Effect.fn("WorkspaceDO.inUse")(function* () {
    const [row] = yield* (yield* sql.exec<{ used: number }>(
      "SELECT EXISTS (SELECT 1 FROM people) OR EXISTS (SELECT 1 FROM apps) AS used",
    )).toArray()

    return row?.used === 1
  })

  const tokens = Effect.fn("WorkspaceDO.tokens")(function* () {
    const [row] = yield* (yield* sql.exec<{ n: number }>(
      "SELECT COUNT(*) AS n FROM api_tokens",
    )).toArray()

    return row?.n ?? 0
  })

  /**
   * App `name` and how person `id` stands to it (door.ts): they manage it, it's shared with them, or it isn't theirs to
   * see. Null when there's no such app.
   */
  const appStanding = Effect.fn("WorkspaceDO.appStanding")(function* (
    name: string,
    id: string,
    appsArg: AgentApps,
  ) {
    const found = yield* standable(name)

    if (found === null) return null

    const person = yield* people.find(id).pipe(Effect.orElseSucceed(() => null))
    const known = person === null || person.status === "removed" ? null : person

    return {
      record: found.record,
      view: found.view,
      sealed: found.sealed,
      standing: standingOf(known, found.owned),
      /** Whether the agent asking, holding `apps`, may use it (door.ts reaches). */
      reached: known !== null && reaches(appsArg, known, name, found.owned),
      /** Their workspace groups, which the app's rules can check ('editors' in groups). */
      groups: known?.groups ?? [],
    }
  })

  const uploadLimit = () => quota.uploadLimit(Runtime.fileLimits.workspace)

  const filesUsage = Effect.fn("WorkspaceDO.filesUsage")(function* () {
    const limit = yield* uploadLimit()

    return { workspaceBytes: yield* filesUsed(), workspaceLimit: limit === 0 ? null : limit }
  })

  /**
   * Room for `bytes` more of `appId`'s files, taken at once (so two uploads can't both fit in the last of it), or the workspace's use.
   * The room is a hold, `hold` (the file's id), for `holdMs`: the upload renews it while it runs, then settles it (stored) or drops
   * it (not). A process that dies mid-upload does neither, so its hold lapses by itself. Taking the same hold twice takes it once.
   */
  const filesReserve = Effect.fn("WorkspaceDO.filesReserve")(function* (
    appId: string,
    hold: string,
    bytes: number,
    holdMs: number,
  ) {
    const now = Date.now()

    // Holds lapsed a day ago are past any settle: an upload's partial file is swept long before.
    yield* sql.exec("DELETE FROM file_holds WHERE until < ?", now - 86_400_000)

    const [held] = yield* (yield* sql.exec<{ n: number }>(
      "SELECT COUNT(*) AS n FROM file_holds WHERE id = ? AND until > ?",
      hold,
      now,
    )).toArray()

    const used = yield* filesUsed()

    if ((held?.n ?? 0) > 0) return { ok: true as const, used, message: undefined }
    const cap = yield* quota.storageCap(yield* uploadLimit())

    if (cap.fromPlan) {
      const total = used + (yield* dataUsed())

      if (cap.limit > 0 && total + bytes > cap.limit)
        return {
          ok: false as const,
          used: total,
          limit: cap.limit,
          message: cap.refusal(total),
        }
    } else if (cap.limit > 0 && used + bytes > cap.limit) {
      return { ok: false as const, used, limit: cap.limit, message: undefined }
    }

    yield* sql.exec(
      "INSERT INTO file_holds (id, app_id, bytes, until) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET until = excluded.until",
      hold,
      appId,
      bytes,
      now + holdMs,
    )

    return { ok: true as const, used: used + bytes, message: undefined }
  })

  /** An upload under way keeps its hold another `holdMs`. */
  const filesRenew = Effect.fn("WorkspaceDO.filesRenew")(function* (hold: string, holdMs: number) {
    yield* sql.exec("UPDATE file_holds SET until = ? WHERE id = ?", Date.now() + holdMs, hold)
  })

  /** The upload under `hold` stored its file: the hold becomes `bytes` of its app's files. Settling it again changes nothing. */
  const filesSettle = Effect.fn("WorkspaceDO.filesSettle")(function* (hold: string, bytes: number) {
    const [settled] = yield* (yield* sql.exec<{ app_id: string }>(
      "DELETE FROM file_holds WHERE id = ? RETURNING app_id",
      hold,
    )).toArray()

    if (settled === undefined) return

    yield* sql.exec(
      "INSERT INTO file_usage (app_id, bytes) VALUES (?, ?) ON CONFLICT (app_id) DO UPDATE SET bytes = bytes + excluded.bytes",
      settled.app_id,
      bytes,
    )
  })

  /** The upload under `hold` stored nothing: its room is free again at once. */
  const filesUnhold = Effect.fn("WorkspaceDO.filesUnhold")(function* (hold: string) {
    yield* sql.exec("DELETE FROM file_holds WHERE id = ?", hold)
  })

  const dataReserve = Effect.fn("WorkspaceDO.dataReserve")(function* (
    appId: string,
    bytes: number,
    limit: number,
  ) {
    const [row] = yield* sql
      .exec<{ total: number; previous: number }>(
        "SELECT COALESCE(SUM(bytes), 0) AS total, COALESCE(MAX(CASE WHEN app_id = ? THEN bytes ELSE 0 END), 0) AS previous FROM data_usage",
        appId,
      )
      .pipe(Effect.flatMap((rows) => rows.toArray()))

    const dataTotal = (row?.total ?? 0) - (row?.previous ?? 0) + bytes
    const cap = yield* quota.storageCap(limit)

    if (cap.fromPlan) {
      const combined = dataTotal + (yield* filesUsed())

      if (cap.limit > 0 && combined > cap.limit && bytes > (row?.previous ?? 0))
        return {
          ok: false as const,
          total: combined,
          message: cap.refusal(combined),
        }
    } else if (cap.limit > 0 && dataTotal > cap.limit && bytes > (row?.previous ?? 0)) {
      return { ok: false as const, total: dataTotal, message: undefined }
    }

    yield* sql.exec(
      "INSERT INTO data_usage (app_id, bytes) VALUES (?, ?) ON CONFLICT (app_id) DO UPDATE SET bytes = excluded.bytes",
      appId,
      bytes,
    )

    return { ok: true as const, total: dataTotal, message: undefined }
  })

  const dataUsage = Effect.fn("WorkspaceDO.dataUsage")(function* (appId: string, bytes: number) {
    yield* sql.exec(
      "INSERT INTO data_usage (app_id, bytes) VALUES (?, ?) ON CONFLICT (app_id) DO UPDATE SET bytes = excluded.bytes",
      appId,
      bytes,
    )

    const [row] = yield* (yield* sql.exec<{ n: number | null }>(
      "SELECT SUM(bytes) AS n FROM data_usage",
    )).toArray()

    return row?.n ?? 0
  })

  /** `bytes` of `appId`'s files given back: an upload that didn't finish, or files deleted. */
  const filesRelease = Effect.fn("WorkspaceDO.filesRelease")(function* (
    appId: string,
    bytes: number,
  ) {
    yield* sql.exec(
      "UPDATE file_usage SET bytes = MAX(0, bytes - ?) WHERE app_id = ?",
      bytes,
      appId,
    )
  })

  const previewReach = Effect.fn("WorkspaceDO.previewReach")(function* (
    id: string,
    env: string,
    inheritLive = false,
  ) {
    const [row] = yield* (yield* sql.exec<{ reach: string | null; live: string }>(
      "SELECT e.reach,a.reach AS live FROM apps a LEFT JOIN environment_apps e ON a.id=e.app_id AND e.env=? WHERE a.id=?",
      env,
      id,
    )).toArray()

    const reach = row?.reach ?? (inheritLive ? row?.live : null)

    return reach ? { apps: decodeAgentApps(reach), changed: reach !== row?.live } : null
  })

  const publishReach = Effect.fn("WorkspaceDO.publishReach")(function* (
    id: string,
    scope: ReadonlyArray<string>,
  ) {
    yield* sql.exec("UPDATE apps SET reach=? WHERE id=?", storedApps(scope), id)
  })

  /**
   * Whether app `own`'s pages may read app `target` across (/a/<target>/): the apps of the agent that deployed `own` last, as
   * its owner holds them (door.ts reaches). Undefined when they may; else those apps, for the refusal.
   */
  const crossRead = Effect.fn("WorkspaceDO.crossRead")(function* (
    own: string,
    target: string,
    env?: string,
  ) {
    const [row] = yield* (yield* sql.exec<{
      id: string
      reach: string
      owner: string
      owner_person: string | null
    }>("SELECT id, reach, owner, owner_person FROM apps WHERE name = ?", own)).toArray()

    if (row === undefined) return undefined

    const limits =
      (env === undefined ? null : (yield* previewReach(row.id, env))?.apps) ??
      decodeAgentApps(row.reach)

    if (limits === "every") return undefined

    const found = yield* standable(target)
    const owner = { id: row.owner_person ?? "", email: row.owner }

    return reaches(limits, owner, target, found?.owned ?? null) ? undefined : limits
  })

  return {
    publicApp,
    publicAppsAllowed,
    outsideApps,
    inUse,
    tokens,
    appStanding,
    filesReserve,
    dataReserve,
    dataUsage,
    filesRelease,
    filesRenew,
    filesSettle,
    filesUnhold,
    filesUsage,
    previewReach,
    publishReach,
    crossRead,
  }
}
