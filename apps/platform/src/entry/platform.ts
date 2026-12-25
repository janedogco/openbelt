// One platform process: the gateway answering HTTP, and the Durable Objects this process owns (runtime/actor.ts). Started by the
// supervisor (server.ts, runtime/supervisor.ts) with OPENBELT_PROCESS set, it serves once every platform process is ready.
import * as Effect from "effect/Effect"
import Gateway from "../gateway/index.ts"
import {
  bootPlatformProfile,
  platformPlugins,
  reloadPlugins,
  sealFileStore,
  startPlatformPlugins,
  stopPlatformPlugins,
} from "../plugins/kernel/index.ts"
import * as Runtime from "@openbelt/runtime"
import { resolveBind } from "@openbelt/runtime/admission"
import type { StartMessage } from "@openbelt/runtime/supervisor"
import { profile } from "./profile.ts"

/** Resolves when the supervisor says every platform process is ready (each knows the others' internal ports). */
const go = Promise.withResolvers<void>()

if (process.send === undefined) go.resolve()
else
  process.on("message", (message: StartMessage) => {
    // The supervisor's own messages are the only ones on this channel (sandbox.ts takes its sbx- ones).
    if (message.t === "go") {
      // From here the other processes serve and can call this one's objects: a stop signal waits until this one serves too.
      Runtime.keepStopSignals()
      go.resolve()
    } else if (message.t === "plugin-reload") {
      void reloadPlugins(message.force === true)
    }
  })

await Runtime.startExport()

Runtime.installVirtualClock()

// OPENBELT_JOURNAL: record what objects' turns read, for scripts/replay.ts. Nothing otherwise.
Runtime.startJournal()

// A stray rejection (a sandbox that ended under a run, an actor that slept) is logged, not the end of the platform.
process.on("unhandledRejection", (reason) => {
  Runtime.say("error", "unhandled rejection", {
    cause: reason instanceof Error ? (reason.stack ?? reason.message) : String(reason),
  })
})

Runtime.yieldOnFetch()

const port = Runtime.port("OPENBELT_PORT", 1337)

const bound = resolveBind(process.env["OPENBELT_SIGNIN"] ?? "local")

if (!bound.ok) {
  Runtime.say("error", bound.error)
  process.exit(1)
}

Runtime.captureConsole()

const namespace = Runtime.text("OPENBELT_NAMESPACE", "openbelt")

const bootError = await bootPlatformProfile(profile)

if (bootError !== undefined) {
  Runtime.say("error", bootError)
  process.exit(1)
}

await startPlatformPlugins()

try {
  sealFileStore(Runtime.fileStoreSchemeFromEnv(), { namespace })
} catch (error) {
  Runtime.say("error", error instanceof Error ? error.message : String(error))
  process.exit(1)
}

// A file store it can't write to (a wrong key, a missing bucket) stops the platform here, saying which, not each upload later.
const unusable = await Runtime.checkFileStore()

if (unusable !== undefined) {
  Runtime.say("error", unusable)
  process.exit(1)
}

const host = await Runtime.startHost({ namespace })

Runtime.sweepStoreEvery()

Runtime.sweepBlobCacheEvery()

process.send?.({ t: "ready" } satisfies StartMessage)

await go.promise

const worker = await Effect.runPromise(Runtime.observed(Gateway))

const server = Runtime.serve({
  port,
  ...(bound.hostname === undefined ? {} : { hostname: bound.hostname }),
  host,
  worker,
})

if (process.env["OPENBELT_PROCESS"] === "0")
  for (const observer of platformPlugins.dataObservers())
    await Effect.runPromise(Runtime.observed(observer.ready))

Runtime.stopOnSignals(server, stopPlatformPlugins)

const runtime =
  process.versions.bun === undefined ? `node ${process.version}` : `bun ${process.versions.bun}`

Runtime.say("info", `OpenBelt is up on :${port} (${runtime}, namespace ${namespace})`, {
  port,
  namespace,
})
