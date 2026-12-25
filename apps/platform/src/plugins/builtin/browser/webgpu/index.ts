import { Effect, Option, Schema } from "effect"
import { define } from "../../../kernel/host.ts"

const name = Schema.String.check(Schema.isPattern(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/))

const job = Schema.Struct({ id: Schema.String, name, input: Schema.Json, expires: Schema.Number })

const report = Schema.Struct({ id: Schema.String, result: Schema.Json })

const request = Schema.decodeUnknownOption(
  Schema.Union([
    Schema.Struct({ op: Schema.Literal("submit"), name, input: Schema.Json }),
    Schema.Struct({ op: Schema.Literal("read") }),
    Schema.Struct({ op: Schema.Literal("report"), ...report.fields }),
  ]),
)

export const webgpuPlugin = define({
  id: "webgpu",
  effect: Effect.fn("plugin.webgpu")(function* (host) {
    yield* host.app.registerCapability({
      name: "gpuJob",
      description: "Coordinate a named compute job with the caller's open app.",
      handle: Effect.fnUntraced(function* (input, ctx) {
        const me = ctx.caller?.email

        if (!me) return { error: "Sign in to use device jobs." }
        const decoded = request(input)

        if (Option.isNone(decoded))
          return {
            error:
              "Submit a name and JSON input, read the current job or report its id and result.",
          }
        const msg = decoded.value
        const key = JSON.stringify([ctx.app, ctx.env, me])
        const now = Date.now()

        if (msg.op === "submit") {
          const next = {
            id: crypto.randomUUID(),
            name: msg.name,
            input: msg.input,
            expires: now + 300000,
          }

          yield* ctx.storage.set(key, next)

          return { id: next.id, expires: next.expires }
        }

        const current = yield* ctx.storage.get(key)

        if (!Schema.is(job)(current) || current.expires <= now) return null
        const outputKey = key + ":result"

        if (msg.op === "report") {
          if (msg.id !== current.id) return { error: "Job replaced. Read the current job." }
          yield* ctx.storage.set(outputKey, { id: msg.id, result: msg.result })

          return { id: msg.id }
        }

        const output = yield* ctx.storage.get(outputKey)

        if (Schema.is(report)(output) && output.id === current.id)
          return { id: current.id, result: output.result }

        return current
      }),
    })
  }),
})
