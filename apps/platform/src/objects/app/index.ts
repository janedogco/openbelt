import * as Runtime from "@openbelt/runtime"
import * as Config from "effect/Config"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Redacted from "effect/Redacted"
import { AI_CONFIG } from "../../ai/index.ts"
import { UPLOADS } from "../../lib/files.ts"
import { type CardAsk } from "../../check/cards.ts"
import { PURGER } from "../../lib/cdn.ts"
import { Checker } from "../../check/index.ts"
import { openDataset } from "./data.ts"
import { openLive, type LiveRan, type SocketInfo } from "./live.ts"
import {
  type ActiveEventSub,
  buildWebhookHeaders,
  DELIVERY_TIMEOUT_MS,
  pinnedWebhookPost,
  wants,
} from "../../connections/mcp-events.ts"
import {
  aiEnabledOf,
  aiWebSearchOf,
  type Change,
  type DatasetName,
  envDataset,
  isOwnerSchedule,
  type Json,
  type LogLine,
  newTrace,
  type RunAuthority,
  type WorkspaceId,
} from "@openbelt/model"
import {
  type AppOwnerScheduleFacts,
  ownerScheduleFactsOf,
  resolveOwnerScheduleRun,
} from "./owner-schedules.ts"
import { OWN_MANIFEST, OWN_MANIFEST_BYTES, PUBLIC_HOST } from "../../lib/public.ts"
import { openRealtime } from "./realtime.ts"
import { matchKey, UNREADABLE } from "@openbelt/model/rules"
import { openSchedules, type Wanted } from "./schedules.ts"
import { openShots } from "./shots.ts"
import { REACH } from "../../connections/upstream.ts"
import { openVersions, settingsOf } from "./versions.ts"
import { openCheckOps } from "./check-ops.ts"
import { createAppBase, type AppDataAccess } from "./context.ts"
import { openDataOps } from "./data-ops.ts"
import { openDeployOps } from "./deploy.ts"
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
  publicReads,
  SocketTag,
  toPage,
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

    const aiConfig = yield* AI_CONFIG.pipe(Effect.orDie)

    const uploads = (yield* UPLOADS.pipe(Effect.orDie)) === "on"

    return Effect.gen(function* () {
      const { sql, kv } = state.storage

      yield* sql.exec(`CREATE TABLE IF NOT EXISTS logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, level TEXT NOT NULL,
        trace TEXT NOT NULL, message TEXT NOT NULL)`)

      yield* sql.exec(`CREATE TABLE IF NOT EXISTS environments (
        env TEXT PRIMARY KEY, version TEXT NOT NULL)`)

      // The app's uploaded files (files.ts holds their bytes): '' is the live app's, otherwise a preview environment's.
      yield* sql.exec(`CREATE TABLE IF NOT EXISTS files (
        id TEXT PRIMARY KEY, env TEXT NOT NULL, name TEXT, type TEXT NOT NULL, size INTEGER NOT NULL,
        sha256 TEXT NOT NULL, author TEXT NOT NULL, created TEXT NOT NULL)`)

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

      yield* sql.exec("UPDATE laters SET next_at = at WHERE next_at = 0")

      yield* state.setWebSocketAutoResponse("ping", "pong")

      const realtime = openRealtime()

      yield* state.setWebSocketEphemeralHandler(realtime.handler)
      yield* Effect.addFinalizer(() => Effect.sync(() => realtime.stop()))

      const base = yield* createAppBase(state, loader, {
        secretsKey,
        reach,
        publicHost,
        purger,
        hiddenMs,
        aiConfig,
        uploads,
      })

      const { name, workspaceId, masked, log, listeners, wakeWaiters, opened, functions } = base

      const eventSealer = yield* Runtime.sealing(secretsKey)

      let activeEventSubs: ReadonlyArray<ActiveEventSub> =
        kv.get<ReadonlyArray<ActiveEventSub>>("events:subs") ?? []

      const setEventSubs = (subs: ReadonlyArray<ActiveEventSub>) =>
        Effect.sync(() => {
          activeEventSubs = subs

          if (subs.length === 0) kv.delete("events:subs")
          else kv.put("events:subs", subs)
        })

      type PendingEventDelivery = {
        readonly sub: ActiveEventSub
        readonly webhookId: string
        readonly payload: string
      }

      const deliverEventBatch = (wsId: WorkspaceId, batch: ReadonlyArray<PendingEventDelivery>) =>
        Effect.forEach(
          batch,
          Effect.fnUntraced(function* (item: PendingEventDelivery) {
            const secret = yield* eventSealer.open(item.sub.sealedSecret, item.sub.id)

            if (secret === undefined) return

            const headers = buildWebhookHeaders({
              secret,
              subscriptionId: item.sub.id,
              webhookId: item.webhookId,
              timestampSec: Math.floor(Date.now() / 1000),
              rawBody: item.payload,
            })

            if (headers === undefined) return

            const outcome = yield* pinnedWebhookPost({
              url: item.sub.url,
              reach,
              headers,
              body: item.payload,
              timeoutMs: DELIVERY_TIMEOUT_MS,
              readBody: false,
            })

            const report = Match.value(outcome).pipe(
              Match.discriminatorsExhaustive("kind")({
                ok: (o) =>
                  item.sub.consecutiveFailures > 0
                    ? { outcome: "ok" as const, detail: `HTTP ${o.status}` }
                    : undefined,
                gone: (o) => ({ outcome: "gone" as const, detail: `HTTP ${o.status}` }),
                retry: (o) => ({ outcome: "retry" as const, detail: o.detail }),
                redirect: (o) => ({
                  outcome: "permanent" as const,
                  detail: `redirect HTTP ${o.status}`,
                }),
                ssrf: (o) => ({ outcome: "permanent" as const, detail: o.detail }),
                permanent: (o) => ({ outcome: "permanent" as const, detail: o.detail }),
              }),
            )

            if (report !== undefined) {
              yield* workspaceStub(wsId)
                .eventDeliveryResult({
                  subId: item.sub.id,
                  webhookId: item.webhookId,
                  payload: item.payload,
                  outcome: report.outcome,
                  detail: report.detail,
                })
                .pipe(
                  Effect.catchCause((cause) =>
                    Effect.logWarning(
                      `mcp events: failed to report delivery outcome for ${item.sub.id}`,
                      cause,
                    ),
                  ),
                )
            }
          }),
          { concurrency: 16, discard: true },
        )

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

      const broadcast = Effect.fnUntraced(function* (
        dataset: DatasetName,
        message: Readonly<Record<string, Json>>,
      ) {
        const text = JSON.stringify(message)

        // A socket that closed before its close event arrived stops watching: the others still get it.
        for (const { socket } of yield* listeners(dataset))
          yield* socket.send(text).pipe(Effect.catchDefect(() => watched.closed(socket)))
      })

      const announce = Effect.fnUntraced(function* (
        env: string | undefined,
        change: Change,
        origin: RunAuthority,
      ) {
        const dataset = env === undefined ? "live" : envDataset(env)
        const out = toPage(change)
        const text = JSON.stringify({ type: "change", ...out })
        const stored = yield* dataOps.configOf(env)

        const reads =
          stored.kind === "unreadable"
            ? UNREADABLE
            : matchKey(stored.config.rules ?? {}, change.doc.collection)?.value.read

        const hidden = JSON.stringify({
          type: "change",
          op: "delete",
          doc: { ...change.doc, data: null },
        })

        for (const { socket, reader } of yield* listeners(dataset)) {
          const message =
            reader.audience === "public"
              ? (yield* dataOps.mayRead(env, reader, change.doc))
                ? JSON.stringify({ type: "change", ...out, doc: masked(out.doc) })
                : change.op !== "add" && publicReads(stored, change.doc.collection)
                  ? JSON.stringify({
                      type: "change",
                      op: "delete",
                      doc: { ...masked(change.doc), data: null },
                    })
                  : undefined
              : reads === undefined || (yield* dataOps.mayRead(env, reader, change.doc))
                ? text
                : change.op !== "add"
                  ? hidden
                  : undefined

          // A socket that can't take it (closed before its close event arrived) stops watching:
          // the others still get theirs.
          if (message !== undefined)
            yield* socket.send(message).pipe(Effect.catchDefect(() => watched.closed(socket)))
        }

        wakeWaiters(dataset, change.doc.collection)
        yield* watched.changed(env, change, origin.kind === "public")

        if (env === undefined && activeEventSubs.length > 0) {
          const now = Date.now()
          const matched: Array<PendingEventDelivery> = []

          for (const sub of activeEventSubs) {
            if (sub.collection !== change.doc.collection || sub.expiresAt <= now) continue

            if (
              sub.standing !== "manage" &&
              reads !== undefined &&
              !(yield* dataOps.mayRead(
                undefined,
                { audience: "workspace", me: sub.personEmail, groups: sub.groups },
                change.doc,
              ))
            )
              continue

            if (!wants(out, sub.args, sub.personEmail)) continue

            const eventId = `evt_${out.doc.id}_${out.doc.seq}`
            const webhookId = `msg_${out.doc.id}_${out.doc.seq}_${sub.id.slice(4, 12)}`

            const payload = JSON.stringify({
              type: "event",
              subscriptionId: sub.id,
              event: {
                eventId,
                name: sub.eventName,
                timestamp: out.doc.updated,
                cursor: String(out.doc.seq),
                data: { op: out.op, doc: out.doc },
              },
            })

            matched.push({ sub, webhookId, payload })
          }

          const ws = workspaceId()

          if (matched.length > 0 && ws !== undefined) {
            yield* Runtime.tell(deliverEventBatch(ws, matched))
          }
        }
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

      const live = yield* openDataset(state.storage, "live", {
        checkStorage: () => dataOps.storageCommit(),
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
        label: "",
        committed: (changes, trace, chain, origin, tree, aiDbOnly): Announced =>
          hooksSecrets.triggered(undefined, changes, trace, chain, origin, tree, aiDbOnly),
      })

      const envData = Effect.fnUntraced(function* (env: string) {
        const known = opened.get(env)

        if (known !== undefined) return known

        const made = yield* openDataset(state.storage, envDataset(env), {
          checkStorage: () => dataOps.storageCommit(),
          log,
          announce: (change, origin): Announced => announce(env, change, origin),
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

      const versions = yield* openVersions(state.storage, {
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
        writeProblem: dataOps.writeProblem,
        storageFull: dataOps.storageFull,
        publicOrigin: functionsOps.publicOrigin,
        execute: functionsOps.execute,
        executeHttp: functionsOps.executeHttp,
        deliver: hooksSecrets.deliver,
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
        disconnect: deployOps.disconnect,
        destroy: deployOps.destroy,
        setEventSubs,
        shootSoon: shots.soon,
        shootNow: shots.now,
        shootDraft: shots.draft,
        starterPicture: deployOps.starterPicture,
        entry: deployOps.directoryEntry,
        listing: deployOps.listing,
        picture: checkOps.picture,
        skills: deployOps.skillsMethod,
        skillFile: deployOps.skillFileMethod,
        functionsWithInput: functionsOps.functionsWithInput,
        call: hooksSecrets.callAs,
        runs: base.runs.list,
        hookSecret: hooksSecrets.hookSecret,
        setSecret: hooksSecrets.setSecret,
        secretFacts: hooksSecrets.secretFacts,
        widenedSecrets: hooksSecrets.widenedSecrets,
        unsetSecrets: hooksSecrets.unsetSecrets,
        sdkMisuse: deployOps.sdkMisuse,
        webhookRaces: deployOps.webhookRaces,
        exposedFunctions: functionsOps.exposedFunctions,
        hookTest: hooksSecrets.hookTest,
        inventory: checkOps.inventory,
        config: (version?: string) => Effect.map(versions.config(version), settingsOf),
        desktopMeta: Effect.fn("AppDO.desktopMeta")(function* () {
          const liveVersion = yield* versions.live()
          const settings = settingsOf(yield* versions.config())

          return {
            version: liveVersion?.version ?? null,
            updatedBy: liveVersion?.promotedBy ?? liveVersion?.deployedBy ?? null,
            desktop: settings.desktop ?? null,
          }
        }),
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
  }).pipe(Effect.provide(Checker.layer)),
) {}
