import type { Committed } from "./data-codec.ts"
import * as Runtime from "@openbelt/runtime"
import * as Config from "effect/Config"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Redacted from "effect/Redacted"
import { UPLOADS } from "../../lib/files.ts"
import { PURGER } from "../../lib/cdn.ts"
import { Checker, type CardAsk } from "../../plugins/contracts/index.ts"
import { openAnnouncer } from "./announce.ts"
import { openDataset } from "./data.ts"
import { openLive, type LiveRan, type SocketInfo } from "./live.ts"
import {
  aiEnabledOf,
  aiWebSearchOf,
  type AppLimitsOverride,
  envDataset,
  isOwnerSchedule,
  type Json,
  type LogLine,
  newTrace,
  Refused,
  type RunAuthority,
} from "@openbelt/model"
import {
  type AppOwnerScheduleFacts,
  ownerScheduleFactsOf,
  resolveOwnerScheduleRun,
} from "./owner-schedules.ts"
import { OWN_MANIFEST, OWN_MANIFEST_BYTES, PUBLIC_HOST, publicLabel } from "../../lib/public.ts"
import { triggerLabel } from "../../activity/hours.ts"
import { platformPlugins } from "../../plugins/kernel/index.ts"
import { openRealtime } from "./realtime.ts"
import { openSchedules, type Wanted } from "./schedules.ts"
import { openShots } from "./shots.ts"
import { REACH } from "../../lib/upstream-egress.ts"
import { openVersions, settingsOf } from "./versions.ts"
import { openCheckOps } from "./check-ops.ts"
import { createAppBase, type AppDataAccess } from "./context.ts"
import { openDataOps } from "./data-ops.ts"
import { openDeployOps } from "./deploy.ts"
import { openAppLifecycle } from "./lifecycle.ts"
import { openFunctionsOps } from "./functions-ops.ts"
import { openHooksSecrets } from "./hooks-secrets.ts"
import { openHttpHandlers } from "./http.ts"
import {
  aiCallableTools,
  type Announced,
  type CardText,
  CHANGES_DEFAULT_LIMIT,
  CHANGES_WAIT_MAX_S,
  CUT_OFF,
  cappedBody,
  drainBody,
  infoOf,
  joinHint,
  LISTED_COLLECTIONS,
  MAX_WRITE_BODY,
  publicHides,
  SocketTag,
  workspaceStub,
} from "./shared.ts"

export {
  CUT_OFF,
  cappedBody,
  drainBody,
  MAX_WRITE_BODY,
  joinHint,
  CHANGES_WAIT_MAX_S,
  CHANGES_DEFAULT_LIMIT,
}

export default class AppDO extends Runtime.DurableObject(
  "AppDO",
  Effect.gen(function* () {
    const state = yield* Runtime.DurableObjectState
    const checker = yield* Checker
    const loader = yield* Runtime.WorkerLoader

    const secretsKey = Redacted.value(
      yield* Config.Redacted("OPENBELT_SECRETS_KEY").pipe(Effect.orDie),
    )

    const reach = yield* REACH.pipe(Effect.orDie)

    const publicHost = yield* PUBLIC_HOST.pipe(Effect.orDie)

    const purger = yield* PURGER.pipe(Effect.orDie)

    const shotDelayMs =
      (yield* Config.Number("OPENBELT_SHOT_DELAY_SECONDS").pipe(
        Config.withDefault(10),
        Effect.orDie,
      )) * 1000

    const shotRefreshMs =
      (yield* Config.Number("OPENBELT_SHOT_REFRESH_SECONDS").pipe(
        Config.withDefault(300),
        Effect.orDie,
      )) * 1000

    // How long a page's tab may stay hidden before /sdk.js closes its socket (and opens it again once the tab is shown): an open
    // socket keeps its app in memory, about 1.8 MB, for as long as the tab is open (sdk.ts, "hidden").
    const hiddenMs =
      (yield* Config.Number("OPENBELT_HIDDEN_SOCKET_SECONDS").pipe(
        Config.withDefault(300),
        Effect.orDie,
      )) * 1000

    const uploads = (yield* UPLOADS.pipe(Effect.orDie)) === "on"

    return Effect.gen(function* () {
      const { sql, kv } = state.storage

      yield* sql.exec(`CREATE TABLE IF NOT EXISTS logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, level TEXT NOT NULL,
        trace TEXT NOT NULL, message TEXT NOT NULL)`)
      yield* sql.exec("CREATE INDEX IF NOT EXISTS logs_trace ON logs (trace, id)")

      yield* sql.exec(`CREATE TABLE IF NOT EXISTS environments (
        env TEXT PRIMARY KEY, version TEXT NOT NULL)`)

      // The app's uploaded files (files.ts holds their bytes): '' is the live app's, otherwise a preview environment's.
      yield* sql.exec(`CREATE TABLE IF NOT EXISTS files (
        id TEXT PRIMARY KEY, env TEXT NOT NULL, name TEXT, type TEXT NOT NULL, size INTEGER NOT NULL,
        sha256 TEXT NOT NULL, author TEXT NOT NULL, created TEXT NOT NULL)`)
      yield* sql.exec("CREATE INDEX IF NOT EXISTS files_env ON files (env, created)")
      yield* sql.exec("CREATE INDEX IF NOT EXISTS files_created ON files (created)")

      // How many files each upload link (file_upload_url) has stored or is storing: a link stores its count, then refuses.
      yield* sql.exec(
        "CREATE TABLE IF NOT EXISTS upload_links (id TEXT PRIMARY KEY, used INTEGER NOT NULL, created INTEGER NOT NULL)",
      )

      yield* sql.exec(`CREATE TABLE IF NOT EXISTS laters (
        env TEXT NOT NULL, key TEXT NOT NULL, fn TEXT NOT NULL, at INTEGER NOT NULL,
        version TEXT NOT NULL, trace TEXT NOT NULL, booking TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0, max_retries INTEGER NOT NULL DEFAULT 0,
        backoff TEXT NOT NULL DEFAULT 'exponential', state TEXT NOT NULL DEFAULT 'pending',
        next_at INTEGER NOT NULL DEFAULT 0, last_error TEXT,
        PRIMARY KEY (env, key))`)

      const laterCols = new Set(
        (yield* (yield* sql.exec<{ name: string }>("PRAGMA table_info(laters)")).toArray()).map(
          (c) => c.name,
        ),
      )

      for (const [col, def] of [
        ["attempts", "INTEGER NOT NULL DEFAULT 0"],
        ["max_retries", "INTEGER NOT NULL DEFAULT 0"],
        ["backoff", "TEXT NOT NULL DEFAULT 'exponential'"],
        ["state", "TEXT NOT NULL DEFAULT 'pending'"],
        ["next_at", "INTEGER NOT NULL DEFAULT 0"],
        ["last_error", "TEXT"],
      ] as const) {
        if (!laterCols.has(col)) yield* sql.exec(`ALTER TABLE laters ADD COLUMN ${col} ${def}`)
      }

      if (!laterCols.has("next_at"))
        yield* sql.exec("UPDATE laters SET next_at = at WHERE next_at = 0")
      yield* sql.exec("CREATE INDEX IF NOT EXISTS laters_booking ON laters (booking)")

      yield* state.setWebSocketAutoResponse("ping", "pong")

      const realtime = openRealtime(state.id.toString())

      yield* state.setWebSocketEphemeralHandler(realtime.handler)
      yield* Effect.addFinalizer(() => Effect.sync(() => realtime.stop()))

      const base = yield* createAppBase(state, loader, {
        secretsKey,
        reach,
        publicHost,
        purger,
        hiddenMs,
        uploads,
      })

      const { name, workspaceId, log, listeners, opened, functions } = base

      const dataOps = openDataOps(base, {
        access: () => access,
        bookSweep: () => bookSweep(),
        scheduleSweep: (graceMs) =>
          filesJob
            .schedule("sweep", { after: Duration.millis(graceMs), payload: {} })
            .pipe(Effect.orDie),
        functionsOf: (version) => functionsOps.functionsOf(version),
        functionCode: (version, fn) => functionsOps.functionCode(version, fn),
      })

      const filesJob: Runtime.Callback<Record<string, never>> = yield* Runtime.makeCallback(
        "files",
        () => dataOps.sweepFiles(),
        { retry: { delay: "10 minutes" } },
      )

      /** The sweep booked, unless one already is: uploads don't push it later. */
      const bookSweep = Effect.fnUntraced(function* () {
        if ((yield* filesJob.pending("sweep")).length > 0) return

        yield* filesJob
          .schedule("sweep", {
            after: Duration.millis(Runtime.fileLimits.orphanMs + 1000),
            payload: {},
          })
          .pipe(Effect.orDie)
      })

      const { setEventSubs, broadcast, announce, announceMany } = yield* openAnnouncer(base, {
        configOf: dataOps.configOf,
        mayRead: dataOps.mayRead,
        watched: () => watched,
      })

      /**
       * The workspace's name as its host has it, and the app's line: what its link preview cards say. Typed here: it asks WorkspaceDO, and
       * inferring that would go round in a circle (as with directoryEntry).
       */
      const cardText: (
        version?: string,
      ) => Effect.Effect<CardText | undefined, never, Runtime.HoldingTurn> = Effect.fnUntraced(
        function* (version?: string) {
          const workspace = workspaceId()
          const origin = kv.get<string>("origin") ?? ""

          if (workspace === undefined || !URL.canParse(origin)) return undefined

          const config = settingsOf(yield* versions.config(version))
          const record = yield* workspaceStub(workspace).app(name())

          return {
            workspace: new URL(origin).hostname.split(".")[0] ?? "",
            origin,
            config,
            description: config.description ?? record?.description ?? "",
          }
        },
      )

      const cardAsk = Effect.fnUntraced(function* (version?: string) {
        const text = yield* cardText(version)

        if (text === undefined) return null

        const ask: CardAsk = {
          app: name(),
          title: text.config.title ?? null,
          workspace: text.workspace,
          description: text.description,
          color:
            text.config.color === undefined
              ? null
              : { color: text.config.color.toLowerCase(), source: "config" },
        }

        return ask
      })

      const shots = yield* openShots(state.storage, {
        log,
        card: cardAsk,
        note: (trace, message) => {
          const ws = workspaceId()
          const line = Effect.logInfo(message).pipe(Effect.annotateLogs({ trace, app: name() }))

          return ws === undefined ? line : line.pipe(Effect.annotateLogs("workspace", ws))
        },
        live: () => versions.liveName(),
        envVersion: base.envVersion,
        taken: () => deployOps.listInWorkspace(),
        check: (target) => checker.check(target),
        delayMs: shotDelayMs,
        refreshMs: shotRefreshMs,
      })

      const appId = state.id.toString()

      const observed = yield* Runtime.makeCallback(
        "data-observers",
        Effect.fnUntraced(function* ({
          collection,
          document,
        }: {
          collection: string
          document: string
        }) {
          for (const observer of platformPlugins.dataObservers())
            if (observer.watches(appId, collection, document))
              yield* observer.changed(appId, collection, document)
        }),
      )

      const observe = Effect.fnUntraced(function* (changes: ReadonlyArray<Committed>) {
        const observers = platformPlugins.dataObservers()

        if (!observers.length) return

        for (const {
          change: { doc },
        } of changes) {
          if (!observers.some((o) => o.watches(appId, doc.collection, doc.id))) continue
          const payload = { collection: doc.collection, document: doc.id }
          yield* observed.schedule(JSON.stringify(payload), { at: Date.now(), payload })
        }
      })

      const live = yield* openDataset(state.storage, "live", {
        checkStorage: (_trace, addedBytes) => dataOps.storageCommit(addedBytes),
        log,
        announce: (change, origin): Announced =>
          Effect.andThen(
            Effect.andThen(announce(undefined, change, origin), shots.changed()),
            (kv.get<ReadonlyArray<string>>(LISTED_COLLECTIONS) ?? []).includes(
              change.doc.collection,
            )
              ? Effect.void
              : deployOps.listInWorkspace(),
          ),
        announceMany: (changes, origin): Announced => {
          const listed = kv.get<ReadonlyArray<string>>(LISTED_COLLECTIONS) ?? []
          const allListed = changes.every((c) => listed.includes(c.doc.collection))

          return Effect.andThen(
            Effect.andThen(announceMany(undefined, changes, origin), shots.changed()),
            allListed ? Effect.void : deployOps.listInWorkspace(),
          )
        },
        label: "",
        committed: (changes, trace, chain, origin, tree, aiDbOnly): Announced =>
          Effect.andThen(
            hooksSecrets.triggered(undefined, changes, trace, chain, origin, tree, aiDbOnly),
            observe(changes),
          ),
      })

      const envData = Effect.fnUntraced(function* (env: string) {
        const known = opened.get(env)

        if (known !== undefined) return known

        const made = yield* openDataset(state.storage, envDataset(env), {
          checkStorage: (_trace, addedBytes) => dataOps.storageCommit(addedBytes),
          log,
          announce: (change, origin): Announced => announce(env, change, origin),
          announceMany: (changes, origin): Announced => announceMany(env, changes, origin),
          label: `preview ${env} `,
          committed: (changes, trace, chain, origin, tree, aiDbOnly): Announced =>
            hooksSecrets.triggered(env, changes, trace, chain, origin, tree, aiDbOnly),
        })

        opened.set(env, made)

        return made
      })

      const dataOf = (env: string | undefined) =>
        env === undefined ? Effect.succeed(live) : envData(env)

      const wentLiveReload = Effect.fnUntraced(function* (from: string | null, version: string) {
        const publicBlock = settingsOf(yield* versions.config(version)).public
        const isPublic = publicBlock !== undefined
        const publicRealtime = publicBlock?.realtime === true

        realtime.setPublicEnabled(publicRealtime)

        if (!publicRealtime) realtime.revokePublic()

        if (!isPublic) {
          base.revokeWaiters((w) => w.audience === "public")

          for (const open of yield* state.getWebSockets()) {
            const tag = yield* open
              .getAttachment(SocketTag)
              .pipe(Effect.orElseSucceed(() => ({ dataset: "live", viewer: null })))

            if ("audience" in tag && tag.audience === "public") {
              yield* watched.closed(open)
              yield* open.close(4403, "app is no longer public")
            }
          }
        }

        const patch = yield* versions.patch(from, version)
        const workspaceText = JSON.stringify({ type: "reload", version, ...patch })

        const publicText = isPublic
          ? JSON.stringify({
              type: "reload",
              version,
              from: patch.from,
              changed: patch.changed === null ? null : patch.changed.filter((p) => !publicHides(p)),
              pages:
                patch.pages === null
                  ? null
                  : Object.fromEntries(
                      Object.entries(patch.pages).filter(([p]) => !publicHides(p)),
                    ),
            })
          : undefined

        for (const { socket, reader } of yield* listeners("live")) {
          const text = reader.audience === "public" ? publicText : workspaceText

          if (text === undefined) continue

          yield* socket.send(text).pipe(Effect.catchDefect(() => watched.closed(socket)))
        }
      })

      const blobGcJob: Runtime.Callback<Record<string, never>> = yield* Runtime.makeCallback(
        "blob-gc",
        () => Effect.asVoid(versions.sweepExternalBlobs()),
        { retry: { delay: "10 minutes" } },
      )

      const bookBlobGc = Effect.fnUntraced(function* (afterMs?: number) {
        if ((yield* blobGcJob.pending("sweep")).length > 0) return

        yield* blobGcJob
          .schedule("sweep", {
            after: Duration.millis(afterMs ?? Runtime.blobLimits.gcMs + 1000),
            payload: {},
          })
          .pipe(Effect.orDie)
      })

      const versions = yield* openVersions(state.storage, {
        appId: state.id.toString(),
        workspaceId,
        collections: (env) => Effect.flatMap(dataOf(env), (data) => data.counts()),
        envVersion: base.envVersion,
        limits: base.appLimits,
        bookBlobGc,
        checkStorage: () => dataOps.storageCommit(),
        name,
        log,
        wentLive: (version, from): Effect.Effect<void, never, Runtime.HoldingTurn> =>
          Effect.andThen(
            Effect.andThen(
              Effect.andThen(wentLiveReload(from, version), watched.aggregatesChanged(undefined)),
              schedules.sync(newTrace()),
            ),
            Effect.andThen(
              deployOps.listInWorkspace(),
              Effect.andThen(deployOps.purgeEdge(), deployOps.notePublic(version)),
            ),
          ),
        pinned: () => Effect.map(base.environments(), (rows) => rows.map((r) => r.version)),
        vet: functions.vet,
        checkPublish: Effect.fnUntraced(function* (by: string) {
          const origin = kv.get<string>("origin") ?? ""

          const workspace = URL.canParse(origin)
            ? (new URL(origin).hostname.split(".")[0] ?? "")
            : ""

          const wsId = base.workspaceId() ?? ""

          const host =
            publicHost !== "" && workspace !== ""
              ? `${publicLabel(name(), workspace)}.${publicHost}`
              : ""

          const before = yield* platformPlugins.hooks.triggerAway("app.publish.before", {
            workspace,
            workspaceId: wsId,
            app: name(),
            by,
            publicHost: host,
          })

          if (before.denyReason !== undefined) {
            yield* new Refused({ message: before.denyReason })
          }
        }),
        notifyPublished: Effect.fnUntraced(function* (by: string, version: string) {
          const origin = kv.get<string>("origin") ?? ""

          const workspace = URL.canParse(origin)
            ? (new URL(origin).hostname.split(".")[0] ?? "")
            : ""

          const wsId = base.workspaceId() ?? ""

          const host =
            publicHost !== "" && workspace !== ""
              ? `${publicLabel(name(), workspace)}.${publicHost}`
              : ""

          yield* platformPlugins.hooks.fire("app.publish.after", {
            workspace,
            workspaceId: wsId,
            app: name(),
            version,
            by,
            publicHost: host,
          })
        }),
      })

      realtime.setPublicEnabled(settingsOf(yield* versions.config()).public?.realtime === true)

      const access: AppDataAccess = { live, versions, envData, dataOf }

      const functionsOps = openFunctionsOps(base, {
        access: () => access,
        summaries: dataOps.summaries,
        list: dataOps.list,
        fitSchema: dataOps.fitSchema,
        storageFull: dataOps.storageFull,
        job: () => job,
        bookSweep: () => bookSweep(),
      })

      const hooksSecrets = openHooksSecrets(base, {
        access: () => access,
        schedules: () => schedules,
        job: () => job,
        execute: functionsOps.execute,
        functionCode: functionsOps.functionCode,
      })

      const watched = openLive({
        soon: (what, delayMs, effect) => state.ownEvent(what, effect, delayMs),
        run: (spec, charge) =>
          spec.kind === "aggregate"
            ? dataOps
                .readAggregate(
                  spec.env,
                  spec.name,
                  spec.audience === "public"
                    ? { audience: "public" }
                    : {
                        audience: "workspace",
                        me: spec.viewer?.email ?? null,
                        groups: spec.viewer?.groups ?? [],
                      },
                )
                .pipe(
                  Effect.map(({ result, collection }): LiveRan => ({
                    ok: true,
                    result,
                    reads: {
                      docs: [],
                      collections: [collection],
                      filtered: [],
                      everything: false,
                      clock: false,
                    },
                  })),
                  Effect.catchTag("Refused", (e) =>
                    Effect.succeed<LiveRan>({
                      ok: false,
                      error: e.message,
                      code: e.code ?? "invalid",
                    }),
                  ),
                  Effect.catchTag("Missing", (e) =>
                    Effect.succeed<LiveRan>({ ok: false, error: e.message, code: "missing" }),
                  ),
                )
            : spec.audience === "workspace"
              ? functionsOps.runQuery(spec, undefined)
              : functionsOps.publicQuery(spec, charge),
        sockets: Effect.fnUntraced(function* () {
          const found: Array<{ socket: Runtime.Socket; info: SocketInfo | undefined }> = []

          for (const socket of yield* state.getWebSockets()) {
            const tag = yield* socket.getAttachment(SocketTag).pipe(
              Effect.map(infoOf),
              Effect.orElseSucceed(() => undefined),
            )

            found.push({ socket, info: tag })
          }

          return found
        }),
        remember: (socket, kept) =>
          socket
            .setAttachment(SocketTag, {
              dataset: kept.dataset,
              audience: kept.audience,
              viewer: kept.viewer?.email ?? null,
              name: kept.viewer?.name ?? "",
              groups: kept.viewer?.groups ?? [],
              via: kept.via,
              watching: kept.watching,
              env: kept.env ?? null,
              address: kept.address ?? null,
            })
            .pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            ),
      })

      const schedules = yield* openSchedules(state.storage, state.id.toString(), {
        log,
        wanted: () =>
          Effect.map(versions.config(), (openbelt): Wanted =>
            openbelt.kind === "unreadable"
              ? openbelt
              : { kind: "read", schedules: openbelt.config.schedules ?? {} },
          ),
        run: Effect.fnUntraced(function* (fn, input, trace, due, key) {
          const openbelt = yield* versions.config()

          const scheduleSpec =
            openbelt.kind === "read" ? openbelt.config.schedules?.[fn] : undefined

          let ownerAuthority: RunAuthority | undefined

          if (isOwnerSchedule(scheduleSpec)) {
            if (!platformPlugins.ownerSchedules().enabled) {
              const reason = "owner-authorized schedules are disabled on this server"

              yield* log("warn", trace, `owner schedule ${fn} paused (did not run): ${reason}`)

              return { ok: false, ms: 0, error: reason }
            }

            const checked = yield* resolveOwnerScheduleRun({
              appId: state.id.toString(),
              workspace: base.workspaceOf().workspace,
              versions,
              kv: state.storage.kv,
              fn,
            })

            if (!checked.ok) {
              yield* log(
                "warn",
                trace,
                `owner schedule ${fn} paused (did not run): ${checked.reason}`,
              )

              return { ok: false, ms: 0, error: checked.reason }
            }

            ownerAuthority = checked.authority
          }

          return yield* functionsOps
            .execute({
              env: undefined,
              fn,
              input,
              caller: null,
              via: "schedule",
              origin: ownerAuthority,
              trace,
              key,
              schedule: due,
            })
            .pipe(
              Effect.map((ran) => ({
                ok: ran.ok,
                ms: ran.ms,
                error: ran.ok ? null : ran.error,
              })),
              Effect.catchTag("Missing", (e) =>
                Effect.succeed({ ok: false, ms: 0, error: e.message }),
              ),
            )
        }),
      })

      const job: Runtime.Callback<Json> = yield* Runtime.makeCallback("run", hooksSecrets.fireJob, {
        retry: { delay: "2 minutes" },
      })

      // A booking whose job is gone never runs, so its row would only hold its key (and count toward
      // MAX_LATERS) for good: a version without ctx.later drains "run" jobs, and rolling back to it
      // and forward again leaves the rows. Each is the job "later:<booking>".
      const bookedJobs = new Set((yield* job.pending("later:")).map((one) => one.id))

      const unbooked = yield* (yield* sql.exec<{ booking: string }>(
        "SELECT booking FROM laters",
      )).toArray()

      const orphans = unbooked.filter((one) => !bookedJobs.has(`later:${one.booking}`))

      for (const one of orphans)
        yield* sql.exec("DELETE FROM laters WHERE booking = ?", one.booking)

      if (orphans.length > 0)
        yield* log(
          "warn",
          newTrace(),
          `ctx.later: ${orphans.length} of this app's booked runs had no job left (a version without ctx.later drained them while OpenBelt was rolled back), so they won't run, and their keys are free to book again`,
        )

      const deployOps = openDeployOps(base, {
        realtime,
        access: () => access,
        shots: () => shots,
        watched: () => watched,
        schedules: () => schedules,
        job: () => job,
        broadcast,
        summaries: dataOps.summaries,
        functionsOf: functionsOps.functionsOf,
        storageFull: dataOps.storageFull,
      })

      // An app made before the workspace kept a directory, or whose entry didn't reach it, sends it once it wakes for anything: the apps in
      // use are in the directory first (WorkspaceDO asks the idle ones, slowly).
      const listJob = yield* Runtime.makeCallback("directory", () =>
        kv.get(LISTED_COLLECTIONS) === undefined ? deployOps.listInWorkspace() : Effect.void,
      )

      if (kv.get(LISTED_COLLECTIONS) === undefined && workspaceId() !== undefined)
        yield* listJob.schedule("list", { at: Date.now() + 2000, payload: {} }).pipe(Effect.orDie)

      const checkOps = openCheckOps(base, {
        access: () => access,
        shots: () => shots,
        schedules: () => schedules,
        summaries: dataOps.summaries,
        details: dataOps.details,
        functionDetails: functionsOps.functionDetails,
        skills: deployOps.skills,
        mayRead: dataOps.mayRead,
        readable: dataOps.readable,
        remixReading: dataOps.remixReading,
        storageFull: dataOps.storageFull,
      })

      const http = openHttpHandlers(base, {
        access: () => access,
        shots: () => shots,
        watched: () => watched,
        realtime,
        cardText,
        configOf: dataOps.configOf,
        readAggregate: dataOps.readAggregate,
        mayRead: dataOps.mayRead,
        list: dataOps.list,
        summaries: dataOps.summaries,
        schedules: () => schedules.list(),
        changesFor: dataOps.changesFor,
        writeOne: dataOps.writeOne,
        writeMany: dataOps.writeMany,
        writeProblem: dataOps.writeProblem,
        storageFull: dataOps.storageFull,
        publicOrigin: functionsOps.publicOrigin,
        execute: functionsOps.execute,
        executeHttp: functionsOps.executeHttp,
        deliver: hooksSecrets.deliver,
      })

      const lifecycleOps = openAppLifecycle(base, {
        watched: () => watched,
        realtime,
        schedules: () => schedules,
        directoryEntry: deployOps.directoryEntry,
      })

      return {
        deploy: deployOps.deploy,
        preview: deployOps.preview,
        promote: versions.promote,
        restore: deployOps.restore,
        movedSince: versions.movedSince,
        contents: versions.contents,
        diff: versions.diff,
        envVersion: base.envVersion,
        resetEnv: deployOps.resetEnv,
        dropEnv: deployOps.dropEnv,
        info: checkOps.info,
        studioSnapshot: checkOps.studioSnapshot,
        browserErrors: checkOps.browserErrors,
        disconnect: deployOps.disconnect,
        suspend: lifecycleOps.suspend,
        resume: lifecycleOps.resume,
        destroy: lifecycleOps.destroy,
        setEventSubs,
        shootSoon: shots.soon,
        shootNow: shots.now,
        shootDraft: shots.draft,
        refreshShot: shots.refresh,
        starterPicture: deployOps.starterPicture,
        entry: deployOps.directoryEntry,
        listing: deployOps.listing,
        picture: checkOps.picture,
        skills: deployOps.skillsMethod,
        skillFile: deployOps.skillFileMethod,
        functionsWithInput: functionsOps.functionsWithInput,
        call: hooksSecrets.callAs,
        runs: base.runs.list,
        runDetail: Effect.fn("AppDO.runDetail")(function* (runId: string) {
          const found = yield* base.runs.byId(runId)

          if (found === undefined) return null

          const [logs, related] = yield* Effect.all([
            checkOps.logs(found.view.trace, 50),
            base.runs.related(found.view.id, found.view.trace, found.parentTrace, 30),
          ])

          return {
            run: found.view,
            logs: logs.toReversed(),
            related: related.map((r) => ({ ...r, triggerLabel: triggerLabel(r.trigger) })),
          }
        }),
        hookSecret: hooksSecrets.hookSecret,
        setSecret: hooksSecrets.setSecret,
        secretFacts: hooksSecrets.secretFacts,
        widenedSecrets: hooksSecrets.widenedSecrets,
        unsetSecrets: hooksSecrets.unsetSecrets,
        sourceWarnings: deployOps.sourceWarnings,
        webhookRaces: deployOps.webhookRaces,
        exposedFunctions: functionsOps.exposedFunctions,
        hookTest: hooksSecrets.hookTest,
        inventory: checkOps.inventory,
        config: (version?: string) => Effect.map(versions.config(version), settingsOf),
        invalidCategory: (version?: string) =>
          Effect.map(versions.config(version), (stored) =>
            stored.kind === "read" ? (stored.invalidCategory ?? null) : null,
          ),
        /**
         * The live version's own web app manifest (`manifest.webmanifest` at its root) as text, or null when it ships none or one
         * over OWN_MANIFEST_BYTES (every install-manifest request parses it).
         */
        ownManifest: Effect.fn("AppDO.ownManifest")(function* () {
          const entry = (yield* versions.live())?.files.get(OWN_MANIFEST)
          const bytes = entry === undefined ? undefined : yield* versions.body(entry.hash)

          return bytes === undefined || bytes.length > OWN_MANIFEST_BYTES
            ? null
            : new TextDecoder().decode(bytes)
        }),
        panel: checkOps.panel,
        storeFacts: checkOps.storeFacts,
        publish: deployOps.publish,
        disconnectExcept: deployOps.disconnectExcept,
        publicPage: deployOps.publicPage,
        published: deployOps.published,
        remixSource: checkOps.remixSource,
        remixBlobs: checkOps.remixBlobs,
        blobsIn: checkOps.blobsIn,
        externalBlobsIn: versions.externalBlobsIn,
        haveHashes: versions.haveHashes,
        stageExternalBlob: versions.stageExternalBlob,
        getLimits: Effect.fn("AppDO.getLimits")(function* () {
          return {
            limits: base.appLimits.effective(),
            storage: yield* versions.storageUsage(),
          }
        }),
        setLimits: Effect.fn("AppDO.setLimits")(function* (
          patch: AppLimitsOverride,
          trace: string,
        ) {
          const limits = base.appLimits.set(patch)

          yield* log("info", trace, `operator updated app limits: ${JSON.stringify(patch)}`)

          return {
            limits,
            storage: yield* versions.storageUsage(),
          }
        }),
        clearLimits: Effect.fn("AppDO.clearLimits")(function* (trace: string) {
          const limits = base.appLimits.clear()

          yield* log("info", trace, "operator cleared per-app limit overrides")

          return {
            limits,
            storage: yield* versions.storageUsage(),
          }
        }),
        remixDocs: checkOps.remixDocs,
        remixDocsIn: checkOps.remixDocsIn,
        remixed: checkOps.remixed,
        remixesGone: checkOps.remixesGone,
        remixes: checkOps.remixes,
        secretsFound: deployOps.secretsFound,
        tools: deployOps.tools,
        aiMeta: Effect.fn("AppDO.aiMeta")(function* (env: string | undefined) {
          const version = env === undefined ? versions.liveName() : yield* base.envVersion(env)

          if (version === undefined) return null
          const openbelt = yield* versions.config(version)
          const cfg = settingsOf(openbelt)

          return {
            enabled: aiEnabledOf(cfg),
            webSearch: aiWebSearchOf(cfg),
            functions: aiCallableTools(cfg, base.name()),
          }
        }),
        ownerScheduleFacts: (): Effect.Effect<AppOwnerScheduleFacts, never, Runtime.HoldingTurn> =>
          ownerScheduleFactsOf(versions, state.storage.kv),
        fileMeta: dataOps.fileMeta,
        ownedByFunctions: dataOps.ownedByFunctions,
        list: dataOps.list,
        changes: dataOps.changes,
        cancelChanges: dataOps.cancelChanges,
        get: dataOps.get,
        remove: dataOps.remove,
        clear: dataOps.clear,
        writeMany: dataOps.writeMany,
        logs: checkOps.logs,
        note: (lvl: LogLine["level"], trace: string, message: string) => log(lvl, trace, message),
        fileAdded: dataOps.fileAdded,
        fileEnv: dataOps.fileEnv,
        filesPublic: dataOps.filesPublic,
        uploadLinkUse: dataOps.uploadLinkUse,
        uploadLinkGiveBack: dataOps.uploadLinkGiveBack,
        fileRemoved: dataOps.fileRemoved,
        filesList: dataOps.filesList,
        fetch: http.fetch,
        webSocketMessage: http.webSocketMessage,
        webSocketClose: http.webSocketClose,
      }
    })
  }).pipe(Effect.provide(Layer.suspend(() => platformPlugins.checker().layer))),
) {}
