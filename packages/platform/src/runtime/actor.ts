// Durable Objects, run in this process. Each object lives in one of the machine's platform processes, the one its key hashes to
// (runtime/supervisor.ts starts OPENBELT_PROCESSES of them): started on first use, its SQLite a file in OPENBELT_DATA named after its key
// (localdb.ts), put to sleep when idle. Every way in (a call, an HTTP request, a page's socket, a job coming due) is one event
// (events.ts): one at a time per object. A request that lands on another process goes to the owner over loopback.
import { chmodSync, mkdirSync, readdirSync } from "node:fs"
import { join as joinPath } from "node:path"
import { INFLIGHT, machineCapture, STOP_CAPTURE_MS } from "./actor-inspect.ts"
import {
  ensureLocal,
  fireLocal,
  instanceAwake,
  putToSleep,
  restartStuck,
  sleepHere,
  sleepIdle,
} from "./actor-lifecycle.ts"
import {
  peerSocketUrl,
  portFor,
  sendPeerCall,
  sendPeerFetch,
  serializeRequest,
  startPeerServer,
} from "./actor-peers.ts"
import { attachHere } from "./actor-sockets.ts"
import {
  argsOf,
  callHere,
  encode,
  execute,
  fetchHere,
  type Host,
  type HostOptions,
  type Instance,
  isHostStopping,
  isMine,
  isReplaying,
  live,
  localObjects,
  member,
  nameOf,
  setHostNamespace,
  setHostStopping,
  setReplaying,
  shared,
} from "./actor-state.ts"
import { initWakes } from "./actor-wakes.ts"
import { wallNow } from "./clock.ts"
import {
  away,
  current,
  ObjectRestarted,
  refusedAsleep,
  STUCK_MS,
  turnsNow,
  watchTurns,
} from "./events.ts"
import { stopJobs } from "./jobs.ts"
import { capture } from "./journal-bundle.ts"
import { flushBundleUploads, startBundleUploader } from "./journal-upload.ts"
import {
  crashedProcesses,
  crashSeen,
  heldIncident,
  onIncident,
  windowSink,
} from "./journal-window.ts"
import { dataDir } from "./localdb.ts"
import { objectFileId } from "./object-id.ts"
import { type Transport, useTransport } from "./object.ts"
import { say } from "./observe.ts"

export {
  awakeHere,
  hasFile,
  type Host,
  type HostOptions,
  hostNamespace,
  type LocalPeer,
} from "./actor-state.ts"

// fallow-ignore-next-line unused-type -- Public return type of localActors() kept on actor.ts facade
export type { ActorView } from "./actor-state.ts"

// fallow-ignore-next-line unused-type -- Public parameter type of Host.attach() kept on actor.ts facade
export type { PageEnd } from "./actor-state.ts"

export { type PeerMessage } from "./actor-peers.ts"

export {
  journalBundle,
  journalStatus,
  localActors,
  type MachineCapture,
  machineCapture,
  machineInflight,
  machineLogs,
  machineMetrics,
  machineTrace,
  machineTurns,
  releaseActorTurn,
} from "./actor-inspect.ts"

export { sleepActor } from "./actor-lifecycle.ts"

export { replayMessage, replayObject, replayStop } from "./actor-replay.ts"

// fallow-ignore-next-line unused-type -- Public parameter type of replayMessage() kept on actor.ts facade
export type { ReplayMessage } from "./actor-replay.ts"

// ---- transport and cross-actor dispatch ----
//
// `away(...)` calls stay in this file so events.ts's RUNTIME stack filter attributes turn violations to the platform caller.

/** A call sent to the process holding the object (its internal server): one away for the whole RPC, matching callOwned. */
const forwardCall = async (
  port: number,
  cls: string,
  name: string,
  method: string,
  args: string,
  parent: string | undefined,
): Promise<unknown> => await away(() => sendPeerCall(port, cls, name, method, args, parent))

/** A request sent to the process holding the object, answered as the engine answers one (a serialized response: a 101 too). */
const forwardFetch = async (port: number, cls: string, name: string, request: Request) => {
  const body = JSON.stringify(await serializeRequest(request))

  return await away(() => sendPeerFetch(port, cls, name, body))
}

/**
 * A call or a request, run on the object's instance here. One refused because that instance went to sleep before it had its turn
 * (put to sleep by hand, or its app deleted) never ran: it goes to the next instance, once, instead of failing its caller. While the
 * process stops it fails, as every new event does then. All of it is one away block of the caller: finding or starting the object
 * too, so a call refused before it reached the object (the process stopping) is an answer the journal keeps, as a replay asks it.
 */
const onInstance = async <A>(
  cls: string,
  name: string,
  run: (instance: Instance) => Promise<A>,
): Promise<A> => await away(async () => await reach(cls, name, run, 0))

const reach = async <A>(
  cls: string,
  name: string,
  run: (instance: Instance) => Promise<A>,
  attempt: number,
): Promise<A> => {
  const id = objectFileId(cls, name)

  try {
    const object = await ensureLocal(cls, name)
    const instance = await instanceAwake(object, cls)

    object.used = wallNow()

    return await run(instance)
  } catch (error) {
    // Only this object's sleep/restart before this event began: another object's restart from a nested call means this event ran.
    if (attempt >= 2 || isHostStopping() || !refusedAsleep(error, id)) throw error

    return await reach(cls, name, run, attempt + 1)
  }
}

const callOwned = async (
  cls: string,
  name: string,
  method: string,
  args: string,
  parent: string | undefined,
) => await onInstance(cls, name, (instance) => callHere(instance, method, argsOf(args), parent))

/** A request the object's restart caught under way answers 503: its outcome is unknown, and sending it again is the client's call. */
const fetchOwned = async (cls: string, name: string, request: Request) =>
  await onInstance(cls, name, (instance) => fetchHere(instance, request)).catch(
    (error: unknown) => {
      if (!(error instanceof ObjectRestarted) || error.actorId !== objectFileId(cls, name))
        throw error

      return new Response(`${error.message}\n`, {
        status: 503,
        headers: {
          "retry-after": "1",
          "x-openbelt-restarted": "1",
          "content-type": "text/plain",
        },
      })
    },
  )

const unsent = async (cls: string, name: string): Promise<never> =>
  await Promise.reject(new Error(`replay: a call to ${nameOf(cls, name)} was not sent`))

/**
 * Calls and requests from objects to objects: an object calling itself runs the member in its turn; one this process owns runs here;
 * another's goes to its process. Replaying (`isLive` false), nothing is sent: local and forwarded calls both take one away block.
 */
const transportWith = (
  mine: (cls: string, name: string) => boolean,
  isLive: boolean,
): Transport => ({
  call: async (cls, name, method, args, parent) => {
    const held = current()

    if (held !== undefined && held.cls === cls && held.name === name && !held.ended) {
      const instance = live.get(nameOf(cls, name))

      if (instance !== undefined)
        return encode(await execute(instance, member(instance, method, argsOf(args)), parent))
    }

    if (!isLive) return await away(async () => await unsent(cls, name))

    if (mine(cls, name)) return await callOwned(cls, name, method, args, parent)

    return await forwardCall(await portFor(cls, name), cls, name, method, args, parent)
  },
  fetch: async (cls, name, request) => {
    if (!isLive) return await away(async () => await unsent(cls, name))

    if (mine(cls, name)) return await fetchOwned(cls, name, request)

    return await forwardFetch(await portFor(cls, name), cls, name, request)
  },
})

// ---- hosting ----

/** Stop the objects this process runs; set once the host runs. */
export let stopHost: () => Promise<void> = async () => undefined

/** Run this process's objects: arm the wake-ups it owns, sleep idle objects, and serve the machine's other processes. */
export const startHost = async (options: HostOptions): Promise<Host> => {
  setHostNamespace(options.namespace)

  const where = joinPath(dataDir(), options.namespace)

  mkdirSync(where, { recursive: true })
  // Every workspace's data is in there: the platform's user alone may open it, not the sandboxes' or check_app's Chrome's.
  chmodSync(dataDir(), 0o700)

  initWakes(where, isMine, fireLocal)

  setInterval(sleepIdle, 5000).unref()

  if (!isReplaying() && STUCK_MS > 0) watchTurns(restartStuck)

  stopHost = async () => {
    setHostStopping(true)
    stopJobs()

    // The objects with an event under way as the process stops: their windows are an incident (events cut short, or never ending).
    // Captured first, at most STOP_CAPTURE_MS: an event that never ends holds the sleep below past the stop's cap.
    const busy = turnsNow().map((t) => t.actorId)
    const sink = windowSink()

    if (sink !== undefined && busy.length > 0)
      await Promise.race([
        capture(sink.dir, { why: "process stop", actors: busy, auto: true, last: true }).catch(
          (error: unknown) => {
            say("warn", `journal: the stop's capture failed: ${String(error)}`, {})
          },
        ),
        Bun.sleep(STOP_CAPTURE_MS),
      ])

    // putToSleep, as an idle sleep: each object is marked sleeping, so nothing that asks for it meanwhile gets its closing context.
    await Promise.all([...localObjects].map(async ([key, o]) => await putToSleep(key, o)))

    await sink?.drain()
    await flushBundleUploads(3000)
  }

  const sink = windowSink()

  if (sink !== undefined) {
    startBundleUploader(sink.dir)

    // A trigger (a 5xx, a turns: error line, a slow event) captures the objects it names, or its trace's.
    onIncident((why, about) => {
      void machineCapture({ why, auto: true, ...about }).catch((error: unknown) => {
        say("warn", `journal: a capture (${why}) failed: ${String(error)}`, {})
      })
    })

    // An event holding its turn too long is an incident while it holds (one that never ends never logs its slow: line).
    setInterval(() => {
      for (const t of turnsNow()) if (t.owner !== null) heldIncident(t.actorId, t.owner.ms)
    }, 5000).unref()

    // A process of this machine that died without stopping (a kill, a crash): its objects' last windows.
    setTimeout(() => {
      for (const pid of crashedProcesses(sink.dir)) {
        crashSeen(sink.dir, pid)
        void capture(sink.dir, {
          why: `process ${pid} ended without stopping`,
          auto: true,
          last: true,
          actors: readdirSync(joinPath(sink.dir, "o")).filter((actor) =>
            readdirSync(joinPath(sink.dir, "o", actor)).some((n) => n.split("-")[1] === pid),
          ),
        }).catch(() => undefined)
      }
    }, 5000).unref()
  }

  if (shared) {
    startPeerServer({
      callOwned,
      fetchOwned,
      sleepHere,
      attachHere,
      inflightLimit: INFLIGHT,
    })
  }

  useTransport(transportWith(isMine, true))

  return {
    attach: attachHere,
    peerSocket: peerSocketUrl,
  }
}

/** This process replays: objects' files are under <data>/<ns>, wake-ups are off, and calls go nowhere. */
export const replayHost = (ns: string) => {
  setHostNamespace(ns)
  setReplaying(true)
  useTransport(transportWith(isMine, false))
}
