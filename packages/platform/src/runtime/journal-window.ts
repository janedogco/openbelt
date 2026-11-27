// The rolling journal on disk (OPENBELT_JOURNAL=<dir>): what is kept, for how long, and in how much space. journal.ts records;
// this keeps its records in segments, one per object instance, rolls them away by age and by one cap for the machine, and seals
// them to the owner's public key (OPENBELT_JOURNAL_KEY). Capture (journal-bundle.ts) pins and bundles them.
//
// <dir>/p/<pid>.seg            the process's own records (start, statement texts, stats); `<pid>.closed` once it stopped cleanly
// <dir>/o/<actor>/<start>-<pid>-<o>.seg   one object instance's records; `.wal`: its WAL at the start, when it had one
// <dir>/undo/<actor>/*.undo    the object's undo log (undo.ts): its file at each instance's start, without a copy
// <dir>/pins/<id>.json         what a capture is copying: not rolled away meanwhile
// <dir>/bundles/<id>.obb       captures (journal-bundle.ts)
//
// A segment: one header line, `OBSEG1 {json}` (plain: the process, object id, start, the undo mark, the sealer's public half: what a
// thief with the disk learns besides sizes and times), then chunks: a 4-byte length and the chunk (zstd of the records, a newline
// between, sealed when a key is set). A window starts at an instance's start: the object's memory is only known there, and its
// file at that point is the undo log's mark. An instance whose segment grows past its bounds is retired (actor.ts puts it to
// sleep; its next event starts a new instance and a new segment).
//
// Nothing here waits on the disk on an event's path: `append` buffers; every 200 ms (or at 1 M characters) each instance's buffer
// goes to the journal's writer thread (journal-writer.ts), which compresses, seals and appends it; past OPENBELT_JOURNAL_QUEUE_MB
// handed and not yet written (a slow or full disk), records are dropped, counted, said (log line, metric) and marked in the
// segment by a gap record, where a replay cuts the object.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { basename, join, relative } from "node:path"
import type { Sink, SinkHooks, Snapshot } from "./journal-sink.ts"
import {
  codeFingerprint,
  isAlive,
  mb,
  runName,
  setOwnRun,
  undoDirOf,
  WINDOW_MS,
} from "./journal-segment.ts"
import type { Chunk, WriterAnswer, WriterMessage, Written } from "./journal-writer.ts"
import { baseline, checkFile, nextUndoSeq } from "./undo.ts"

/** An instance is retired once its segment holds this much (compressed): OPENBELT_JOURNAL_SEGMENT_MB, default 64. */
const SEGMENT_BYTES = mb("OPENBELT_JOURNAL_SEGMENT_MB", 64) * 1024 ** 2

/** Or once it is this old: the window (a replay starts at the instance's start). */
const SEGMENT_MS = WINDOW_MS

/** Records not yet on disk past this: dropped (a slow disk costs the journal, never the platform). */
const SWEEP_MS = mb("OPENBELT_JOURNAL_SWEEP_S", 10) * 1000

const git = (...args: Array<string>) =>
  Bun.spawnSync(["git", ...args], { cwd: import.meta.dir, stderr: "ignore" })
    .stdout.toString()
    .trim()

/** The commit this process runs: OPENBELT_COMMIT (the image's), else the checkout's, `+changes` when its tree has edits. */
const runningCommit = () =>
  process.env["OPENBELT_COMMIT"] ||
  `${git("rev-parse", "HEAD")}${git("status", "--porcelain", ":/packages/platform/src") === "" ? "" : "+changes"}`

// ---- traces: which objects a trace reached, for a capture by trace id ----

const TRACES = 20_000

const traces = new Map<string, Set<string>>()

/** A turn of `actor` ran in `trace` (journal.ts, at each grant): plain, in memory, never on disk. */
export const noteTrace = (trace: string | undefined, actor: string) => {
  if (trace === undefined || trace === "") return

  const known = traces.get(trace)

  if (known !== undefined) {
    known.add(actor)

    return
  }

  if (traces.size >= TRACES) {
    const oldest = traces.keys().next().value

    if (oldest !== undefined) traces.delete(oldest)
  }

  traces.set(trace, new Set([actor]))
}

/** The objects this process saw in a trace. */
export const actorsOfTrace = (trace: string): ReadonlyArray<string> => [
  ...(traces.get(trace) ?? []),
]

// ---- incidents: what triggers a capture (observe.ts's lines, serve.ts's answers; actor.ts captures) ----

type Incident = (
  why: string,
  about: { readonly actors?: ReadonlyArray<string>; readonly trace?: string },
) => void

let incident: Incident | undefined

/** Who captures when something goes wrong (actor.ts, while the journal records). */
export const onIncident = (handler: Incident) => {
  incident = handler
}

/** An event held or waited this long is an incident: OPENBELT_JOURNAL_SLOW_S, default 10. */
const SLOW_MS = mb("OPENBELT_JOURNAL_SLOW_S", 10) * 1000

/** Typed runtime incidents (events.ts, actor.ts): explicit triggers instead of scraping log prose. */
export type RuntimeIncidentKind = "turn-violation" | "turn-released" | "restart-refused"

export const runtimeIncident = (kind: RuntimeIncidentKind, actor: string, why?: string) => {
  if (incident === undefined) return

  lined.set(actor, Date.now())
  incident(why ?? kind, { actors: [actor] })
}

/** An event waited for or held its turn past SLOW_MS. */
export const slowIncident = (actor: string, ms: number) => {
  if (incident !== undefined && ms >= SLOW_MS) incident("slow event", { actors: [actor] })
}

/** Objects with a `turns:` line lately, by when: a 5xx is often answered after the object whose work failed ended its event. */
const lined = new Map<string, number>()

const LINED_MS = 10_000

/**
 * An answer that is an incident: a 5xx that isn't a "come back later" (no Retry-After). Its trace's objects, and every object with a
 * `turns:` line in the last 10 s (the trace index misses work refused after its event ended).
 */
export const answerIncident = (status: number, retryAfter: boolean, trace: string) => {
  if (incident === undefined || status < 500 || retryAfter) return

  const now = Date.now()

  for (const [actor, at] of lined) if (now - at > LINED_MS) lined.delete(actor)

  incident(`${status} answer`, { trace, actors: [...lined.keys()] })
}

/** An event holding its object's turn past SLOW_MS, as /_ops/turns sees it (a hung event never logs its `slow:` line). */
export const heldIncident = (actor: string, ms: number) => {
  if (incident !== undefined && ms >= SLOW_MS) incident("event held too long", { actors: [actor] })
}

// ---- writes off the platform's thread ----

/** A writer thread (journal-writer.ts) behind a bounded queue. */
type OffThread = {
  /** Queue `message`, which counts `chars` against the bound (0: always taken: a segment's start or end). */
  readonly send: (message: WriterMessage, chars: number) => void
  /** Characters that would still fit in the queue now. */
  readonly room: () => number
  /** Resolves once everything sent before it is written. */
  readonly barrier: () => Promise<void>
  /** The process stops: wait (at most `ms`) for what's queued to be written. */
  readonly close: (ms: number) => void
}

/**
 * One thread for a process's journal writes. `maxChars`: the most text handed and not yet written (the caller drops what doesn't
 * fit, counts and says so). `answered` gets each flush's outcomes, in order.
 */
const offThread = (
  maxChars: number,
  answered: (written: ReadonlyArray<Written>) => void,
): OffThread => {
  // ref: false: the writer doesn't keep the process alive (close waits for it at exit).
  const worker = new Worker(new URL("./journal-writer.ts", import.meta.url).href, { ref: false })
  const barriers = new Map<number, () => void>()
  let queued = 0
  let next = 0

  worker.addEventListener("message", (event: MessageEvent<WriterAnswer>) => {
    const answer = event.data

    if ("barrier" in answer) {
      barriers.get(answer.barrier)?.()
      barriers.delete(answer.barrier)

      return
    }

    for (const w of answer.written) queued -= w.n

    answered(answer.written)
  })

  return {
    send: (message, chars) => {
      queued += chars
      worker.postMessage(message)
    },
    room: () => maxChars - queued,
    barrier: async () =>
      await new Promise<void>((resolve) => {
        const id = next++

        barriers.set(id, resolve)
        worker.postMessage({ barrier: id } satisfies WriterMessage)
      }),
    close: (ms) => {
      const done = new Int32Array(new SharedArrayBuffer(4))

      worker.postMessage({ done } satisfies WriterMessage)
      Atomics.wait(done, 0, 0, ms)
    },
  }
}

// ---- the sink ----

type Instance = {
  readonly o: number
  readonly actor: string | null
  readonly path: string
  readonly start: number
  buffer: Array<string>
  /** Characters in the buffer, newlines included. */
  size: number
  /** Bytes put on disk so far (compressed). */
  written: number
  /** Records lost and not yet said in the segment, by why. */
  gaps: Map<string, number>
  /** Rolled away under it (the machine's cap): nothing more is kept until the object starts again. */
  evicted: boolean
}

type WindowSink = Sink & {
  /** Everything appended so far on disk (a stop, before exit; a capture, before it copies). */
  readonly drain: () => Promise<void>
  /** Objects whose instance should be retired now (segment past its bounds, or rolled away). */
  readonly retire: () => ReadonlyArray<string>
  readonly dir: string
}

let current: WindowSink | undefined

/** The window sink of this process, if the journal records here. */
export const windowSink = () => current

const actorOfFile = (file: string) => basename(file).replace(/\.sqlite$/, "")

/** Where the localdb thread keeps each file's undo log and seals it, by file (actor.ts opens it right after `snapshot`). */
const undoFor = new Map<string, { readonly dir: string; readonly key: string | undefined }>()

/** The undo log for a file about to open, if the journal keeps one (localdb.ts passes it to the file's thread). */
export const takeUndo = (file: string) => {
  const found = undoFor.get(file)

  undoFor.delete(file)

  return found
}

/** A chunk is handed to the writer once this much is buffered for one instance, else at the next 200 ms flush. */
const FLUSH_CHARS = 1 << 20

/**
 * The most journal text handed to the writer and not yet on disk, in millions of characters (OPENBELT_JOURNAL_QUEUE_MB, default 64:
 * up to ~64-128 MB of memory while the disk is stuck); past it, records are dropped, counted and said.
 */
const QUEUE_CHARS = mb("OPENBELT_JOURNAL_QUEUE_MB", 64) * 1024 * 1024

export const openWindowSink = (dir: string, hooks: SinkHooks, pid = runName()): WindowSink => {
  setOwnRun(pid)

  const key = process.env["OPENBELT_JOURNAL_KEY"] || undefined
  const commit = runningCommit()
  const fingerprint = codeFingerprint()

  mkdirSync(dir, { recursive: true, mode: 0o700 })
  chmodSync(dir, 0o700)

  for (const sub of ["p", "o", "undo", "pins", "bundles"])
    mkdirSync(join(dir, sub), { recursive: true, mode: 0o700 })

  const instances = new Map<number, Instance>()

  /** Each flush handed to the writer and not yet answered: each chunk's instance and records (a failed write loses them). */
  const inFlight: Array<ReadonlyArray<{ readonly instance: Instance; readonly records: number }>> =
    []

  const reasons: Record<string, number> = {}
  const dropped = { records: 0, bytes: 0, why: reasons }
  let closed = false

  const lose = (instance: Instance, why: string, records: number, chars: number) => {
    dropped.records += records
    dropped.bytes += chars
    dropped.why[why] = (dropped.why[why] ?? 0) + records
    instance.gaps.set(why, (instance.gaps.get(why) ?? 0) + records)
    hooks.dropped(why, records, chars, instance.actor ?? "proc")
  }

  const writer = offThread(QUEUE_CHARS, (written) => {
    const sent = inFlight.shift() ?? []

    written.forEach((answer, i) => {
      const chunk = sent[i]

      if (chunk === undefined) return

      const { instance, records } = chunk

      if (answer.error === undefined) instance.written += answer.wrote
      else if (answer.gone === true) {
        instance.evicted = true
        lose(instance, "evicted", records, answer.n)
      } else lose(instance, "write-failed", records, answer.n)
    })
  })

  const begin = (
    o: number,
    actor: string | null,
    file: string | null,
    mark: number | null,
    wal: Uint8Array | undefined,
  ) => {
    const start = Date.now()

    const path =
      actor === null
        ? join(dir, "p", `${pid}.seg`)
        : join(dir, "o", actor, `${start}-${pid}-${o}.seg`)

    const instance: Instance = {
      o,
      actor,
      path,
      start,
      buffer: [],
      size: 0,
      written: 0,
      gaps: new Map(),
      evicted: false,
    }

    // The header and the WAL copy on the writer thread too, ahead of the segment's chunks (a capture drains it first).
    writer.send(
      {
        start: path,
        header: {
          v: 1,
          pid,
          o,
          actor,
          file,
          start,
          mark,
          wal: wal !== undefined,
          commit,
          fingerprint,
        },
        ...(key === undefined ? {} : { key }),
        ...(wal === undefined ? {} : { wal }),
      },
      0,
    )
    instances.set(o, instance)

    return instance
  }

  const own = begin(0, null, null, null, undefined)

  /** The instances' buffered records as one flush to the writer: what doesn't fit in the queue is dropped, counted and said. */
  const writeOut = (some: Iterable<Instance>) => {
    const chunks: Array<Chunk> = []
    const sent: Array<{ readonly instance: Instance; readonly records: number }> = []
    let room = writer.room()
    let chars = 0

    for (const instance of some) {
      // A gap not yet said goes out alone too: an object starved by a full queue still says where its window broke.
      if (instance.size === 0 && (instance.gaps.size === 0 || instance.evicted)) continue

      const records = instance.buffer.length
      // What was lost before this chunk is said first, in it: a replay cuts the object at its first gap.
      const said = [...instance.gaps].map(([why, n]) => hooks.gap(instance.o, n, why))
      const text = `${[...said, ...instance.buffer].join("\n")}\n`
      const size = instance.size

      instance.buffer = []
      instance.size = 0

      if (instance.evicted || text.length > room) {
        lose(instance, instance.evicted ? "evicted" : "behind", records, size)
        continue
      }

      room -= text.length
      chars += text.length
      chunks.push({ path: instance.path, text, gap: hooks.gap(instance.o, 0, "write-failed") })
      sent.push({ instance, records })
      instance.gaps.clear()
    }

    if (chunks.length === 0) return

    inFlight.push(sent)
    writer.send({ chunks }, chars)
  }

  const flush = () => {
    writeOut(instances.values())
  }

  const sink: WindowSink = {
    dir,
    append: (o, frame) => {
      if (closed) return

      const instance = instances.get(o) ?? own

      instance.buffer.push(frame)
      instance.size += frame.length + 1

      if (instance.size >= FLUSH_CHARS) writeOut([instance])
    },
    snapshot: (o, file): Snapshot => {
      const actor = actorOfFile(file)
      const undo = undoDirOf(dir, actor, file)
      // The file the log left last time, or a cut said here: windows before it can't be rebuilt (never rebuilt wrong).
      const cut = checkFile(undo, file, false)

      if (cut !== undefined) hooks.cut(actor, cut.why)

      baseline(undo, file)

      const mark = nextUndoSeq(undo)
      // A WAL left by a process that stopped without checkpointing (a kill): the file at the start is the main file at the mark
      // with this WAL over it. Read now, before the file opens and writes to it.
      const walPath = `${file}-wal`

      const wal =
        existsSync(walPath) && statSync(walPath).size > 32 ? readFileSync(walPath) : undefined

      // The instance's last segment ended where the new one starts.
      const previous = [...instances.values()].find((i) => i.actor === actor)

      if (previous !== undefined) {
        writeOut([previous])
        instances.delete(previous.o)
        writer.send({ end: previous.path }, 0)
      }

      const instance = begin(o, actor, file, mark, wal)

      undoFor.set(file, { dir: undo, key })

      return {
        snap: relative(dir, instance.path),
        has: wal === undefined ? ["db"] : ["db", "wal"],
      }
    },
    end: (o) => {
      if (closed) return

      const instance = instances.get(o)

      if (instance === undefined || instance.actor === null) return

      writeOut([instance])
      instances.delete(o)
      writer.send({ end: instance.path }, 0)
    },
    flush,
    rotate: () => undefined,
    close: () => {
      if (closed) return

      flush()
      closed = true
      writer.close(3000)
      writeFileSync(join(dir, "p", `${pid}.closed`), String(Date.now()))
      current = undefined
    },
    dropped: () => ({ ...dropped, why: { ...dropped.why } }),
    drain: async () => {
      flush()
      await writer.barrier()
    },
    retire: () => {
      const now = Date.now()

      return [...instances.values()].flatMap((i) =>
        i.actor !== null && (i.evicted || i.written >= SEGMENT_BYTES || now - i.start >= SEGMENT_MS)
          ? [i.actor]
          : [],
      )
    },
  }

  current = sink
  // The sweep on a thread of its own; one at a time.
  const sweeper = new Worker(new URL("./journal-sweep.ts", import.meta.url))
  let sweeping = false

  sweeper.addEventListener("message", () => {
    sweeping = false
  })

  // Bun's Worker has unref (a sweep never keeps the process alive); the DOM type lacks it.
  if ("unref" in sweeper && typeof sweeper.unref === "function") sweeper.unref()
  setInterval(() => {
    if (sweeping) return

    sweeping = true
    sweeper.postMessage({ dir })
  }, SWEEP_MS).unref()

  return sink
}

/** Bytes the journal holds on disk now (segments, WAL copies, undo logs, process records; bundles apart). */
export const journalBytes = (dir: string) => {
  let total = 0

  const walk = (d: string) => {
    for (const name of existsSync(d) ? readdirSync(d) : []) {
      const path = join(d, name)
      const s = statSync(path)

      if (s.isDirectory()) walk(path)
      else total += s.size
    }
  }

  for (const sub of ["p", "o", "undo"]) walk(join(dir, sub))

  return total
}

/** Processes whose records end without a clean stop: crashed or killed (their objects' last segments are an incident). */
export const crashedProcesses = (dir: string) =>
  readdirSync(join(dir, "p"))
    .filter((name) => name.endsWith(".seg"))
    .map((name) => name.slice(0, -4))
    .filter((pid) => !existsSync(join(dir, "p", `${pid}.closed`)) && !isAlive(pid))

/** Mark a crashed process as seen, so it is captured once. */
export const crashSeen = (dir: string, pid: string) => {
  writeFileSync(join(dir, "p", `${pid}.closed`), "crashed")
}
