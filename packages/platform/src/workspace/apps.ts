import * as Runtime from "../runtime/index.ts"
import { objectFileId } from "../runtime/object-id.ts"
import * as Effect from "effect/Effect"
import type { DirectoryEntry, Listed, PageAsk } from "../directory.ts"
import { reaches, standingOf } from "../door.ts"
import { type AgentApps, decodeAgentApps, Refused, type StoredView, type Viewer } from "../model.ts"
import type { PushMessage, PushSubscription } from "../push.ts"
import type { RemixedFrom } from "../remix.ts"
import { shutUntilClaimed } from "../trials.ts"
import type { Needs } from "../words.ts"
import {
  APPS,
  ENVIRONMENTS,
  type EnvRow,
  EVERYONE,
  FILL_EVERY_MS,
  JUMP_BACK_IN,
  type Row,
  toEnvironment,
  type WorkspaceBase,
} from "./context.ts"

export type WorkspaceAppsDeps = {
  readonly scheduleFill: (waitMs: number) => Effect.Effect<void, never, Runtime.HoldingTurn>
  readonly scheduleExpiry: (at: number) => Effect.Effect<void, never, Runtime.HoldingTurn>
  readonly remixedOf: () => Readonly<Record<string, RemixedFrom>>
  readonly startersHere: (
    viewer: string | null,
  ) => Effect.Effect<
    Record<string, { readonly app: string; readonly owner: string }>,
    never,
    Runtime.HoldingTurn
  >
  readonly startersTaken: (
    viewer: string | null,
  ) => Effect.Effect<
    Record<string, { readonly app: Listed; readonly free: string }>,
    never,
    Runtime.HoldingTurn
  >
}

export const openWorkspaceApps = (base: WorkspaceBase, deps: WorkspaceAppsDeps) => {
  const {
    state,
    sql,
    kv,
    appDOs,
    config,
    filesUsed,
    dataUsed,
    billing,
    appDirectory,
    app,
    standable,
    hiddenFrom,
    previewLive,
    push,
    devices,
    connections,
    people,
    joinAsks,
    seenFor,
    agentAppCounts,
    outsideOf,
    sidebarOf,
    panelOf,
  } = base

  const { idleMs } = config

  /**
   * Fill the directory in for apps made before it, without waking them all: first index every app's name and description from
   * the workspace's own table (no app woken), then ask one app at a time for its entry, slowly. Each app asked stays awake for its idle
   * time (10 minutes), so one every 2 seconds keeps at most about 300 awake for it; an app that wakes for anything else sends
   * its entry at once (app.ts), so the ones in use are filled in first.
   */
  const fill: () => Effect.Effect<void, never, Runtime.HoldingTurn> = Effect.fn("WorkspaceDO.fill")(
    function* () {
      const unindexed = yield* appDirectory.unindexed(500)

      yield* Effect.forEach(unindexed, (id) => appDirectory.reindex(id), { discard: true })

      const [id] = yield* appDirectory.unentered(1)

      const sent =
        id === undefined
          ? false
          : yield* appDOs
              .getByName(id)
              .entry()
              .pipe(
                Effect.flatMap((entry) => appDirectory.put(id, entry)),
                Effect.as(true),
                Effect.catchCause((cause) =>
                  Effect.logWarning(
                    `directory: app ${id} didn't send its entry; asked again later`,
                    cause,
                  ).pipe(Effect.as(false)),
                ),
              )

      if (id === undefined && unindexed.length === 0) return

      // More names to index: soon. An app asked: the next in 2 seconds. One that refused: a minute.
      const wait = unindexed.length > 0 ? 100 : sent ? FILL_EVERY_MS : 60_000

      yield* deps.scheduleFill(wait)
    },
  )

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
    const [row] = yield* (yield* sql.exec<{ oldest: number | null }>(
      "SELECT MIN(touched) AS oldest FROM environments",
    )).toArray()

    if (row?.oldest !== null && row?.oldest !== undefined) {
      yield* deps.scheduleExpiry(Math.max(Date.now(), row.oldest + idleMs))
    }
  })

  const expire: () => Effect.Effect<void, never, Runtime.HoldingTurn> = Effect.fn(
    "WorkspaceDO.expire",
  )(function* () {
    const idle = yield* (yield* sql.exec<{ name: string }>(
      "SELECT name FROM environments WHERE touched <= ?",
      Date.now() - idleMs,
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

  /** An app the public host may show: none in a trial nobody has claimed (trials.ts), whose apps open only in check_app. */
  const publicApp = Effect.fn("WorkspaceDO.publicApp")(function* (name: string) {
    if (shutUntilClaimed(state.storage) !== undefined) return null

    // A Personal workspace's apps are its own: the public host answers none of them until it upgrades.
    if (!(yield* billing.publicApps())) return null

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
    return yield* billing.publicApps()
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

  /** What an app's panel shows besides the app itself: its owner's name and its colour from the directory. */
  const panelAbout = Effect.fn("WorkspaceDO.panelAbout")(function* (
    id: string,
    owner: string,
    viewer: string | null = null,
  ) {
    const person = yield* people.find(owner).pipe(Effect.orElseSucceed(() => null))
    const entry = yield* appDirectory.listed(id)

    return {
      ownerName: person?.name ?? null,
      color: entry?.color ?? null,
      entry: entry ?? null,
      admin: viewer !== null && (yield* people.standing(viewer)).admin,
    }
  })

  /** Who can view app `name` in the workspace: only its owner or a workspace admin may change it. */
  const setView = Effect.fn("WorkspaceDO.setView")(function* (
    name: string,
    viewer: Viewer,
    view: StoredView,
  ) {
    const found = yield* panelOf(name, viewer)

    if (found === null || found.access === "none")
      return yield* new Refused({ message: `there's no app "${name}"` })

    if (found.access !== "manage")
      return yield* new Refused({
        message: `only the owner of "${name}" (${found.record.owner}) or a workspace admin may change who can view it`,
      })

    yield* sql.exec("UPDATE apps SET view = ? WHERE name = ?", view, name)

    if (view === "private") {
      const allowed = [found.record.owner, ...(yield* people.admins())]

      yield* Effect.ignore(
        appDOs.getByName(found.record.id).disconnectExcept(allowed, "app is now private"),
      )
    }

    return found
  })

  /**
   * Delete an app, asked by its owner or a workspace admin: first everything the workspace keeps about it (so it 404s at
   * once and a new app can take the name with nothing left over), then the app's own storage (its files, data, pages, jobs).
   * Activity logs (connection and tool calls) stay, as the workspace's history.
   */
  const deleteApp = Effect.fn("WorkspaceDO.deleteApp")(function* (
    name: string,
    viewer: Viewer,
    trace: string,
  ) {
    const found = yield* panelOf(name, viewer)

    if (found === null || found.access === "none")
      return yield* new Refused({ message: `there's no app "${name}"` })

    if (found.access !== "manage")
      return yield* new Refused({
        message: `only the owner of "${name}" (${found.record.owner}) or a workspace admin may delete it`,
      })

    const id = found.record.id

    // A remix that is deleted is no remix of its source any more: the source stops counting it, wherever it is.
    const { [id]: from, ...stillRemixes } = deps.remixedOf()

    if (from !== undefined) {
      kv.put("remixed", stillRemixes)
      yield* Effect.ignore(appDOs.getByName(from.id).remixesGone([id]))
    }

    const envs = yield* (yield* sql.exec<{ env: string }>(
      "SELECT env FROM environment_apps WHERE app_id = ?",
      id,
    )).toArray()

    yield* state.storage.transaction(
      Effect.gen(function* () {
        yield* sql.exec("DELETE FROM apps WHERE id = ?", id)
        yield* sql.exec("DELETE FROM file_usage WHERE app_id = ?", id)
        yield* sql.exec("DELETE FROM data_usage WHERE app_id = ?", id)
        yield* sql.exec("DELETE FROM environment_apps WHERE app_id = ?", id)
        yield* sql.exec("DELETE FROM visits WHERE app = ?", id)
        yield* sql.exec("DELETE FROM app_consents WHERE app = ?", id)
        yield* sql.exec("DELETE FROM app_asks WHERE app = ?", id)
        yield* sql.exec("DELETE FROM app_auto_update WHERE app_id = ?", id)
        yield* sql.exec("DELETE FROM app_pins WHERE app_id = ?", id)
        yield* sql.exec("DELETE FROM directory WHERE app_id = ?", id)

        // A preview environment with no app left in it goes too, as an expired one does.
        for (const { env } of envs) {
          const [left] = yield* (yield* sql.exec<{ n: number }>(
            "SELECT COUNT(*) AS n FROM environment_apps WHERE env = ?",
            env,
          )).toArray()

          if ((left?.n ?? 0) === 0) {
            yield* sql.exec("DELETE FROM environments WHERE name = ?", env)
            state.storage.kv.delete(`preview-live:${env}`)
          }
        }

        // The apps allowed to frame others are kept by name: a new app with this name doesn't inherit it.
        const embed = people.embedding()

        if (embed.includes(name))
          state.storage.kv.put("embed", JSON.stringify(embed.filter((n) => n !== name)))
      }),
    )

    yield* appDirectory.reindex(id)

    // The record goes first, so nothing routes to the app while it empties its storage: no page, data or function call
    // reaches it, and a second delete is told there's no such app.
    yield* appDOs.getByName(id).destroy(trace)

    // Out of memory too, so nothing it cached outlives it; its next wake (if any) finds an empty file.
    yield* Runtime.away(Effect.promise(() => Runtime.sleepActor(objectFileId("AppDO", id))))

    yield* Effect.logInfo(`app ${name} (${id}) deleted by ${viewer.email}`).pipe(
      Effect.annotateLogs({ trace }),
    )

    return { name, id }
  })

  const route = Effect.fn("WorkspaceDO.route")(function* (
    name: string,
    env: string | undefined,
    writer: string | undefined,
    viewer: Viewer | null,
    checked: boolean,
    caller?: string,
  ) {
    const admission = checked ? { kind: "anonymous" as const } : yield* people.admit(viewer)

    if (admission.kind !== "member" && admission.kind !== "anonymous")
      return { admission, record: null, envMissing: false, inEnv: false, hidden: false }

    const record = yield* app(name)

    // Nobody signed in (an open workspace, OPENBELT_SIGNIN=off) is a stranger to a private app, as no list names it to them:
    // under sign-in off it opens only for its owner's agents (MCP, check_app, whose sessions are `checked`).
    let hidden =
      record !== null &&
      (admission.kind === "member"
        ? yield* hiddenFrom(name, admission.person)
        : !checked && (yield* standable(name))?.view === "private")

    // Another member's app cannot act as a confused deputy to read or invoke a private app on behalf of its owner or an admin.
    if (record !== null && !hidden && caller !== undefined && caller !== name) {
      const targetView = (yield* standable(name))?.view

      if (targetView === "private") {
        const callerRecord = yield* app(caller)

        if (callerRecord === null || callerRecord.owner !== record.owner) hidden = true
      }
    }

    if (record !== null && !hidden && admission.kind === "member") {
      const person = admission.person.id
      const id = record.id

      yield* Effect.addFinalizer(() =>
        people
          .visited(person, id)
          .pipe(
            Effect.catchCause((cause) => Effect.logWarning("route: a visit wasn't saved", cause)),
          ),
      )
    }

    if (record === null || env === undefined)
      return { admission, record, envMissing: false, inEnv: false, hidden }

    const [found] = yield* (yield* sql.exec<{ member: number }>(
      "SELECT EXISTS (SELECT 1 FROM environment_apps WHERE env = ? AND app_id = ?) AS member FROM environments WHERE name = ?",
      env,
      record.id,
      env,
    )).toArray()

    if (found === undefined) return { admission, record, envMissing: true, inEnv: false, hidden }

    if (writer !== undefined && found.member === 1) yield* touch(env, writer)

    return { admission, record, envMissing: false, inEnv: found.member === 1, hidden }
  })

  const apps = Effect.fn("WorkspaceDO.apps")(function* () {
    return yield* (yield* sql.exec<Row>(`${APPS} ORDER BY name`)).toArray()
  })

  /** The workspace's apps as a page's db.apps() lists them to `viewer` (an email; null for nobody signed in): the ones they can see. */
  const appsSeenBy = Effect.fn("WorkspaceDO.appsSeenBy")(function* (
    viewer: string | null,
    callerApp?: string,
  ) {
    const seen = yield* seenFor(viewer)

    const listed = yield* (
      callerApp === undefined
        ? yield* sql.exec<Row & { title: string | null }>(
            `SELECT a.name, d.title, a.id, a.owner, a.created, a.description FROM apps a LEFT JOIN directory d ON d.app_id = a.id WHERE ${seen.where} ORDER BY a.name`,
            ...seen.bindings,
          )
        : yield* sql.exec<Row & { title: string | null }>(
            `SELECT a.name, d.title, a.id, a.owner, a.created, a.description FROM apps a LEFT JOIN directory d ON d.app_id = a.id WHERE (${seen.where}) AND (a.view != 'private' OR a.name = ?) ORDER BY a.name`,
            ...seen.bindings,
            callerApp,
          )
    ).toArray()

    if (callerApp === undefined) return listed

    return yield* Effect.filter(listed, (r) =>
      r.name === callerApp
        ? Effect.succeed(true)
        : Effect.map(crossRead(callerApp, r.name), (blocked) => blocked === undefined),
    )
  })

  /** An app's entry in the workspace's directory, sent by the app itself (app.ts); none for a deleted app's id. */
  const list = Effect.fn("WorkspaceDO.list")(function* (appId: string, entry: DirectoryEntry) {
    const [known] = yield* (yield* sql.exec<{ n: number }>(
      "SELECT COUNT(*) AS n FROM apps WHERE id = ?",
      appId,
    )).toArray()

    if ((known?.n ?? 0) > 0) yield* appDirectory.put(appId, entry)
  })

  /** A page of the home page's gallery, and for an admin viewing it (`viewer`), who asked to join (joins.ts). */
  const gallery = Effect.fn("WorkspaceDO.gallery")(function* (
    asked: Omit<PageAsk, "seen">,
    shelf: number,
    viewer: string | null,
  ) {
    const seen = yield* seenFor(viewer)

    const page = yield* appDirectory.page(
      {
        ...asked,
        seen,
      },
      viewer,
    )

    const admin = viewer !== null && (yield* people.standing(viewer)).admin

    const jump = viewer === null ? [] : yield* appDirectory.openedBy(viewer, JUMP_BACK_IN, seen)

    const allApps =
      asked.q === "" &&
      asked.owner === undefined &&
      asked.offset === 0 &&
      page.apps.length === page.total
        ? page.apps
        : undefined

    return {
      ...page,
      admin,
      /** Where the viewer's picture is shown from (the top bar), with the page's one call. */
      avatar: viewer === null ? null : yield* people.avatarOf(viewer),
      icon: yield* people.iconOf(),
      asks: admin ? yield* joinAsks.pending() : [],
      requests: admin ? yield* connections.askCount(yield* people.active(EVERYONE)) : 0,
      recent: yield* appDirectory.recent(
        shelf,
        new Date(Date.now() - 7 * 86_400_000).toISOString(),
        seen,
      ),
      jump,
      // Today's Most used and New: the apps most people opened, and the newest made.
      popular: (yield* appDirectory.page(
        {
          q: "",
          sort: "people",
          offset: 0,
          limit: shelf,
          seen,
        },
        null,
      )).apps,
      newest: (yield* appDirectory.page(
        {
          q: "",
          sort: "created",
          offset: 0,
          limit: shelf,
          seen,
        },
        null,
      )).apps,
      // The starters added here, for the Apps page's Starters tab and Just updated: in this call, not one more.
      starters: viewer === null ? {} : yield* deps.startersHere(viewer),
      taken: viewer === null ? {} : yield* deps.startersTaken(viewer),
      sidebar: yield* sidebarOf(viewer, seen, { opened: jump, allApps }),
    }
  })

  /** Sidebar data for any workspace page or framed app (GET /_sidebar). */
  const sidebar = Effect.fn("WorkspaceDO.sidebar")(function* (viewer: string | null) {
    const seen = yield* seenFor(viewer)
    const admin = viewer !== null && (yield* people.standing(viewer)).admin

    return {
      ...(yield* sidebarOf(viewer, seen)),
      admin,
      avatar: viewer === null ? null : yield* people.avatarOf(viewer),
      icon: yield* people.iconOf(),
    }
  })

  /** Pin or unpin an app in `viewer`'s workspace sidebar. */
  const pinApp = Effect.fn("WorkspaceDO.pinApp")(function* (
    name: string,
    viewer: Viewer,
    pinned: boolean,
  ) {
    const found = yield* panelOf(name, viewer)

    if (found === null || found.access === "none")
      return yield* new Refused({ message: `there's no app "${name}"` })

    yield* appDirectory.pin(viewer.email, found.record.id, pinned, new Date().toISOString())

    return { app: found.record.name, pinned }
  })

  /** ⌘K (palette.ts): the apps best matching `q` for `viewer`, the ones they use most, and whether they're an admin. */
  const palette = Effect.fn("WorkspaceDO.palette")(function* (
    q: string,
    limit: number,
    viewer: string | null,
  ) {
    const seen = yield* seenFor(viewer)

    return {
      // With nothing typed, the apps most people opened: what someone who has opened none yet sees first.
      apps: (yield* appDirectory.page(
        {
          q,
          sort: "people",
          offset: 0,
          limit,
          seen,
        },
        viewer,
      )).apps,
      // Only with nothing typed: the palette keeps them while you type.
      used:
        viewer === null || q.trim() !== "" ? [] : yield* appDirectory.usedBy(viewer, limit, seen),
      admin: viewer !== null && (yield* people.standing(viewer)).admin,
    }
  })

  /** The few apps best matching `query` (directory.ts find), among those `viewer` (a person's id) can see. */
  const findApps = Effect.fnUntraced(function* (
    viewer: string,
    query: string,
    limit: number,
    needs: Needs,
    appsArg: AgentApps,
    who?: { readonly owner: string; readonly person: string },
  ) {
    return yield* appDirectory.find(query, limit, yield* seenFor(viewer, appsArg), needs, who)
  })

  /** The `limit` apps updated most recently, then the ones the directory has no time for (in preview only, or not entered yet). */
  const recentApps = Effect.fn("WorkspaceDO.recentApps")(function* (
    viewer: string,
    limit: number,
    reached: AgentApps,
  ) {
    const { apps: listed } = yield* appDirectory.page(
      {
        q: "",
        sort: "updated",
        offset: 0,
        limit,
        seen: yield* seenFor(viewer, reached),
      },
      null,
    )

    return listed
  })

  /** A page of the workspace's apps for an agent: matching `q`, made by `owner`, in `sort` order, with how many there are. */
  const appsPage = Effect.fn("WorkspaceDO.appsPage")(function* (
    viewer: string,
    ask: Omit<PageAsk, "seen">,
    reached: AgentApps,
  ) {
    return yield* appDirectory.page({ ...ask, seen: yield* seenFor(viewer, reached) }, null)
  })

  const skilledApps = Effect.fn("WorkspaceDO.skilledApps")(function* (
    viewer: string,
    offset: number,
    limit: number,
    reached: AgentApps,
  ) {
    return yield* appDirectory.skilled(offset, limit, yield* seenFor(viewer, reached))
  })

  /**
   * A page of the apps person `viewer` (an id) picks from for an agent: those they can use, or with `yours` those they own,
   * holding `q` (directory.ts picks). With `names`, every match's name alone (up to PICK_ALL), for Pick all.
   */
  const agentPicks = Effect.fn("WorkspaceDO.agentPicks")(function* (
    viewer: string,
    ask: {
      readonly q: string
      readonly yours: boolean
      readonly offset: number
      readonly limit: number
    },
  ) {
    const seen = yield* seenFor(viewer, ask.yours ? "yours" : "every")

    return yield* appDirectory.picks({ q: ask.q, offset: ask.offset, limit: ask.limit, seen })
  })

  /** How many apps person `viewer` (an id) can use, and how many of them they own: the counts the agent choices show. */
  const agentAppCountsMethod = Effect.fn("WorkspaceDO.agentAppCounts")(function* (viewer: string) {
    return yield* agentAppCounts(viewer)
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
      standing: standingOf(known, found.owned),
      /** Whether the agent asking, holding `apps`, may use it (door.ts reaches). */
      reached: known !== null && reaches(appsArg, known, name, found.owned),
    }
  })

  /** Room for `bytes` more of `appId`'s files, taken at once (so two uploads can't both fit in the last of it), or the workspace's use. */
  const filesReserve = Effect.fn("WorkspaceDO.filesReserve")(function* (
    appId: string,
    bytes: number,
    limit: number,
  ) {
    const used = yield* filesUsed()
    const cap = yield* billing.storageCap(limit)

    if (cap.fromPlan) {
      const total = used + (yield* dataUsed())

      if (cap.limit > 0 && total + bytes > cap.limit)
        return {
          ok: false as const,
          used: total,
          message: billing.storageRefusalMessage(cap.spec, total),
        }
    } else if (cap.limit > 0 && used + bytes > cap.limit) {
      return { ok: false as const, used, message: undefined }
    }

    yield* sql.exec(
      "INSERT INTO file_usage (app_id, bytes) VALUES (?, ?) ON CONFLICT (app_id) DO UPDATE SET bytes = bytes + excluded.bytes",
      appId,
      bytes,
    )

    return { ok: true as const, used: used + bytes, message: undefined }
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
    const cap = yield* billing.storageCap(limit)

    if (cap.fromPlan) {
      const combined = dataTotal + (yield* filesUsed())

      if (cap.limit > 0 && combined > cap.limit && bytes > (row?.previous ?? 0))
        return {
          ok: false as const,
          total: combined,
          message: billing.storageRefusalMessage(cap.spec, combined),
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

  /** Each app's files' bytes, most first, with the app's name. */
  const filesUsage = Effect.fn("WorkspaceDO.filesUsage")(function* () {
    return yield* (yield* sql.exec<{ app: string; bytes: number }>(
      "SELECT COALESCE(apps.name, file_usage.app_id) AS app, file_usage.bytes AS bytes FROM file_usage LEFT JOIN apps ON apps.id = file_usage.app_id WHERE file_usage.bytes > 0 ORDER BY file_usage.bytes DESC",
    )).toArray()
  })

  /**
   * Whether app `own`'s pages may read app `target` across (/a/<target>/): the apps of the agent that deployed `own` last, as
   * its owner holds them (door.ts reaches). Undefined when they may; else those apps, for the refusal.
   */
  const crossRead = Effect.fn("WorkspaceDO.crossRead")(function* (own: string, target: string) {
    const [row] = yield* (yield* sql.exec<{
      reach: string
      owner: string
      owner_person: string | null
    }>("SELECT reach, owner, owner_person FROM apps WHERE name = ?", own)).toArray()

    if (row === undefined) return undefined

    const limits = decodeAgentApps(row.reach)

    if (limits === "every") return undefined

    const found = yield* standable(target)
    const owner = { id: row.owner_person ?? "", email: row.owner }

    return reaches(limits, owner, target, found?.owned ?? null) ? undefined : limits
  })

  return {
    fill,
    environment,
    touch,
    schedule,
    expire,
    pushKey,
    pushDevice,
    notify,
    pushApp,
    environments,
    join,
    publicApp,
    publicAppsAllowed,
    autoUpdate,
    setAutoUpdate,
    appDevices,
    setAppDevice,
    panelAbout,
    setView,
    deleteApp,
    route,
    apps,
    appsSeenBy,
    list,
    gallery,
    sidebar,
    pinApp,
    palette,
    findApps,
    recentApps,
    appsPage,
    skilledApps,
    agentPicks,
    agentAppCountsMethod,
    outsideApps,
    inUse,
    tokens,
    appStanding,
    filesReserve,
    dataReserve,
    dataUsage,
    filesRelease,
    filesUsage,
    crossRead,
  }
}
