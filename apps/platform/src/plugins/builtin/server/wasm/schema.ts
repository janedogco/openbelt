import { Schema } from "effect"

export const Command = Schema.Struct({
  path: Schema.String,
  sha256: Schema.String,
  args: Schema.optionalKey(Schema.Array(Schema.String)),
})

export const Request = Schema.Struct({
  module: Schema.String,
  input: Schema.Json,
  format: Schema.optionalKey(Schema.Literals(["json", "text", "base64"])),
  binary: Schema.optionalKey(Schema.Boolean),
})
