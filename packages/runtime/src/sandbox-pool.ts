// One pool of sandboxes per machine (IPC between platform processes and the supervisor): with a pool per process, each of 4
// processes started a workspace's sandboxes, and 50 workspaces' took 15 of a machine's 16 GB. A process's run goes to the
// supervisor over its IPC channel (the code once per version, then the method and the arguments as JSON), the supervisor runs it
// in the workspace's sandbox and sends each of the run's calls out (a db call, a fetch) back to the process the run belongs to,
// which answers it in the run's event as before.
import { away, handingOut, reenter } from "./events.ts"
import { recordBoxesMade, recordSandbox, recordSandboxCpu } from "./metrics.ts"

export type SandboxCode = {
  /** The module a run imports; its default export is the entrypoint class. */
  readonly mainModule: string
  /** Every module of the sandbox by path (relative to its root). */
  readonly modules: Readonly<Record<string, string>>
  /** A run is stopped after this long. */
  readonly wallMs: number
  /** Whose code it is (a workspace): each tenant's code runs in processes of its own, never beside another's. */
  readonly tenant: string
}

type Reply = unknown

/** A replay (scripts/ops/replay/index.ts): a run is an away block the journal answers; one that would really run is refused. */
export const REPLAYING = process.env["OPENBELT_REPLAY"] === "1"

export const ABANDONED = "the run was abandoned: its caller stopped waiting for it"

/** What a platform process and its supervisor send each other about runs. */
export type PoolMessage =
  | {
      readonly t: "sbx-run"
      readonly req: string
      readonly id: string
      readonly code: SandboxCode | undefined
      readonly party: string
      readonly method: string
      readonly args: string
    }
  | { readonly t: "sbx-abort"; readonly req: string }
  | {
      readonly t: "sbx-host-reply"
      readonly req: string
      readonly call: number
      readonly ok: boolean
      readonly text: string
    }
  | {
      readonly t: "sbx-done"
      readonly req: string
      readonly ok: boolean
      readonly text: string
      readonly missing?: boolean
    }
  | { readonly t: "sbx-host"; readonly req: string; readonly call: number; readonly op: string }
  | {
      readonly t: "sbx-stats"
      readonly processes: number
      readonly boxes: number
      readonly made: number
      readonly cpuMs: number
      readonly wasmBytes: number
      readonly peakBytes: number
    }

// A replay takes the path the recorded process took (its runs are answered by the journal: nothing reaches a pool).
export const pooled =
  process.env["OPENBELT_SANDBOX_POOL"] === "parent" && (process.send !== undefined || REPLAYING)

type PoolRun = {
  readonly resolve: (value: unknown) => void
  readonly reject: (error: Error) => void
  readonly host: ((op: unknown) => Promise<Reply>) | undefined
  readonly again: () => void
}

const poolRuns = new Map<string, PoolRun>()

/** The versions this process sent the pool (each is sent once, then named by id). */
const sentToPool = new Set<string>()

const toPool = (message: PoolMessage) => process.send?.(message)

/** The pool's boxes made, as last told: what this process's counter has added so far. */
let poolMadeSeen = 0

/** The pool's CPU time, as last told. */
let poolCpuMsSeen = 0

const fromPool = (message: PoolMessage) => {
  // The pool's numbers, so this process's /_ops/metrics shows the machine's sandboxes (they live in the supervisor).
  if (message.t === "sbx-stats") {
    recordSandbox(message)

    if (message.made > poolMadeSeen) recordBoxesMade(message.made - poolMadeSeen)

    poolMadeSeen = message.made

    if (message.cpuMs > poolCpuMsSeen) recordSandboxCpu((message.cpuMs - poolCpuMsSeen) / 1000)

    poolCpuMsSeen = message.cpuMs

    return
  }

  const run = poolRuns.get(message.req)

  if (run === undefined) return

  if (message.t === "sbx-done") {
    // The supervisor started again and has lost the code: send it with the run once more.
    if (message.missing === true) return run.again()

    poolRuns.delete(message.req)

    if (!message.ok) return run.reject(new Error(message.text))

    try {
      return run.resolve(JSON.parse(message.text))
    } catch {
      return run.reject(new Error("the sandbox answered with something that isn't JSON"))
    }
  }

  if (message.t !== "sbx-host") return

  const reply = (ok: boolean, text: string) =>
    toPool({ t: "sbx-host-reply", req: message.req, call: message.call, ok, text })

  if (run.host === undefined) return reply(false, "this run takes no calls out")

  void run.host(JSON.parse(message.op)).then(
    (value) => reply(true, JSON.stringify(value)),
    (error: unknown) => reply(false, error instanceof Error ? error.message : String(error)),
  )
}

if (pooled)
  process.on("message", (message: PoolMessage) => {
    if (typeof message === "object" && message !== null && message.t.startsWith("sbx-"))
      fromPool(message)
  })

/** A run in the machine's pool, in the supervisor: as callHere, the waits and the calls out the same. */
export const callPooled = async (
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

  const crossing = JSON.stringify(args.map((a) => (typeof a === "function" ? { __host: true } : a)))

  handingOut(host)

  return await away(
    () =>
      new Promise((resolve, reject) => {
        if (REPLAYING) throw new Error("replay: a sandbox run outside a turn was not run")

        const req = crypto.randomUUID()

        const send = (withCode: boolean) => {
          toPool({
            t: "sbx-run",
            req,
            id,
            code: withCode ? code : undefined,
            party,
            method,
            args: crossing,
          })
          sentToPool.add(id)
        }

        const abandoned = () => toPool({ t: "sbx-abort", req })

        const settle =
          <A>(f: (value: A) => void) =>
          (value: A) => {
            signal.removeEventListener("abort", abandoned)
            f(value)
          }

        if (signal.aborted) {
          reject(new Error(ABANDONED))

          return
        }

        poolRuns.set(req, {
          resolve: settle(resolve),
          reject: settle(reject),
          host: host === undefined ? undefined : reenter(host),
          again: () => send(true),
        })

        signal.addEventListener("abort", abandoned, { once: true })
        send(!sentToPool.has(id))
      }),
  )
}

/** The code of each version a platform process sent, kept for its runs after the first. */
const poolCode = new Map<string, SandboxCode>()

const POOL_CODE_KEPT = 2000

type PoolLocal = {
  readonly tally: () => {
    readonly processes: number
    readonly boxes: number
    readonly made: number
    readonly cpuMs: number
    readonly wasmBytes: number
    readonly peakBytes: number
  }
  readonly evict: () => void
  readonly callHere: (
    id: string,
    code: SandboxCode,
    method: string,
    args: ReadonlyArray<unknown>,
    signal: AbortSignal,
    party: string,
  ) => Promise<unknown>
}

/**
 * Build the supervisor's side of the pool for one platform process: what to do with each message it sends, and what to do when it
 * ends (its runs are abandoned).
 */
export const makeServePool = (local: PoolLocal) => (send: (message: PoolMessage) => void) => {
  const runs = new Map<string, AbortController>()

  const stats = setInterval(() => send({ t: "sbx-stats", ...local.tally() }), 2000)

  stats.unref()

  const hostCalls = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()

  let calls = 0

  const onMessage = (message: PoolMessage) => {
    if (message.t === "sbx-abort") return runs.get(message.req)?.abort()

    if (message.t === "sbx-host-reply") {
      const key = `${message.req}:${message.call}`
      const waiting = hostCalls.get(key)

      hostCalls.delete(key)

      if (waiting === undefined) return

      if (!message.ok) return waiting.reject(new Error(message.text))

      try {
        return waiting.resolve(JSON.parse(message.text))
      } catch {
        return waiting.reject(new Error("a call out answered with something that isn't JSON"))
      }
    }

    if (message.t !== "sbx-run") return

    // Idle tenants' sandboxes end here, as loader.get ends them in a platform running alone.
    local.evict()

    const code = message.code ?? poolCode.get(message.id)

    if (code === undefined)
      return send({ t: "sbx-done", req: message.req, ok: false, text: "", missing: true })

    if (message.code !== undefined) {
      poolCode.delete(message.id)
      poolCode.set(message.id, message.code)

      if (poolCode.size > POOL_CODE_KEPT) poolCode.delete(poolCode.keys().next().value ?? "")
    }

    const req = message.req

    const host = (op: unknown) =>
      new Promise<unknown>((resolve, reject) => {
        const at = calls++

        hostCalls.set(`${req}:${at}`, { resolve, reject })
        send({ t: "sbx-host", req, call: at, op: JSON.stringify(op) })
      })

    // SAFETY: the arguments crossed as the JSON callPooled made; the marker stands where the callback was.
    const parsed = JSON.parse(message.args) as Array<unknown>

    const args = parsed.map((a) =>
      typeof a === "object" && a !== null && "__host" in a ? host : a,
    )

    const controller = new AbortController()

    runs.set(req, controller)

    const finish = async () => {
      try {
        const value = await local.callHere(
          message.id,
          code,
          message.method,
          args,
          controller.signal,
          message.party,
        )

        // The numbers first: a metrics read right after a run sees the boxes it made.
        send({ t: "sbx-stats", ...local.tally() })
        send({ t: "sbx-done", req, ok: true, text: JSON.stringify(value ?? null) })
      } catch (error) {
        send({
          t: "sbx-done",
          req,
          ok: false,
          text: error instanceof Error ? error.message : String(error),
        })
      } finally {
        runs.delete(req)
      }
    }

    void finish()
  }

  const gone = () => {
    clearInterval(stats)

    for (const controller of runs.values()) controller.abort()

    runs.clear()

    for (const waiting of hostCalls.values())
      waiting.reject(new Error("the platform process the run belongs to ended"))

    hostCalls.clear()
  }

  return { onMessage, gone }
}
