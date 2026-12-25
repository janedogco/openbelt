import { Schema } from "effect"
import type { Json } from "@openbelt/model"

export function serve(execute: (raw: Json) => Promise<Json>) {
  process.on("disconnect", () => process.exit(0))

  const respond = async (raw: Json) => {
    try {
      const result = await execute(raw)

      if (Buffer.byteLength(JSON.stringify(result)) > 240000)
        throw new Error("WASM result exceeds 240000 bytes")
      process.send?.({ result })
    } catch (error) {
      process.send?.({
        error: error instanceof Error ? error.message.slice(0, 700) : "WASM execution failed",
      })
    }
  }

  process.on("message", (raw) => {
    void respond(Schema.decodeUnknownSync(Schema.Json)(raw))
  })
}
