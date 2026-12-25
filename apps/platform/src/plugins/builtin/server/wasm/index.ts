import { Refused } from "@openbelt/model"
import { Effect, Option, Schema } from "effect"
import { join, isAbsolute } from "node:path"
import { defineInternal } from "../../../kernel/host.ts"
import { workerPool } from "./pool.ts"
import { Command, Request } from "./schema.ts"

export const wasmPlugin = defineInternal({
  id: "wasm",
  effect: Effect.fn("plugin.wasm")(function* (host) {
    const commands = Schema.decodeUnknownSync(Schema.Record(Schema.String, Command))(
      host.config ?? {},
    )

    const pool = workerPool(join(import.meta.dir, "worker.ts"))
    yield* Effect.addFinalizer(() => Effect.sync(() => pool.close()))
    yield* host.internal.registerAppCapability({
      id: "wasm",
      name: "wasm",
      opNames: ["wasmRun"],
      budget: "requests",
      harnessExpr: '{run: request => call({op:"wasmRun",request})}',
      handle: Effect.fnUntraced(function* (op, ctx) {
        const request = Schema.decodeUnknownOption(Request)(op.request)

        if (Option.isNone(request))
          return yield* new Refused({ message: "Pass {module,input} to ctx.wasm.run" })
        const { module } = request.value
        const command = Object.hasOwn(commands, module) ? commands[module] : undefined

        if (!command || !isAbsolute(command.path))
          return yield* new Refused({
            message:
              "Use an installed WASM module: " +
              (Object.keys(commands).join(", ") || "none configured"),
          })

        return yield* pool.run(ctx, { command, request: request.value })
      }),
    })
  }),
})
