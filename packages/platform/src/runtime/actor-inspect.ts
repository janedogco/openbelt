// Whole-machine operator inspection, metrics/logs/trace/turn fan-out, and rolling-journal capture across platform processes.
import { existsSync, readdirSync, statSync } from "node:fs"
import { join as joinPath } from "node:path"
import * as Effect from "effect/Effect"
import { awakeInPeers, fromPeers } from "./actor-peers.ts"
import { type ActorView, hostNamespace, localObjects } from "./actor-state.ts"
import { releaseTurn, turnsNow } from "./events.ts"
import { capture, type CaptureRequest } from "./journal-bundle.ts"
import { CAP_BYTES, WINDOW_MS } from "./journal-segment.ts"
import { nudgeBundleUpload, uploadStatus } from "./journal-upload.ts"
import { actorsOfTrace, journalBytes, windowSink } from "./journal-window.ts"
import { dataDir } from "./localdb.ts"
import { mergeMetrics, prometheusText } from "./metrics.ts"
import { objectFileId } from "./object-id.ts"
import {
  inflight,
  type LogQuery,
  type LogRecord,
  logsOf,
  mergeLogs,
  mergeTraces,
  resolveTrace,
  traceView,
  type TraceView,
} from "./observe.ts"

/** How long a stop waits for the capture of its busy objects before it puts them to sleep anyway. */
export const STOP_CAPTURE_MS = 3000

/** How many spans under way /_ops/inflight gives, oldest first: a stuck object's callers pile up there by the hundred. */
export const INFLIGHT = 500

/** Break glass: give a stuck object's turn to the next in line, in whichever process holds it (events.ts releaseTurn). Who held it. */
export const releaseActorTurn = async (id: string): Promise<string | undefined> => {
  const mine = releaseTurn(id)

  if (mine !== undefined) return mine

  const answers = await fromPeers(
    `/admin/turns/release?id=${encodeURIComponent(id)}`,
    // SAFETY: a peer's /admin/turns/release answers releaseTurn's holder.
    async (r) => (await r.json()) as string,
  )

  return answers[0]
}

/** /_ops/logs for the whole platform: each process keeps the lines it logged. */
export const machineLogs = async (query: LogQuery): Promise<ReadonlyArray<LogRecord>> =>
  mergeLogs(
    [
      logsOf(query),
      ...(await fromPeers(
        `/admin/logs?q=${encodeURIComponent(JSON.stringify(query))}`,
        // SAFETY: a peer's /admin/logs answers logsOf's lines.
        async (r) => (await r.json()) as ReadonlyArray<LogRecord>,
      )),
    ],
    query.limit,
  )

/**
 * /_ops/trace for the whole platform: a call into an object another process owns ran its spans there. Asked by the span trace
 * this process resolved the id to, which only the process the request entered knows.
 */
export const machineTrace = async (id: string): Promise<TraceView> => {
  // The span trace the id ran in, from whichever process the request entered.
  const spanTrace =
    resolveTrace(id) ??
    (
      await fromPeers(`/admin/resolve?id=${encodeURIComponent(id)}`, async (r) => await r.text())
    ).find((answer) => answer !== "") ??
    id

  const ownTrace = traceView(id, spanTrace)

  return mergeTraces([
    ownTrace,
    ...(await fromPeers(
      `/admin/trace?id=${encodeURIComponent(id)}&span=${encodeURIComponent(spanTrace)}`,
      // SAFETY: a peer's /admin/trace answers traceView's view.
      async (r) => (await r.json()) as TraceView,
    )),
  ])
}

/** What a capture names: objects (actor ids, or `cls/name`), a trace (an OpenBelt or span trace id), or a time range. */
export type MachineCapture = Omit<CaptureRequest, "actors"> & {
  readonly actors?: ReadonlyArray<string>
  readonly trace?: string
}

const actorIdOf = (named: string) => {
  const slash = named.indexOf("/")

  return slash < 0 ? named : objectFileId(named.slice(0, slash), named.slice(slash + 1))
}

/**
 * Capture for the whole machine (/_ops/journal/capture, and the triggers): a trace's objects from every process, every process's
 * records flushed, then one bundle. Undefined when the journal is off, a trigger's rate limit refuses, or nothing has a window.
 */
export const machineCapture = async (request: MachineCapture) => {
  const sink = windowSink()

  if (sink === undefined) return undefined

  const fromTrace =
    request.trace === undefined
      ? []
      : await (async () => {
          const id = request.trace ?? ""

          const span =
            resolveTrace(id) ??
            (
              await fromPeers(
                `/admin/resolve?id=${encodeURIComponent(id)}`,
                async (r) => await r.text(),
              )
            ).find((answer) => answer !== "") ??
            id

          return [
            ...actorsOfTrace(span),
            ...(
              await fromPeers(
                `/admin/journal/trace?id=${encodeURIComponent(span)}`,
                // SAFETY: a peer's /admin/journal/trace answers actorsOfTrace's ids.
                async (r) => (await r.json()) as ReadonlyArray<string>,
              )
            ).flat(),
          ]
        })()

  await fromPeers("/admin/journal/flush", async (r) => await r.json())

  const { trace: _trace, actors: _actors, ...rest } = request

  const made = await capture(
    sink.dir,
    request.actors === undefined && request.trace === undefined
      ? rest
      : { ...rest, actors: [...(request.actors ?? []).map(actorIdOf), ...fromTrace] },
  )

  if (made !== undefined) nudgeBundleUpload()

  return made
}

/** GET /_ops/journal: what the journal keeps on this machine, against its cap, and the bundles ready to download. */
export const journalStatus = () => {
  const sink = windowSink()

  if (sink === undefined) return { on: false }

  const bundles = existsSync(joinPath(sink.dir, "bundles"))
    ? readdirSync(joinPath(sink.dir, "bundles"))
        .filter((n) => n.endsWith(".obb"))
        .map((n) => ({ id: n, bytes: statSync(joinPath(sink.dir, "bundles", n)).size }))
    : []

  return {
    on: true,
    bytes: journalBytes(sink.dir),
    cap: CAP_BYTES,
    windowMs: WINDOW_MS,
    sealed: (process.env["OPENBELT_JOURNAL_KEY"] ?? "") !== "",
    objects: readdirSync(joinPath(sink.dir, "o")).length,
    dropped: sink.dropped(),
    upload: uploadStatus(sink.dir),
    bundles,
  }
}

/** A bundle's file by its name (`<id>.obb`), if this machine has it. */
export const journalBundle = (name: string) => {
  const sink = windowSink()

  if (sink === undefined || !/^[\w.-]+\.obb$/.test(name)) return undefined

  const path = joinPath(sink.dir, "bundles", name)

  return existsSync(path) ? Bun.file(path) : undefined
}

/** /_ops/metrics for the whole platform: each process's counters added up. */
export const machineMetrics = async (): Promise<string> =>
  mergeMetrics([
    await Effect.runPromise(prometheusText),
    ...(await fromPeers("/admin/metrics", async (r) => await r.text())),
  ])

/** /_ops/turns for the whole platform: each process's objects with an event under way or in line (events.ts turnsNow). */
export const machineTurns = async () => [
  ...turnsNow(),
  ...(
    await fromPeers(
      "/admin/turns",
      // SAFETY: a peer's /admin/turns answers its turnsNow() (the internal server, above).
      async (r) => (await r.json()) as ReturnType<typeof turnsNow>,
    )
  ).flat(),
]

/** /_ops/inflight for the whole platform: each process's spans under way, oldest first. */
export const machineInflight = async () =>
  [
    ...inflight(INFLIGHT),
    ...(
      await fromPeers(
        "/admin/inflight",
        // SAFETY: a peer's /admin/inflight answers its inflight() (the internal server, above).
        async (r) => (await r.json()) as ReturnType<typeof inflight>,
      )
    ).flat(),
  ]
    .toSorted((a, b) => a.at - b.at)
    .slice(0, INFLIGHT)

/** Every object of the namespace with a file, awake (held by a process of this machine) or asleep: /_ops/actors. */
export const localActors = async (): Promise<ReadonlyArray<ActorView>> => {
  const where = joinPath(dataDir(), hostNamespace())
  const elsewhere = await awakeInPeers()

  const awake = new Set([...[...localObjects.values()].map((o) => o.ctx.actorId), ...elsewhere])

  return readdirSync(where)
    .filter((file) => file.endsWith(".sqlite") && !file.startsWith("."))
    .map((file) => {
      const id = file.slice(0, -".sqlite".length)
      const cls = id.split("-")[0] ?? ""

      return {
        object: `${cls}/${id.slice(cls.length + 1)}`,
        id,
        state: awake.has(id) ? ("awake" as const) : ("asleep" as const),
        created: new Date(statSync(joinPath(where, file)).birthtimeMs).toISOString(),
      }
    })
}
