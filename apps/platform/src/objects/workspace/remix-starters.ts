import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Schema from "effect/Schema"
import type { Listed } from "./directory.ts"
import { appUrl } from "@openbelt/model/hosts"
import { type AgentApps, type AppRecord, Refused, storedApps, WorkspaceId } from "@openbelt/model"
import { STARTER_WRITER, starterOf, startersList } from "./starters.ts"
import { platformPlugins } from "../../plugins/kernel/index.ts"
import type { WorkspaceBase } from "./context.ts"

export const openRemixStarters = (base: WorkspaceBase) => {
  const { state, sql, kv, appDOs, quota, appDirectory, app, standable, describe, seenFor } = base

  /**
   * Names claimed for a first deploy that hasn't landed: how many deploy_app calls are on it, and whether one landed. When the
   * last of them settles and none landed (each was refused), the name is given back, so a refused first deploy leaves no app.
   * Held in memory: after a restart in between, the name stays claimed, as every claim did before.
   */
  const firsts = new Map<string, { id: string; deploying: number; landed: boolean }>()

  const checkAppLimit = Effect.fnUntraced(function* () {
    const [counted] = yield* (yield* sql.exec<{ n: number }>(
      "SELECT COUNT(*) AS n FROM apps",
    )).toArray()

    yield* quota.checkAppLimit(counted?.n ?? 0)
  })

  const claimApp = Effect.fn("WorkspaceDO.claim")(function* (
    name: string,
    user: string,
    person: string,
    description: string | undefined,
    by: AgentApps,
    deploying = false,
    /** The app's id, for one built before it is claimed (a remix); a new one otherwise. */
    id: string = crypto.randomUUID(),
    previewOnly = false,
    expected?: { readonly id: string | undefined; readonly create: boolean },
  ) {
    const existing = yield* app(name)

    if (expected?.create && existing !== null) {
      return yield* new Refused({
        message: `The name "${name}" is taken. Choose another name or pull the existing app.`,
      })
    }

    if (expected?.id !== undefined && existing?.id !== expected.id) {
      return yield* new Refused({
        message: `"${name}" no longer matches this checkout. Back up local changes and pull again.`,
      })
    }

    if (existing !== null && existing.owner !== user) {
      const taken = yield* Effect.forEach([2, 3, 4, 5, 6, 7, 8, 9], (n) =>
        app(`${name}-${n}`).pipe(Effect.map((s) => (s === null ? `${name}-${n}` : undefined))),
      )

      const free = taken.find((n) => n !== undefined)
      const isPrivate = (yield* standable(name))?.view === "private"

      return yield* new Refused({
        message: isPrivate
          ? `the app name "${name}" is already taken, so you can't deploy over it. Pick another name${free === undefined ? "" : `, like "${free}"`}.`
          : `the app "${name}" belongs to ${existing.owner}, so you can't deploy over it. Pick another name${free === undefined ? "" : `, like "${free}"`}, or ask ${existing.owner} to deploy it.`,
      })
    }

    if (existing !== null) {
      if (!previewOnly)
        yield* sql.exec("UPDATE apps SET reach = ? WHERE name = ?", storedApps(by), name)

      const first = deploying ? firsts.get(name) : undefined
      const joined = first !== undefined && first.id === existing.id

      if (joined) first.deploying += 1

      if (description !== undefined) yield* describe(name, description)

      return {
        ...existing,
        description: description ?? existing.description,
        first: joined,
      }
    }

    yield* checkAppLimit()

    const record: AppRecord = {
      name,
      id,
      owner: user,
      created: new Date().toISOString(),
      description: description ?? "",
    }

    yield* sql.exec(
      "INSERT INTO apps (name, id, owner, owner_person, created, description, reach) VALUES (?, ?, ?, ?, ?, ?, ?)",
      record.name,
      record.id,
      record.owner,
      person,
      record.created,
      record.description,
      storedApps(previewOnly ? [name] : by),
    )
    yield* appDirectory.put(record.id, {
      updated: null,
      shot: null,
      tools: [],
      functions: [],
      collections: [],
    })

    if (deploying) firsts.set(name, { id: record.id, deploying: 1, landed: false })

    return { ...record, first: deploying }
  })

  /** A first deploy claim made has ended: `landed` unless it was refused. The last to end, with none landed, gives the name back. */
  const settleApp = Effect.fn("WorkspaceDO.settle")(function* (
    name: string,
    id: string,
    landed: boolean,
  ) {
    const first = firsts.get(name)

    if (first === undefined || first.id !== id) return

    first.deploying -= 1
    first.landed ||= landed

    if (first.deploying > 0) return

    firsts.delete(name)

    if (first.landed) return

    yield* state.storage.transaction(
      Effect.gen(function* () {
        yield* sql.exec("DELETE FROM apps WHERE name = ? AND id = ?", name, id)
        yield* sql.exec("DELETE FROM directory WHERE app_id = ?", id)
        yield* appDirectory.reindex(id)
      }),
    )
  })

  /** Which starter each app came from (addStarter), by the app's id. */
  const startersOf = () => kv.get<Readonly<Record<string, string>>>("starters") ?? {}

  /**
   * Each starter added here: the app it was added as (named otherwise when added so) and its owner, who with an admin may
   * remove it. A starter added twice (as tasks, then tasks-2) is its first app.
   */
  const startersHere = Effect.fn("WorkspaceDO.startersHere")(function* (
    viewer: string | null = null,
  ) {
    const from = startersOf()
    const seen = yield* seenFor(viewer)

    const apps = yield* (yield* sql.exec<{ name: string; id: string; owner: string }>(
      `SELECT a.name, a.id, a.owner FROM apps a WHERE ${seen.where} ORDER BY a.created DESC`,
      ...seen.bindings,
    )).toArray()

    return Object.fromEntries(
      apps.flatMap((a) =>
        from[a.id] === undefined ? [] : [[from[a.id], { app: a.name, owner: a.owner }] as const],
      ),
    )
  })

  /**
   * Each starter whose name an app not from it already has: that app, as the directory lists it, and the first free name to
   * add the starter as instead (journal-2, journal-3…).
   */
  const startersTaken = Effect.fn("WorkspaceDO.startersTaken")(function* (
    viewer: string | null = null,
  ) {
    const from = startersOf()
    const seen = yield* seenFor(viewer)
    const taken: Record<string, { readonly app: Listed; readonly free: string }> = {}

    for (const starter of startersList()) {
      const [there] = yield* (yield* sql.exec<{ id: string }>(
        `SELECT a.id FROM apps a WHERE a.name = ? AND (${seen.where})`,
        starter.name,
        ...seen.bindings,
      )).toArray()

      if (there === undefined || from[there.id] === starter.name) continue

      const entry = yield* appDirectory.listed(there.id)
      let n = 2

      while ((yield* app(`${starter.name}-${n}`)) !== null) n++

      if (entry !== null) taken[starter.name] = { app: entry, free: `${starter.name}-${n}` }
    }

    return taken
  })

  const addStarter = Effect.fn("WorkspaceDO.addStarter")(function* (
    starterName: string,
    name: string,
    owner: { readonly email: string; readonly person: string },
    origin: string,
    trace: string,
  ) {
    const starter = starterOf(starterName)

    if (starter === undefined)
      return yield* new Refused({
        message: `there's no starter "${starterName}": starter_list lists them (${startersList()
          .map((s) => s.name)
          .join(", ")})`,
      })

    const existing = yield* app(name)

    if (existing !== null) {
      if (existing.owner === owner.email && startersOf()[existing.id] === starter.name)
        return { added: false }

      const isPrivate = (yield* standable(name))?.view === "private"

      return yield* new Refused({
        message: isPrivate
          ? `there's already an app "${name}", so the ${starter.name} starter wasn't added: add it under another name, starter_add({ starter: "${starter.name}", app: "${name}-2" })`
          : `there's already an app "${name}" (${existing.owner}'s), so the ${starter.name} starter wasn't added: add it under another name, starter_add({ starter: "${starter.name}", app: "${name}-2" })`,
        said: `There's already an app called "${name}".`,
      })
    }

    const workspace = Schema.decodeUnknownSync(WorkspaceId)(state.id.toString())
    const workspaceName = URL.parse(origin)?.hostname.split(".")[0] ?? workspace

    const beforeStarter = yield* platformPlugins.hooks.triggerAway("deploy.before", {
      workspace: workspaceName,
      workspaceId: workspace,
      app: name,
      env: "live",
      by: owner.email,
    })

    if (beforeStarter.denyReason !== undefined)
      return yield* new Refused({ message: beforeStarter.denyReason })

    const record = yield* claimApp(name, owner.email, owner.person, undefined, "every", true)
    const target = appDOs.getByName(record.id)

    const deployed = yield* target
      .deploy(
        name,
        {
          files: starter.files,
          keepOthers: false,
          remove: [],
          edits: [],
          base: undefined,
          env: undefined,
          by: owner.email,
          trace,
          // A starter is OpenBelt's own app: what it reaches was reviewed with it.
          reach: true,
        },
        false,
        { workspace, origin },
      )
      .pipe(
        Effect.onExit((exit) =>
          record.first ? settleApp(name, record.id, Exit.isSuccess(exit)) : Effect.void,
        ),
      )

    kv.put("starters", { ...startersOf(), [record.id]: starter.name })

    yield* platformPlugins.hooks.fire("deploy.after", {
      workspace: workspaceName,
      workspaceId: workspace,
      app: name,
      version: deployed.version,
      env: "live",
      by: owner.email,
    })

    const { description } = yield* target.config()

    if (description !== undefined) yield* describe(name, description)

    yield* Effect.forEach(
      starter.seed,
      ({ collection, writes }) =>
        target.writeMany(
          undefined,
          collection,
          writes,
          { writer: STARTER_WRITER, rules: "bypass", testFor: null, groups: [] },
          trace,
        ),
      { discard: true },
    )

    yield* target.starterPicture(starter.name, appUrl(origin, name))
    yield* Effect.logInfo(`added the ${starter.name} starter as ${name} for ${owner.email}`).pipe(
      Effect.annotateLogs({
        trace,
        workspace,
        person: owner.email,
        app: name,
        event: "starter_added",
        starter: starter.name,
      }),
    )

    return { added: true }
  })

  return {
    claimApp,
    settleApp,
    startersHere,
    startersTaken,
    addStarter,
  }
}
