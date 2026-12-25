import { ranges, type InputFile } from "./ranges.ts"
import { spawn } from "node:child_process"
import { Refused, type Json } from "@openbelt/model"
import * as Runtime from "@openbelt/runtime"
import { Effect, Schema } from "effect"
import type { InternalAppCapabilityContext } from "../../../contracts/app-capability.ts"

const Reply = Schema.decodeUnknownSync(
  Schema.Union([Schema.Struct({ result: Schema.Json }), Schema.Struct({ error: Schema.String })]),
)

const limit = 256 * 1024

type Pending = { resolve: (value: Json) => void; reject: (error: Error) => void }

function start(script: string, scope: string) {
  let pending: Pending | undefined
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const stop = (reason = "WASM worker stopped") => {
    if (stopped) return
    stopped = true
    clearTimeout(timer)
    child.kill("SIGKILL")
    pending?.reject(new Error(reason))
    pending = undefined
  }

  const child = spawn(process.execPath, [script], {
    cwd: "/",
    env: {},
    stdio: ["pipe", "pipe", "ignore", "ipc"],
  })

  if (!child.stdout || !child.stdin) {
    stop()
    throw new Error("WASM pipes unavailable")
  }

  const inputs = ranges(child.stdout, child.stdin, stop)
  child.on("error", () => stop())
  child.on("exit", () => stop())
  child.on("message", (message) => {
    if (!pending) return stop()

    try {
      const reply = Reply(message)
      clearTimeout(timer)

      if ("error" in reply) pending.reject(new Error(reply.error.slice(0, 700)))
      else pending.resolve(reply.result)
      pending = undefined
      timer = setTimeout(() => stop(), 60000)
      timer.unref()
    } catch {
      stop("Invalid WASM response")
    }
  })

  return {
    scope,
    stop,
    get busy() {
      return !!pending
    },
    get stopped() {
      return stopped
    },
    run(payload: Readonly<Record<string, Json>>, files: readonly InputFile[]) {
      inputs(files)
      clearTimeout(timer)

      return new Promise<Json>((resolve, reject) => {
        pending = { resolve, reject }
        timer = setTimeout(() => stop("WASM timed out after 7.5 seconds"), 7500)

        try {
          child.send(payload)
        } catch {
          stop()
        }
      })
    },
  }
}

export function workerPool(script: string) {
  let workers: Array<ReturnType<typeof start>> = []
  let closed = false

  return {
    close() {
      closed = true

      for (const worker of workers) worker.stop()
    },
    run: Effect.fnUntraced(function* (
      ctx: InternalAppCapabilityContext,
      payload: Readonly<Record<string, Json>>,
      files: readonly InputFile[] = [],
    ) {
      if (
        !ctx.caller ||
        !ctx.workspaceId ||
        ctx.env !== undefined ||
        ctx.authority.kind !== "person" ||
        !ctx.authority.present
      )
        return yield* new Refused({ message: "Use a signed-in live function to run WASM" })

      if (Buffer.byteLength(JSON.stringify(payload)) > limit)
        return yield* new Refused({ message: "Reduce WASM input to 256 KiB" })
      const scope = JSON.stringify([ctx.workspaceId, ctx.appId])

      return yield* Runtime.away(
        Effect.tryPromise({
          try: async () => {
            if (closed) throw new Error("WASM plugin unloaded")
            workers = workers.filter((w) => !w.stopped)
            let worker = workers.find((w) => w.scope === scope && !w.busy)

            if (!worker) {
              if (workers.length >= 2) {
                const idle = workers.find((w) => !w.busy)

                if (!idle) throw new Error("WASM workers busy, retry later")
                idle.stop()
                workers = workers.filter((w) => w !== idle)
              }

              worker = start(script, scope)
              workers.push(worker)
            }

            return worker.run(payload, files)
          },
          catch: (error) =>
            new Refused({
              message: error instanceof Error ? error.message : "WASM execution failed",
            }),
        }),
      )
    }),
  }
}
