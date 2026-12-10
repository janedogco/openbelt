// How the process stops on SIGTERM or SIGINT: in order, each step capped, and a hard deadline over all of it. A handler that sent
// itself SIGTERM again, counting on no listener being left so the default action would end the process, never exited once a Chrome
// launched meanwhile (check_app, a home page's picture booked after a deploy) had added Puppeteer's listener (6 of 6 tries).
import type { Server } from "bun"
import { awakeHere, stopHost } from "./actor.ts"
import { say, stopExport } from "./observe.ts"
import { endSandboxes } from "./sandbox.ts"
import { closeLine } from "./turns.ts"

/** Past this the process exits whatever is still going. */
const DEADLINE_MS = 22_000

/** How long the requests in flight get to finish (a function's run, a page's write) before they are cut. */
const DRAIN_MS = 5000

/** How long /_health says the process is stopping, while it still serves, before it stops taking connections: Caddy checks every
 * 250 ms (scripts/ops/deploy/proxy.ts, health_fails 1), so 600 ms gives it two full checks to stop routing here before the socket closes. */
const UNHEALTHY_FIRST_MS = 600

const SIGNALS = ["SIGTERM", "SIGINT"] as const

type Signal = (typeof SIGNALS)[number]

const codeOf = (signal: Signal) => (signal === "SIGTERM" ? 143 : 130)

let stoppingSince: number | undefined

/** The stop signal that came while this process was starting (keepStopSignals), for stopOnSignals to act on. */
let kept: Signal | undefined

/** A second signal exits at once, as it does once the process serves. */
const keep = (signal: Signal) => () => {
  if (kept !== undefined) process.exit(codeOf(signal))

  kept = signal
}

const KEEP = { SIGTERM: keep("SIGTERM"), SIGINT: keep("SIGINT") } as const

/** Whether this process is stopping (/_health answers 503 then). */
export const stopping = () => stoppingSince !== undefined

/** `work`, or nothing once `ms` have passed. */
const capped = async (work: Promise<unknown>, ms: number) => {
  await Promise.race([work.catch(() => undefined), Bun.sleep(ms)])
}

const stop = async (
  server: Server<unknown>,
  signal: Signal,
  onBeforeExit?: () => Promise<void>,
) => {
  const code = codeOf(signal)
  const began = Date.now()
  const step = (what: string) => say("info", `shutdown: ${what}`, { ms: Date.now() - began })

  setTimeout(() => {
    step("past its deadline; exiting")
    process.exit(code)
  }, DEADLINE_MS)

  stoppingSince = began

  // Runs waiting in line for a sandbox are refused now, before they start, so their requests answer (a webhook 503 with
  // Retry-After) while this process still serves, rather than waiting on objects that are about to stop.
  closeLine()

  await Bun.sleep(UNHEALTHY_FIRST_MS)

  // No new connections (a proxy in front retries them on the process that serves next); the requests in flight finish, up to
  // DRAIN_MS. Then what's left is cut: pages' sockets (a graceful stop never returns while one is open; the page reconnects) and
  // requests past the cap.
  void server.stop(false)

  for (let waited = 0; waited < DRAIN_MS && server.pendingRequests > 0; waited += 50) {
    // oxlint-disable-next-line no-await-in-loop -- waiting for the requests in flight
    await Bun.sleep(50)
  }

  const cut = server.pendingRequests

  await capped(server.stop(true), 200)
  step(`stopped taking requests (${cut} cut)`)

  // The objects this process holds go to sleep, each finishing what it was doing (actor.ts); their files are closed, so the next
  // process to serve this data opens them whole.
  const awake = awakeHere().size

  await capped(stopHost(), 6000)
  step(`stopped ${awake} objects (${awakeHere().size} still awake)`)

  if (onBeforeExit !== undefined) await capped(onBeforeExit(), 1000)
  endSandboxes()
  await capped(stopExport(), 1000)
  step("done; exiting")
  process.exit(code)
}

/**
 * Keep a stop signal that comes before this process serves, for stopOnSignals. Once the supervisor lets the platform's processes
 * serve, the others can call this one's objects (actor-peers.ts), also while this one is still starting. A signal's default ended
 * it at once then, and the requests the others had in flight for its objects failed (RpcCallError: the socket connection was
 * closed; a write's 500, a tool's internal error).
 */
export const keepStopSignals = () => {
  for (const signal of SIGNALS) process.on(signal, KEEP[signal])
}

/** Stop in order on SIGTERM or SIGINT (a second one exits at once), and now if one came while the process was starting. */
export const stopOnSignals = (server: Server<unknown>, onBeforeExit?: () => Promise<void>) => {
  for (const signal of SIGNALS) {
    process.off(signal, KEEP[signal])
    process.on(signal, () => {
      if (stopping()) process.exit(codeOf(signal))

      void stop(server, signal, onBeforeExit)
    })
  }

  if (kept !== undefined) void stop(server, kept, onBeforeExit)
}
