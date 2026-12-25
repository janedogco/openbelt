import { Schema } from "effect"

const sql = {
  sql: Schema.String,
  params: Schema.optionalKey(
    Schema.Array(Schema.Union([Schema.String, Schema.Number, Schema.Boolean, Schema.Null])),
  ),
}

const Source = Schema.Struct({
  file: Schema.String,
  format: Schema.optionalKey(Schema.Literals(["parquet", "csv", "json"])),
})

export const Request = Schema.Struct({
  ...sql,
  sources: Schema.optionalKey(Schema.Record(Schema.String, Source)),
})

export const Job = Schema.Struct({
  ...sql,
  files: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      size: Schema.Int,
      format: Schema.Literals(["parquet", "csv", "json"]),
    }),
  ),
})
