import { Refused } from "@openbelt/model"
import { Effect, Option, Schema } from "effect"
import { join } from "node:path"
import { defineInternal } from "../../../kernel/host.ts"
import { workerPool } from "../wasm/pool.ts"
import type { InputFile } from "../wasm/ranges.ts"
import { Request } from "./schema.ts"

export const duckdbPlugin = defineInternal({
  id: "duckdb",
  effect: Effect.fn("plugin.duckdb")(function* (host) {
    const pool = workerPool(join(import.meta.dir, "worker.ts"))
    yield* Effect.addFinalizer(() => Effect.sync(() => pool.close()))
    yield* host.internal.registerAppCapability({
      id: "duckdb",
      name: "duckdb",
      opNames: ["duckdbQuery"],
      budget: "requests",
      harnessExpr: '{query: request => call({op:"duckdbQuery",request})}',
      handle: Effect.fnUntraced(function* (op, ctx) {
        const request = Schema.decodeUnknownOption(Request)(op.request)

        if (Option.isNone(request))
          return yield* new Refused({ message: "Pass {sql,params?,sources?} to ctx.duckdb.query" })
        const { sql, params = [], sources = {} } = request.value

        if (
          !sql.trim() ||
          sql.includes("\0") ||
          params.length > 64 ||
          Object.keys(sources).length > 8
        )
          return yield* new Refused({
            message: "Provide SQL, up to 64 parameters and up to eight files",
          })
        const inputs: InputFile[] = []
        const files = []

        for (const [name, { file, format = "parquet" }] of Object.entries(sources)) {
          if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/.test(name))
            return yield* new Refused({ message: "Use a simple SQL identifier for each source" })

          const [record] = yield* (yield* ctx.sql.exec<{ id: string; size: number }>(
            "SELECT id, size FROM files WHERE id = ? AND env = ?",
            file,
            ctx.env ?? "",
          )).toArray()

          if (!record || !ctx.workspaceId)
            return yield* new Refused({ message: "Use a file uploaded to this app" })
          inputs.push({
            key: ctx.workspaceId + "/" + ctx.appId + "/" + record.id,
            size: record.size,
          })
          files.push({ name, size: record.size, format })
        }

        return yield* pool.run(ctx, { sql, params, files }, inputs)
      }),
    })
  }),
})
