import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import type { AppCategory } from "@openbelt/model/categories"
import {
  type AiFallbackAuth,
  classifierAvailable,
  classifyApp as runClassifier,
} from "../../lib/ai-classifier.ts"
import { deviceSql } from "./directory-model.ts"
import type { DirectoryEntry, Listed, PageAsk } from "./directory.ts"
import { type AgentApps, Refused, type StoredView, type Viewer } from "@openbelt/model"
import { personRate } from "../../lib/rate.ts"
import type { Needs } from "../../lib/words.ts"
import { openWorkspaceAppsPush } from "./apps-push.ts"
import { openWorkspaceAppsUsage } from "./apps-usage.ts"
import { APPS, EVERYONE, FILL_EVERY_MS, type Row, type WorkspaceBase } from "./context.ts"

export type WorkspaceAppsDeps = {
  readonly scheduleFill: (waitMs: number) => Effect.Effect<void, never, Runtime.HoldingTurn>
  readonly scheduleExpiry: (at: number) => Effect.Effect<void, never, Runtime.HoldingTurn>
  readonly onAppPrivate: (
    appName: string,
    appId: string,
  ) => Effect.Effect<void, never, Runtime.HoldingTurn>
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
  readonly onAppUpdated?:
    | ((appName: string, appId: string) => Effect.Effect<void, never, Runtime.HoldingTurn>)
    | undefined
  readonly pinnedEnvironments?:
    | (() => Effect.Effect<ReadonlyArray<string>, never, Runtime.HoldingTurn>)
    | undefined
}

export const openWorkspaceApps = (base: WorkspaceBase, deps: WorkspaceAppsDeps) => {
  const {
    state,
    sql,
    appDOs,
    config,
    appDirectory,
    app,
    standable,
    hiddenFrom,
    connections,
    people,
    joinAsks,
    seenFor,
    agentAppCounts,
    sidebarOf,
    panelOf,
  } = base

  const { aiConfig } = config

  const pushOps = openWorkspaceAppsPush(base, {
    scheduleExpiry: deps.scheduleExpiry,
    pinnedEnvironments: deps.pinnedEnvironments,
  })

  const usageOps = openWorkspaceAppsUsage(base)

  const aiFallback = (): AiFallbackAuth | null => {
    if (Option.isNone(aiConfig.apiKey)) return null

    const apiKey = Redacted.value(aiConfig.apiKey.value).trim()

    if (apiKey === "") return null

    const baseUrl = aiConfig.baseUrl.trim()

    return {
      apiKey,
      baseUrl:
        baseUrl === "" || baseUrl.includes("chatgpt.com") ? "https://api.openai.com/v1" : baseUrl,
      model: aiConfig.modelFast,
    }
  }

  const classifierEnabled = Effect.fn("WorkspaceDO.classifierEnabled")(function* () {
    return yield* classifierAvailable(aiFallback())
  })

  let classifyFailures = 0

  /**
   * Fill the directory in for apps made before it, without waking them all: first index every app's name and description from
   * the workspace's own table (no app woken), then ask one app at a time for its entry, slowly. Each app asked stays awake for its idle
   * time (10 minutes), so one every 2 seconds keeps at most about 300 awake for it; an app that wakes for anything else sends
   * its entry at once (app.ts), so the ones in use are filled in first. Once entries are present and a classifier is configured,
   * classify one uncategorized/untagged app per turn (still strictly one away per event).
   */
  const fill: () => Effect.Effect<void, never, Runtime.HoldingTurn> = Effect.fn("WorkspaceDO.fill")(
    function* () {
      const unindexed = yield* appDirectory.unindexed(500)

      yield* Effect.forEach(unindexed, (id) => appDirectory.reindex(id), { discard: true })

      const [id] = yield* appDirectory.unentered(1)

      if (id !== undefined) {
        const sent = yield* appDOs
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

        const wait = unindexed.length > 0 ? 100 : sent ? FILL_EVERY_MS : 60_000

        yield* deps.scheduleFill(wait)

        return
      }

      if (unindexed.length > 0) {
        yield* deps.scheduleFill(100)

        return
      }

      const fallback = aiFallback()

      if (!(yield* classifierAvailable(fallback)) || classifyFailures >= 5) return

      const [next] = yield* appDirectory.unclassified(1)

      if (next === undefined) return

      const classified = yield* Runtime.away(
        runClassifier(fallback, {
          name: next.name,
          title: next.title,
          description: next.description,
          collections: next.collections,
          functions: next.functions,
          skills: next.skills,
          tools: next.tools,
          snippet: next.snippet,
        }),
      )

      if (classified === null) {
        classifyFailures += 1

        if (classifyFailures < 5) yield* deps.scheduleFill(60_000)

        return
      }

      classifyFailures = 0
      yield* appDirectory.setClassification(next.id, {
        category: classified.category,
        tags: classified.tags,
        source: "auto",
        classifiedKey: next.key,
      })

      if ((yield* appDirectory.unclassified(1)).length > 0) yield* deps.scheduleFill(250)
    },
  )

  /** What an app's panel shows besides the app itself: its owner's name and its colour from the directory. */
  const panelAbout = Effect.fn("WorkspaceDO.panelAbout")(function* (
    id: string,
    owner: string,
    viewer: string | null = null,
    suggest = false,
  ) {
    const person = yield* people.find(owner).pipe(Effect.orElseSucceed(() => null))
    const entry = yield* appDirectory.listed(id)

    return {
      related: suggest && entry ? yield* appDirectory.related(entry, yield* seenFor(viewer)) : [],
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

    if (view !== "private") {
      yield* sql.exec("DELETE FROM owner_schedule_grants WHERE app_id = ?", found.record.id)
    }

    if (view === "private") {
      const allowed = [found.record.owner, ...(yield* people.admins())]

      yield* Effect.ignore(
        appDOs.getByName(found.record.id).disconnectExcept(allowed, "app is now private"),
      )
      yield* deps.onAppPrivate(name, found.record.id)
    }

    return found
  })

  const route = Effect.fn("WorkspaceDO.route")(function* (
    name: string,
    env: string | undefined,
    writer: string | undefined,
    viewer: Viewer | null,
    checked: boolean,
    caller?: string,
    rateWrite?: boolean,
  ) {
    const admission = checked ? { kind: "anonymous" as const } : yield* people.admit(viewer)

    const over =
      rateWrite !== undefined && admission.kind === "member"
        ? personRate(state.storage, admission.person.id, rateWrite)
        : null

    if (over !== null)
      return { admission, over, record: null, envMissing: false, inEnv: false, hidden: false }

    if (admission.kind !== "member" && admission.kind !== "anonymous")
      return { admission, over, record: null, envMissing: false, inEnv: false, hidden: false }

    const record = yield* app(name)

    // Nobody signed in (an open workspace) is a stranger to a private app, as no list names it to them:
    // it opens only for its owner's agents (MCP, check_app, whose sessions are `checked`).
    let hidden =
      record !== null &&
      (admission.kind === "member"
        ? yield* hiddenFrom(name, admission.person)
        : !checked && (yield* standable(name))?.view === "private")

    // Another member's app cannot act as a confused deputy to read or invoke a private app on behalf of its owner or an admin.
    // Sealed apps (active owner-schedule grant) refuse all cross-app callers, even another app owned by the same person.
    if (record !== null && !hidden && caller !== undefined && caller !== name) {
      const target = yield* standable(name)

      if (target?.sealed === true) {
        hidden = true
      } else if (target?.view === "private") {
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
      return { admission, over, record, envMissing: false, inEnv: false, hidden }

    const [found] = yield* (yield* sql.exec<{ member: number }>(
      "SELECT EXISTS (SELECT 1 FROM environment_apps WHERE env = ? AND app_id = ?) AS member FROM environments WHERE name = ?",
      env,
      record.id,
      env,
    )).toArray()

    if (found === undefined)
      return { admission, over, record, envMissing: true, inEnv: false, hidden }

    if (writer !== undefined && found.member === 1) yield* pushOps.touch(env, writer)

    return { admission, over, record, envMissing: false, inEnv: found.member === 1, hidden }
  })

  const apps = Effect.fn("WorkspaceDO.apps")(function* () {
    return yield* (yield* sql.exec<Row>(`${APPS} ORDER BY name`)).toArray()
  })

  /** The workspace's apps as a page's db.apps() lists them to `viewer` (an email; null for nobody signed in): the ones they can see. */
  const appsSeenBy = Effect.fn("WorkspaceDO.appsSeenBy")(function* (
    viewer: string | null,
    callerApp?: string,
    widgets = false,
  ) {
    const seen = yield* seenFor(viewer)

    const includeWidgets = widgets && viewer !== null && callerApp === undefined

    const projection = includeWidgets
      ? `, CASE WHEN ${deviceSql.widget} THEN
          CASE WHEN EXISTS (SELECT 1 FROM device_apps p WHERE p.app_id=a.id AND p.person=? AND p.target='widget')
          THEN 'installed' ELSE 'available' END END AS widget`
      : ""

    const restriction = callerApp === undefined ? "" : "AND (a.view != 'private' OR a.name = ?)"

    const listed = yield* (yield* sql.exec<
      Row & {
        title: string | null
        widget?: "installed" | "available" | null
      }
    >(
      `SELECT a.name, d.title, a.id, a.owner, a.created, a.description ${projection}
       FROM apps a LEFT JOIN directory d ON d.app_id=a.id
       WHERE (${seen.where}) ${restriction} ORDER BY a.name`,
      ...(includeWidgets ? [viewer] : []),
      ...seen.bindings,
      ...(callerApp === undefined ? [] : [callerApp]),
    )).toArray()

    if (callerApp === undefined) return listed

    return yield* Effect.filter(listed, (r) =>
      r.name === callerApp
        ? Effect.succeed(true)
        : Effect.map(usageOps.crossRead(callerApp, r.name), (blocked) => blocked === undefined),
    )
  })

  /** An app's entry in the workspace's directory, sent by the app itself (app.ts); none for a deleted app's id. */
  const list = Effect.fn("WorkspaceDO.list")(function* (appId: string, entry: DirectoryEntry) {
    const [known] = yield* (yield* sql.exec<{ name: string }>(
      "SELECT name FROM apps WHERE id = ?",
      appId,
    )).toArray()

    if (known !== undefined) {
      yield* appDirectory.put(appId, entry)

      if (entry.updated !== null && deps.onAppUpdated !== undefined)
        yield* deps.onAppUpdated(known.name, appId)

      if ((yield* classifierEnabled()) && (yield* appDirectory.unclassified(1)).length > 0) {
        classifyFailures = 0
        yield* deps.scheduleFill(250)
      }
    }
  })

  /** A page of the home page's gallery, and for an admin viewing it (`viewer`), who asked to join (joins.ts). */
  const gallery = Effect.fn("WorkspaceDO.gallery")(function* (
    asked: Omit<PageAsk, "seen">,
    shelf: number,
    viewer: string | null,
    appsScope: AgentApps = "every",
  ) {
    const seen = yield* seenFor(viewer, appsScope)

    const page = yield* appDirectory.page(
      {
        ...asked,
        seen,
      },
      viewer,
    )

    const admin = viewer !== null && (yield* people.standing(viewer)).admin

    const unopened =
      viewer === null
        ? []
        : yield* appDirectory.unopened(
            viewer,
            page.apps.map((item) => item.id),
          )

    const allApps =
      asked.collection === undefined &&
      asked.filter === undefined &&
      asked.q === "" &&
      asked.owner === undefined &&
      asked.category === undefined &&
      asked.offset === 0 &&
      page.apps.length === page.total
        ? page.apps
        : undefined

    const newest =
      asked.collection !== undefined || asked.owner !== undefined
        ? []
        : asked.filter === undefined &&
            asked.q === "" &&
            asked.category === undefined &&
            asked.sort === "created" &&
            asked.offset === 0
          ? page.apps.slice(0, shelf)
          : (yield* appDirectory.page(
              {
                q: "",
                sort: "created",
                offset: 0,
                limit: shelf,
                seen,
              },
              null,
            )).apps

    const categories = yield* appDirectory.categoryCounts(seen, asked.owner)

    return {
      ...page,
      availableDevices: viewer === null ? [] : yield* appDirectory.availableDevices(seen),
      categories,
      admin,
      /** Where the viewer's picture is shown from (the top bar), with the page's one call. */
      avatar: viewer === null ? null : yield* people.avatarOf(viewer),
      icon: yield* people.iconOf(),
      asks: admin ? yield* joinAsks.pending() : [],
      requests: admin ? yield* connections.askCount(yield* people.active(EVERYONE)) : 0,
      unopened,
      // The starters added here, for the Apps page's Starters tab and rail: in this call, not one more.
      starters: viewer === null ? {} : yield* deps.startersHere(viewer),
      taken: viewer === null ? {} : yield* deps.startersTaken(viewer),
      sidebar: yield* sidebarOf(viewer, seen, { newest, allApps }),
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

  /** Manually pin or clear an app's category and/or silent search tags (owner or workspace admin only). */
  const classifyApp = Effect.fn("WorkspaceDO.classifyApp")(function* (
    name: string,
    viewer: Viewer,
    update: {
      readonly category?: AppCategory | "auto" | null | undefined
      readonly tags?: ReadonlyArray<string> | "auto" | null | undefined
    },
  ) {
    const found = yield* panelOf(name, viewer)

    if (found === null || found.access === "none")
      return yield* new Refused({ message: `there's no app "${name}"` })

    if (found.access !== "manage")
      return yield* new Refused({
        message: "only the app's owner or a workspace admin can change its category or search tags",
      })

    const saved = yield* appDirectory.setClassification(found.record.id, {
      category: update.category,
      tags: update.tags,
      source: "manual",
    })

    if (!saved) {
      // App had no directory row yet; pull its entry first, then apply the manual pin.
      const entry = yield* appDOs.getByName(found.record.id).entry()

      yield* appDirectory.put(found.record.id, entry)
      yield* appDirectory.setClassification(found.record.id, {
        category: update.category,
        tags: update.tags,
        source: "manual",
      })
    }

    if (
      (update.category === "auto" || update.tags === "auto") &&
      (yield* classifierEnabled()) &&
      (yield* appDirectory.unclassified(1)).length > 0
    ) {
      classifyFailures = 0
      yield* deps.scheduleFill(100)
    }

    const listed = yield* appDirectory.listed(found.record.id)

    return {
      app: found.record.name,
      category: listed?.category ?? null,
      categorySource: listed?.categorySource ?? null,
      tags: listed?.tags ?? [],
      tagsSource: listed?.tagsSource ?? null,
    }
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

  return {
    ...pushOps,
    ...usageOps,
    fill,
    panelAbout,
    setView,
    route,
    apps,
    appsSeenBy,
    list,
    gallery,
    sidebar,
    deviceApps: Effect.fn("WorkspaceDO.deviceApps")(function* (viewer: string) {
      const seen = yield* seenFor(viewer)

      return {
        apps: yield* appDirectory.deviceList(viewer, seen),
        available: yield* appDirectory.availableDevices(seen),
      }
    }),
    pinApp,
    classifyApp,
    classifierEnabled,
    palette,
    findApps,
    recentApps,
    appsPage,
    skilledApps,
    agentPicks,
    agentAppCountsMethod,
  }
}
