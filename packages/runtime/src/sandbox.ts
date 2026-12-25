// Where an app's functions (and an agent's `execute`) run: QuickJS compiled to WASM, in sandbox processes (sandbox-process.ts), a
// few per tenant (a workspace) and never shared with another tenant. Each starts with a clean environment (as nobody when the platform
// is root) and confines itself before it takes any code (sandbox-confine.ts: no files, no processes, no connections), so code that
// escaped QuickJS's WASM would find no secret and nothing to reach. In a process, a set of code runs in boxes, each its own WASM
// instance with its memory capped and the code loaded once; a box does one run at a time, so module scope lasts from run to run, as in
// any long-lived isolate, and a run's calls are known to be that run's. A box has the language and the web globals a function uses
// (sandbox-globals.ts): no network of its own (its fetch is a call out to the platform, capabilities.ts), no files, no processes, no
// host environment. A run past its CPU budget is interrupted where it is; one past its wall time, or whose caller gives up, is
// stopped, and a process that doesn't stop it is ended.
import { readFileSync, writeFileSync } from "node:fs"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { away, handingOut, reenter } from "./events.ts"
import { recordBoxesMade, recordProcessEnded, recordSandbox, recordSandboxCpu } from "./metrics.ts"
import { say } from "./observe.ts"
import {
  ABANDONED,
  callPooled,
  makeServePool,
  pooled,
  REPLAYING,
  type SandboxCode,
} from "./sandbox-pool.ts"
import type { ToWorker } from "./sandbox-process.ts"
import { positive } from "./settings.ts"
import { turnFor } from "./turns.ts"

export { type PoolMessage, type SandboxCode } from "./sandbox-pool.ts"

export { importsOf, stripTypeScript, syntaxProblem, type Transpiled } from "./sandbox-transpile.ts"

export type WorkerStub = {
  /**
   * The entrypoint class's methods, each now an Effect; a function argument is the callback into the platform. `party` is who the
   * runs are for: a box's module scope and globals last from run to run, so a box is reused only by runs of the same party (or
   * never reused when `party` is empty).
   */
  readonly getEntrypoint: <Members>(party: string) => Members
}

export type SandboxLoader = {
  /** The sandbox for `id`, made from `getCode` the first time and kept while it is used. */
  readonly get: <E = never, R = never>(
    id: string,
    getCode: () => SandboxCode | Effect.Effect<SandboxCode, E, R>,
  ) => Effect.Effect<WorkerStub, E, R>
}

export class WorkerLoader extends Context.Service<WorkerLoader, SandboxLoader>()(
  "openbelt/WorkerLoader",
) {}

type Reply = unknown

/** Processes per tenant: a run that spins holds its process for its CPU budget, and the tenant's other runs go on in another. */
const PROCESSES = positive("OPENBELT_SANDBOX_PROCESSES", 2)

/** A run's heap, in MB: its box's WASM memory can't grow past it. */
const RUN_MB = positive("OPENBELT_SANDBOX_RUN_MB", 128)

const IDLE_MB = positive("OPENBELT_SANDBOX_IDLE_MB", 128)

/** Sandbox processes kept on the machine (each about 60 MB at rest): past it the longest idle one ends before another starts. */
const MACHINE_PROCESSES = positive("OPENBELT_SANDBOX_MACHINE_PROCESSES", 16)

/**
 * A process whose memory went past this ends once it is idle, and the next run starts a new one: a run's heap stays with its
 * process after the run (WASM memory doesn't shrink), and a process per workspace kept each one's.
 */
const RECYCLE_BYTES = positive("OPENBELT_SANDBOX_RECYCLE_MB", 160) * 1024 * 1024

/**
 * Linux keeps a process's maxRSS across fork and exec, so a sandbox's rusage starts at the peak of the process that started it:
 * each one read the supervisor's and ended as large after every run. The kernel's count for the process alone is its VmHWM.
 */
const KERNEL_COUNTS = process.platform === "linux"

/** The most memory the process `pid` has held, in bytes, from the kernel; undefined once it has gone. */
const peakOf = (pid: number) => {
  try {
    const kb = /^VmHWM:\s+(\d+) kB$/m.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1]

    return kb === undefined ? undefined : Number(kb) * 1024
  } catch {
    return undefined
  }
}

/** CPU time a run may use (its waits on the platform don't count), a third of the 30 s wall limit. */
const CPU_MS = 10_000

const IDLE_MS = 10 * 60_000

/** How long a sandbox may take to stop a run it was told to stop before it is ended, and its other runs with it. */
const STUCK_MS = 2_000

const PAST_WALL = "the sandbox was stopped: a run went past"

/** Whether `text` (an error's message) is a run stopped at its wall time (SandboxCode wallMs). */
export const ranPastWall = (text: string) => text.includes(PAST_WALL)

type Pending = {
  readonly resolve: (value: unknown) => void
  readonly reject: (error: Error) => void
  readonly host: ((op: unknown) => Promise<Reply>) | undefined
}

type SandboxProcess = {
  readonly send: (message: ToWorker) => void
  readonly kill: () => void
  readonly ready: Promise<void>
  readonly down: (error: Error) => void
  readonly tenant: string
  /** The sets of code it has been sent. */
  readonly sent: Set<string>
  readonly runs: Map<string, Pending>
  boxes: number
  /** Runs given this process and not yet in `runs` (between the pick and the send, an await): counted as under way. */
  picked: number
  dead: boolean
  used: number
  /** CPU time it has used, as it last said (user and system). */
  cpuMs: number
  /** The most memory it has held (its peak resident set). */
  peakBytes: number
  /** Its boxes' WASM memory, as it last said. */
  wasmBytes: number
}

const processes = new Map<string, Array<SandboxProcess>>()

/** Boxes made by this process's sandboxes since it started (the pool's, in a supervisor). */
let boxesMadeHere = 0

/** CPU time this process's sandboxes have used since it started, ended ones too (the pool's, in a supervisor). */
let cpuMsHere = 0

const tally = () => {
  const all = [...processes.values()].flat()

  return {
    processes: all.length,
    boxes: all.reduce((sum, sandbox) => sum + sandbox.boxes, 0),
    made: boxesMadeHere,
    cpuMs: cpuMsHere,
    wasmBytes: all.reduce((sum, sandbox) => sum + sandbox.wasmBytes, 0),
    peakBytes: all.reduce((most, sandbox) => Math.max(most, sandbox.peakBytes), 0),
  }
}

const recount = () => recordSandbox(tally())

/**
 * A subprocess's CPU time in microseconds, as a number. Bun's types say number, but Bun 1.4 gives a bigint, and mixing it with a
 * number throws: in the supervisor, that ended the platform when a sandbox process ended.
 */
const micros = (time: number | bigint) => Number(time)

/** CPU time a sandbox has used past what it last said: added to the machine's count. */
const usedCpu = (sandbox: SandboxProcess, cpuMs: number) => {
  if (cpuMs <= sandbox.cpuMs) return

  recordSandboxCpu((cpuMs - sandbox.cpuMs) / 1000)
  cpuMsHere += cpuMs - sandbox.cpuMs
  sandbox.cpuMs = cpuMs
}

const endProcess = (sandbox: SandboxProcess, why: string, kind: "idle" | "stuck" | "failed") => {
  if (sandbox.dead) return

  sandbox.dead = true

  const list = processes.get(sandbox.tenant) ?? []
  const at = list.indexOf(sandbox)

  if (at !== -1) list.splice(at, 1)

  if (list.length === 0) processes.delete(sandbox.tenant)

  for (const pending of sandbox.runs.values()) pending.reject(new Error(why))

  sandbox.runs.clear()
  sandbox.down(new Error(why))
  sandbox.kill()
  recordProcessEnded(kind)
  recount()

  if (kind !== "idle")
    say("error", `sandbox: a process for ${sandbox.tenant} ended (${why})`, {
      workspace: sandbox.tenant,
    })
}

/** Answer a run's call (a db call, a fetch) with its callback, or refuse it when the run has ended. */
const answer = (
  sandbox: SandboxProcess,
  asked: { readonly run: string; readonly call: number; readonly op: string },
) => {
  const pending = sandbox.runs.get(asked.run)

  void (async () => {
    let text = JSON.stringify({
      ok: false,
      error: "this run has ended, so its calls are refused",
      status: 400,
      code: "invalid",
    })

    if (pending?.host !== undefined) {
      try {
        text = JSON.stringify(await pending.host(JSON.parse(asked.op)))
      } catch (error) {
        text = JSON.stringify({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
          status: 500,
          code: "internal",
        })
      }
    }

    if (!sandbox.dead)
      sandbox.send({
        t: "reply",
        run: asked.run,
        call: asked.call,
        text,
      } satisfies ToWorker)
  })()
}

/**
 * What a sandbox process writes, checked: it runs a tenant's code, and one that escaped QuickJS would control what it says. Its own
 * values (a call's op, a run's answer) stay strings the platform parses where it uses them.
 */
const fromSandbox = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Struct({ t: Schema.Literal("ready"), confined: Schema.String }),
      Schema.Struct({ t: Schema.Literal("log"), text: Schema.String }),
      Schema.Struct({
        t: Schema.Literal("call"),
        run: Schema.String,
        call: Schema.Number,
        op: Schema.String,
      }),
      Schema.Struct({
        t: Schema.Literal("done"),
        run: Schema.String,
        ok: Schema.Boolean,
        payload: Schema.String,
      }),
      Schema.Struct({ t: Schema.Literal("boxes"), alive: Schema.Number, made: Schema.Number }),
      Schema.Struct({
        t: Schema.Literal("usage"),
        cpuMs: Schema.Finite,
        peakKb: Schema.Finite,
        wasmBytes: Schema.Finite,
      }),
    ]),
  ),
)

/** The process's start: its runtime and entry, with nothing of the platform's environment; as nobody when the platform is root. */
const command = () => {
  const entry = [
    process.execPath,
    "--smol",
    new URL("./sandbox-process.ts", import.meta.url).pathname,
    String(IDLE_MB),
  ]

  return process.getuid?.() === 0
    ? ["setpriv", "--reuid=65534", "--regid=65534", "--clear-groups", "--no-new-privs", ...entry]
    : entry
}

const startProcess = (tenant: string): SandboxProcess => {
  const child = Bun.spawn(command(), {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: {
      PATH: "/usr/bin:/bin",
      HOME: "/nonexistent",
      LANG: "C.UTF-8",
      ...(process.env.OPENBELT_SANDBOX_WARM_SECONDS === undefined
        ? {}
        : { OPENBELT_SANDBOX_WARM_SECONDS: process.env.OPENBELT_SANDBOX_WARM_SECONDS }),
    },
  })

  try {
    writeFileSync(`/proc/${child.pid}/oom_score_adj`, "1000")
  } catch {
    // not Linux, or not allowed: the kernel picks as it would
  }

  let up!: () => void
  let down!: (error: Error) => void

  const ready = new Promise<void>((resolve, reject) => {
    up = resolve
    down = reject
  })

  ready.catch(() => undefined)

  let made = 0

  let errors = ""

  /** Its peak as the kernel has it now, where the kernel counts it; `said` (its rusage) elsewhere. */
  const measure = (said: number) => {
    sandbox.peakBytes = KERNEL_COUNTS ? (peakOf(child.pid) ?? sandbox.peakBytes) : said
  }

  const sandbox: SandboxProcess = {
    send: (message) => {
      void Promise.resolve(child.stdin.write(`${JSON.stringify(message)}\n`)).catch(() => undefined)
    },
    kill: () => {
      measure(sandbox.peakBytes)
      child.kill("SIGKILL")
    },
    ready,
    down: (error) => down(error),
    tenant,
    sent: new Set(),
    runs: new Map(),
    boxes: 0,
    picked: 0,
    dead: false,
    used: Date.now(),
    cpuMs: 0,
    peakBytes: 0,
    wasmBytes: 0,
  }

  const receive = (line: string) => {
    const decoded = fromSandbox(line)

    if (Option.isNone(decoded)) return

    const message = decoded.value

    switch (message.t) {
      case "ready": {
        say("info", `sandbox: a process for ${tenant} is up (${message.confined})`, {
          workspace: tenant,
        })
        up()

        return
      }

      case "log": {
        say("error", message.text.slice(0, 1000), { workspace: tenant })

        return
      }

      case "boxes": {
        sandbox.boxes = message.alive

        if (message.made > made) {
          recordBoxesMade(message.made - made)
          boxesMadeHere += message.made - made
        }

        made = message.made
        recount()

        return
      }

      case "usage": {
        usedCpu(sandbox, message.cpuMs)
        measure(message.peakKb * 1024)
        sandbox.wasmBytes = message.wasmBytes
        recount()

        recycleIfLarge(sandbox)

        return
      }

      case "call": {
        answer(sandbox, message)

        return
      }

      case "done": {
        const pending = sandbox.runs.get(message.run)

        sandbox.runs.delete(message.run)

        if (pending === undefined) return

        if (!message.ok) return pending.reject(new Error(message.payload))

        try {
          pending.resolve(JSON.parse(message.payload))
        } catch {
          pending.reject(new Error("the sandbox answered with something that isn't JSON"))
        }
      }
    }
  }

  void (async () => {
    const decoder = new TextDecoder()
    let buffer = ""

    for await (const chunk of child.stdout) {
      buffer += decoder.decode(chunk, { stream: true })

      for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
        receive(buffer.slice(0, at))
        buffer = buffer.slice(at + 1)
      }
    }
  })().catch(() => undefined)

  void (async () => {
    for await (const chunk of child.stderr)
      errors = `${errors}${new TextDecoder().decode(chunk)}`.slice(-2000)
  })().catch(() => undefined)

  // What it used in all, killed or not: the CPU since it last said is counted, and the workspace's share is in the line.
  const spent = () => {
    const final = child.resourceUsage()

    if (final === undefined) return

    usedCpu(sandbox, Math.round((micros(final.cpuTime.user) + micros(final.cpuTime.system)) / 1000))

    const peakBytes = KERNEL_COUNTS ? sandbox.peakBytes : Math.max(sandbox.peakBytes, final.maxRSS)

    const cpuSeconds = Math.round(sandbox.cpuMs / 100) / 10
    const peakMb = Math.round(peakBytes / 1024 / 1024)

    say(
      "info",
      `sandbox: a process for ${tenant} used ${cpuSeconds} s of CPU, at most ${peakMb} MB`,
      { workspace: tenant, cpu_seconds: cpuSeconds, peak_mb: peakMb },
    )
  }

  void child.exited.then((code) => {
    endProcess(
      sandbox,
      errors.trim() === ""
        ? `the sandbox's process ended (exit ${code})`
        : `the sandbox's process ended: ${errors.trim()}`,
      "failed",
    )

    return spent()
  })

  processes.set(tenant, [...(processes.get(tenant) ?? []), sandbox])
  recount()

  return sandbox
}

/**
 * The tenant's least busy sandbox (the fewest runs under way: a process runs one at a time, so a spinning run holds its process),
 * the one with more warm boxes free between equals (a box waits loaded for its next run), or a new one while it has fewer than
 * PROCESSES and all it has are busy. Without the warm boxes between equals, runs that start together split between the processes
 * differently each time, and one made boxes while the other's sat warm: a second fan-out of 40 made 20 new ones.
 */
const processFor = (tenant: string): SandboxProcess => {
  const list = processes.get(tenant) ?? []

  const load = (sandbox: SandboxProcess) => sandbox.runs.size + sandbox.picked

  const free = (sandbox: SandboxProcess) => sandbox.boxes - load(sandbox)

  const least = list.toSorted((a, b) => load(a) - load(b) || free(b) - free(a))[0]

  const chosen =
    least === undefined || (load(least) > 0 && list.length < PROCESSES)
      ? (makeRoom(), startProcess(tenant))
      : least

  // Counted now, not when the run is sent (after an await): picks in a burst all read the same load, and 40 runs at once went
  // to one process, or to the one without warm boxes, which made 20 new.
  chosen.picked += 1

  return chosen
}

const isIdle = (sandbox: SandboxProcess) => sandbox.runs.size === 0 && sandbox.picked === 0

/** An idle process a run made large ends (its memory goes back to the machine); its workspace's next run starts a new one. */
const recycleIfLarge = (sandbox: SandboxProcess) => {
  if (isIdle(sandbox) && sandbox.peakBytes > RECYCLE_BYTES) {
    say(
      "info",
      `sandbox: a process for ${sandbox.tenant} ends: a run made it ${Math.round(sandbox.peakBytes / 1024 / 1024)} MB (OPENBELT_SANDBOX_RECYCLE_MB)`,
      { workspace: sandbox.tenant },
    )
    endProcess(sandbox, "a run made it large: the next run starts a new one", "idle")
  }
}

/** Ends the longest idle processes until there is room for another under MACHINE_PROCESSES. */
const makeRoom = () => {
  const all = [...processes.values()].flat()
  const over = all.length - MACHINE_PROCESSES + 1

  const longestIdle = all
    .filter(isIdle)
    .toSorted((a, b) => a.used - b.used)
    .slice(0, Math.max(over, 0))

  for (const sandbox of longestIdle)
    endProcess(sandbox, "the machine had more sandbox processes than it keeps", "idle")
}

const evict = () => {
  const now = Date.now()

  for (const sandbox of [...processes.values()].flat()) {
    if (isIdle(sandbox) && now - sandbox.used > IDLE_MS)
      endProcess(sandbox, "the tenant was idle", "idle")
  }
}

/** A run here, in this process's own sandboxes: a supervisor's (its pool, servePool), or a platform running alone. */
const callHere = async (
  id: string,
  code: SandboxCode,
  method: string,
  args: ReadonlyArray<unknown>,
  signal: AbortSignal,
  party: string,
): Promise<unknown> => {
  // SAFETY: a function among the arguments is the callback into the platform (an Effect's promise, see functions.ts run).
  const host = args.find((a) => typeof a === "function") as
    | ((op: unknown) => Promise<Reply>)
    | undefined

  const run = crypto.randomUUID()

  handingOut(host)

  // The caller's event is waiting on the sandbox, from here to the answer: others may run meanwhile (events.ts).
  return await away(async () => {
    if (REPLAYING) throw new Error("replay: a sandbox run outside a turn was not run")

    const turn = await turnFor(code.tenant, args.some(isNested), signal, ABANDONED)

    const calling =
      host === undefined ? undefined : (op: unknown) => turn.callOut(isCtxCall(op), () => host(op))

    try {
      return await runInSandbox(id, code, method, args, signal, calling, run, party)
    } finally {
      turn.end()
    }
  })
}

/**
 * The argument that marks a run another run ctx.call'd (functions.ts): it goes ahead of new runs for a turn. Plain JSON, as the
 * host callback's marker is, so it crosses to the supervisor's pool; the harness's run ignores an argument past its own.
 */
export const NESTED_RUN = { __nested: true } as const

const isNested = (arg: unknown) => typeof arg === "object" && arg !== null && "__nested" in arg

/** Whether a run's call out is a ctx.call (functions.ts): the run waits on another run. */
const isCtxCall = (op: unknown) =>
  typeof op === "object" && op !== null && "op" in op && op.op === "call"

/** The run in its workspace's sandbox, once it has its turn. */
const runInSandbox = async (
  id: string,
  code: SandboxCode,
  method: string,
  args: ReadonlyArray<unknown>,
  signal: AbortSignal,
  host: ((op: unknown) => Promise<Reply>) | undefined,
  run: string,
  party: string,
): Promise<unknown> => {
  const sandbox = processFor(code.tenant)

  let counted = true

  // The pick's count, handed over to `runs` when the run is sent, or dropped if it never is.
  const unpick = () => {
    if (counted) sandbox.picked -= 1

    counted = false
  }

  try {
    sandbox.used = Date.now()

    await sandbox.ready

    if (signal.aborted) throw new Error(ABANDONED)

    if (!sandbox.sent.has(id)) {
      sandbox.send({
        t: "code",
        id,
        code: { main: code.mainModule, modules: code.modules },
      } satisfies ToWorker)
      sandbox.sent.add(id)
    }

    // Only JSON crosses; the callback becomes a marker the box replaces with its calls out.
    const crossing = JSON.stringify(
      args.map((a) => (typeof a === "function" ? { __host: true } : a)),
    )

    return await new Promise((resolve, reject) => {
      type RunPhase =
        | { readonly t: "running" }
        | { readonly t: "stopping"; readonly stuck: ReturnType<typeof setTimeout> }
        | { readonly t: "settled" }

      let phase: RunPhase = { t: "running" }

      const stop = (why: string) => {
        if (phase.t !== "running" || !sandbox.runs.has(run)) return

        sandbox.send({ t: "stop", run, why } satisfies ToWorker)

        const stuck = setTimeout(() => {
          if (phase.t === "stopping" && sandbox.runs.has(run)) endProcess(sandbox, why, "stuck")
        }, STUCK_MS)

        phase = { t: "stopping", stuck }
      }

      // From its turn, not from its call: the wait in line isn't the run's time (turns.ts).
      const timer = setTimeout(
        () => stop(`${PAST_WALL} ${code.wallMs / 1000}s without finishing`),
        code.wallMs,
      )

      const abandoned = () => stop(ABANDONED)

      signal.addEventListener("abort", abandoned, { once: true })

      const settle =
        <A>(f: (value: A) => void) =>
        (value: A) => {
          if (phase.t === "settled") return

          clearTimeout(timer)

          if (phase.t === "stopping") clearTimeout(phase.stuck)

          phase = { t: "settled" }
          signal.removeEventListener("abort", abandoned)
          f(value)
        }

      sandbox.runs.set(run, {
        resolve: settle(resolve),
        reject: settle(reject),
        host: host === undefined ? undefined : reenter(host),
      })
      unpick()
      sandbox.send({
        t: "run",
        run,
        id,
        party,
        method,
        args: crossing,
        cpuMs: CPU_MS,
        memoryMb: RUN_MB,
      } satisfies ToWorker)
    })
  } finally {
    unpick()

    recycleIfLarge(sandbox)
  }
}

const call = pooled ? callPooled : callHere

/**
 * The supervisor's side of the pool for one platform process: what to do with each message it sends, and what to do when it
 * ends (its runs are abandoned).
 */
export const servePool = makeServePool({ tally, evict, callHere })

/** End every sandbox sandbox: the process is stopping. */
export const endSandboxes = () => {
  for (const sandbox of [...processes.values()].flat())
    endProcess(sandbox, "the platform is stopping", "idle")
}

export const loader: SandboxLoader = {
  get: Effect.fn("Sandbox.get")(function* <E, R>(
    id: string,
    getCode: () => SandboxCode | Effect.Effect<SandboxCode, E, R>,
  ) {
    evict()

    const made = getCode()
    const code = Effect.isEffect(made) ? yield* made : made

    const entrypoint = (party: string) =>
      new Proxy(
        {},
        {
          get: (_target, method) => {
            if (typeof method !== "string" || method === "then") return undefined

            return (...args: Array<unknown>) =>
              Effect.tryPromise({
                // Effect's signal: aborted when the run's caller is interrupted (its 30 s, a client gone), which ends the run here too.
                try: (signal) => call(id, code, method, args, signal, party),
                catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
              })
          },
        },
      )

    // SAFETY: the caller names the entrypoint's shape; its methods are made on demand from the names it calls.
    return { getEntrypoint: <Members>(party: string) => entrypoint(party) as Members }
  }),
}
