import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import { sendMail } from "../../lib/mail.ts"
import { Refused, type Viewer } from "@openbelt/model"
import type { PushMessage, PushSubscription } from "./push.ts"
import { checkEmailRate } from "../../lib/rate.ts"
import { ENVIRONMENTS, type EnvRow, toEnvironment, type WorkspaceBase } from "./context.ts"

type AppsPushDeps = {
  readonly scheduleExpiry: (at: number) => Effect.Effect<void, never, Runtime.HoldingTurn>
  readonly pinnedEnvironments?:
    | (() => Effect.Effect<ReadonlyArray<string>, never, Runtime.HoldingTurn>)
    | undefined
}

export const openWorkspaceAppsPush = (base: WorkspaceBase, deps: AppsPushDeps) => {
  const { state, sql, kv, appDOs, config, app, previewLive, push, devices, people, panelOf } = base
  const { idleMs } = config

  const environment = Effect.fn("WorkspaceDO.environment")(function* (env: string) {
    const [row] = yield* (yield* sql.exec<EnvRow>(
      `${ENVIRONMENTS} WHERE e.name = ?`,
      env,
    )).toArray()

    return row === undefined ? null : toEnvironment(row)
  })

  const touch = Effect.fnUntraced(function* (env: string, by: string) {
    yield* sql.exec(
      "UPDATE environments SET touched = ?, touched_by = ? WHERE name = ?",
      Date.now(),
      by,
      env,
    )
  })

  /**
   * Book the expiry job for when the environment used longest ago would expire. A durable
   * callback, not the alarm itself: once an object registers callbacks, its one alarm is
   * the jobs', which moves or deletes one set by hand.
   */
  const schedule = Effect.fnUntraced(function* () {
    const pinned =
      deps.pinnedEnvironments === undefined ? [] : [...new Set(yield* deps.pinnedEnvironments())]

    const extraClause =
      pinned.length === 0 ? "" : ` WHERE name NOT IN (${pinned.map(() => "?").join(", ")})`

    const [row] = yield* (yield* sql.exec<{ oldest: number | null }>(
      `SELECT MIN(touched) AS oldest FROM environments${extraClause}`,
      ...pinned,
    )).toArray()

    if (row?.oldest !== null && row?.oldest !== undefined) {
      yield* deps.scheduleExpiry(Math.max(Date.now(), row.oldest + idleMs))
    }
  })

  const expire: () => Effect.Effect<void, never, Runtime.HoldingTurn> = Effect.fn(
    "WorkspaceDO.expire",
  )(function* () {
    const pinned =
      deps.pinnedEnvironments === undefined ? [] : [...new Set(yield* deps.pinnedEnvironments())]

    const extraClause =
      pinned.length === 0 ? "" : ` AND name NOT IN (${pinned.map(() => "?").join(", ")})`

    const idle = yield* (yield* sql.exec<{ name: string }>(
      `SELECT name FROM environments WHERE touched <= ?${extraClause}`,
      Date.now() - idleMs,
      ...pinned,
    )).toArray()

    for (const { name } of idle) {
      const members = yield* (yield* sql.exec<{ app_id: string }>(
        "SELECT app_id FROM environment_apps WHERE env = ?",
        name,
      )).toArray()

      const why = `expired: no deploys or writes in preview ${name} for ${Math.round(idleMs / 1000)} seconds`

      yield* Effect.forEach(members, (m) => appDOs.getByName(m.app_id).dropEnv(name, why, "-"))
      yield* sql.exec("DELETE FROM environment_apps WHERE env = ?", name)
      yield* sql.exec("DELETE FROM environments WHERE name = ?", name)
      state.storage.kv.delete(`preview-live:${name}`)
      yield* Effect.logInfo(`preview environment ${name} ${why}`)
    }

    yield* schedule()
  })

  /** The key a browser subscribes to the workspace's notifications with. */
  const pushKey = Effect.fn("WorkspaceDO.pushKey")(function* () {
    return yield* push.key()
  })

  /** `viewer` takes notifications on this device (a member only), or not any more (`device` null), or asks whether it does. */
  const pushDevice = Effect.fn("WorkspaceDO.pushDevice")(function* (
    viewer: Viewer,
    action: "subscribe" | "unsubscribe" | "status",
    device: PushSubscription,
  ) {
    const admission = yield* people.admit(viewer)

    if (admission.kind !== "member")
      return yield* new Refused({ message: "only the workspace's people take notifications" })

    const { email } = admission.person

    if (action === "subscribe") yield* push.subscribe(email, device)

    if (action === "unsubscribe") yield* push.unsubscribe(email, device.endpoint)

    return { on: yield* push.subscribed(email, device.endpoint) }
  })

  /**
   * An app's notification to `to` (the workspace's people, by email), on each device they turned notifications on for. Someone
   * not in the workspace is refused, so an app learns nothing it couldn't from the people list.
   */
  const notify = Effect.fn("WorkspaceDO.notify")(function* (
    appName: string,
    to: ReadonlyArray<string>,
    message: PushMessage,
    subject: string,
  ) {
    const emails = [...new Set(to.map((email) => email.trim().toLowerCase()))]

    for (const email of emails) {
      const standing = yield* people.standing(email)

      if (standing.status !== "active")
        return yield* new Refused({
          message: `${email} isn't one of the workspace's people: notify sends only to them`,
        })
    }

    const record = yield* app(appName)

    if (record === null) return yield* new Refused({ message: `there's no app "${appName}"` })

    const { on, not } = yield* push.allowed(record.id, emails)

    return { ...(yield* push.send(on, message, subject)), notOptedIn: not }
  })

  /**
   * An app's outbound email (ctx.email.send) to `message.to` (active workspace members only). Enforces durable per-app and
   * per-workspace hourly rate limits before sending through APP_MAILER (separate sender domain from sign-in codes).
   */
  const sendEmail = Effect.fn("WorkspaceDO.sendEmail")(function* (
    appName: string,
    workspaceLabel: string,
    message: {
      readonly to: ReadonlyArray<string>
      readonly subject: string
      readonly text: string
      readonly html?: string | undefined
      readonly replyTo?: string | undefined
      readonly headers?: Readonly<Record<string, string>> | undefined
    },
  ) {
    const emails = [...new Set(message.to.map((email) => email.trim().toLowerCase()))]

    for (const email of emails) {
      const standing = yield* people.standing(email)

      if (standing.status !== "active")
        return yield* new Refused({
          message: `${email} isn't an active member of this workspace: ctx.email.send only sends to active workspace members`,
        })
    }

    const record = yield* app(appName)

    if (record === null) return yield* new Refused({ message: `there's no app "${appName}"` })

    const over = checkEmailRate(state.storage, record.id, emails.length)

    if (over !== undefined)
      return yield* new Refused({
        message: `${over.scope} email rate limit exceeded (${over.max}/hour); retry after ${over.retryAfter}s`,
      })

    const wsTag = workspaceLabel !== "" ? workspaceLabel : state.id.toString()

    return yield* Runtime.away(
      sendMail(config.appMailer, {
        to: emails,
        subject: message.subject,
        text: message.text,
        html: message.html,
        fromName: `${appName} (${wsTag})`,
        replyTo: message.replyTo,
        headers: {
          ...message.headers,
          "Auto-Submitted": "auto-generated",
          "X-OpenBelt-App": `${wsTag}/${appName}`,
        },
      }),
    )
  })

  /** Where `viewer` stands with app `name`'s notifications; with `on`, their answer first (Allow, Not now, the panel's switch). */
  const pushApp = Effect.fn("WorkspaceDO.pushApp")(function* (
    viewer: Viewer,
    name: string,
    on: boolean | null,
  ) {
    const admission = yield* people.admit(viewer)

    if (admission.kind !== "member")
      return yield* new Refused({ message: "only the workspace's people take notifications" })

    const found = yield* panelOf(name, viewer)

    if (found === null || found.access === "none")
      return yield* new Refused({ message: `there's no app "${name}"` })

    const { email } = admission.person

    if (on !== null) yield* push.answer(email, found.record.id, on)

    return { state: yield* push.appState(email, found.record.id) }
  })

  const environments = Effect.fn("WorkspaceDO.environments")(function* (appId?: string) {
    const rows = yield* (yield* appId === undefined
      ? sql.exec<EnvRow>(`${ENVIRONMENTS} ORDER BY e.touched DESC`)
      : sql.exec<EnvRow>(
          `${ENVIRONMENTS} WHERE e.name IN (SELECT env FROM environment_apps WHERE app_id = ?) ORDER BY e.touched DESC`,
          appId,
        )).toArray()

    return rows.map(toEnvironment)
  })

  const join = Effect.fn("WorkspaceDO.join")(function* (
    env: string,
    appId: string,
    by: string,
    note: string | undefined,
  ) {
    if (previewLive(env) !== null) {
      kv.delete(`preview-live:${env}`)
      yield* Effect.logInfo(
        `preview environment ${env}: outside effects previewed again, as ${by} deployed into it`,
      )
    }

    yield* sql.exec(
      `INSERT INTO environments (name, note, touched, touched_by) VALUES (?, ?, ?, ?)
       ON CONFLICT (name) DO UPDATE SET note = COALESCE(?, note), touched = excluded.touched,
         touched_by = excluded.touched_by`,
      env,
      note ?? "",
      Date.now(),
      by,
      note ?? null,
    )
    yield* sql.exec(
      "INSERT OR IGNORE INTO environment_apps (env, app_id) VALUES (?, ?)",
      env,
      appId,
    )

    yield* schedule()

    return yield* environment(env)
  })

  const leaveEnv = Effect.fn("WorkspaceDO.leaveEnv")(function* (
    env: string,
    appId: string,
    why: string,
    trace: string,
  ) {
    yield* appDOs.getByName(appId).dropEnv(env, why, trace)
    yield* state.storage.transaction(
      Effect.gen(function* () {
        yield* sql.exec("DELETE FROM environment_apps WHERE env = ? AND app_id = ?", env, appId)

        const [left] = yield* (yield* sql.exec<{ n: number }>(
          "SELECT COUNT(*) AS n FROM environment_apps WHERE env = ?",
          env,
        )).toArray()

        if ((left?.n ?? 0) === 0) {
          yield* sql.exec("DELETE FROM environments WHERE name = ?", env)
          kv.delete(`preview-live:${env}`)
        }
      }),
    )
  })

  /** Whether `email` wants `appId`'s pages to reload automatically on deploy (default true). */
  const autoUpdate = Effect.fn("WorkspaceDO.autoUpdate")(function* (email: string, appId: string) {
    const [row] = yield* (yield* sql.exec<{ enabled: number }>(
      "SELECT enabled FROM app_auto_update WHERE email = ? AND app_id = ?",
      email,
      appId,
    )).toArray()

    return row?.enabled !== 0
  })

  /** Save whether `viewer` wants app `name` to reload automatically on deploy, for any member who can open it. */
  const setAutoUpdate = Effect.fn("WorkspaceDO.setAutoUpdate")(function* (
    name: string,
    viewer: Viewer,
    enabled: boolean,
  ) {
    const found = yield* panelOf(name, viewer)

    if (found === null || found.access === "none")
      return yield* new Refused({ message: `there's no app "${name}"` })

    yield* sql.exec(
      `INSERT INTO app_auto_update (email, app_id, enabled, changed) VALUES (?, ?, ?, ?)
       ON CONFLICT (email, app_id) DO UPDATE SET enabled = excluded.enabled, changed = excluded.changed`,
      viewer.email,
      found.record.id,
      enabled ? 1 : 0,
      new Date().toISOString(),
    )

    return enabled
  })

  /** `email`'s computers, each with where app `name` stands on it: what the app panel's Devices page lists. */
  const appDevices = Effect.fn("WorkspaceDO.appDevices")(function* (email: string, name: string) {
    return yield* devices.forApp(email, name)
  })

  /** From app `name`'s panel: `viewer`'s computer `id` should have it, or not. Answers the computers as appDevices does. */
  const setAppDevice = Effect.fn("WorkspaceDO.setAppDevice")(function* (
    name: string,
    viewer: Viewer,
    id: string,
    want: boolean,
  ) {
    const found = yield* panelOf(name, viewer)

    if (found === null || found.access === "none")
      return yield* new Refused({ message: `there's no app "${name}"` })

    yield* devices.want(viewer.email, id, name, want)

    return yield* devices.forApp(viewer.email, name)
  })

  return {
    environment,
    touch,
    schedule,
    expire,
    pushKey,
    pushDevice,
    notify,
    sendEmail,
    pushApp,
    environments,
    join,
    leaveEnv,
    autoUpdate,
    setAutoUpdate,
    appDevices,
    setAppDevice,
  }
}
