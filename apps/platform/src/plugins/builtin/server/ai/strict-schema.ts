import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import type { Json } from "@openbelt/model"
import { type JsonSchema, misfit } from "@openbelt/model/contracts"

const withNull = (schema: JsonSchema): JsonSchema => {
  if (schema.type !== undefined) {
    const types = Predicate.isString(schema.type) ? [schema.type] : [...schema.type]

    return types.includes("null") ? schema : { ...schema, type: [...types, "null"] }
  }

  if (schema.anyOf !== undefined) {
    return { ...schema, anyOf: [...schema.anyOf, { type: "null" }] }
  }

  return { anyOf: [schema, { type: "null" }] }
}

export type StrictJsonSchema = {
  type?: string | ReadonlyArray<string>
  description?: string
  enum?: ReadonlyArray<Json>
  const?: Json
  anyOf?: ReadonlyArray<StrictJsonSchema>
  items?: StrictJsonSchema
  properties?: Readonly<Record<string, StrictJsonSchema>>
  required?: ReadonlyArray<string>
  additionalProperties?: boolean
}

/**
 * Translate OpenBelt's JSON Schema subset into OpenAI's strict JSON Schema dialect:
 * every object gets `additionalProperties: false`, every property is listed in `required`
 * (optional ones become nullable), and unsupported numeric/string length bounds are stripped
 * from the provider hint while OpenBelt still enforces the original schema via `misfit()`.
 */
export const toStrictSchema = (schema: JsonSchema): StrictJsonSchema => {
  const out: StrictJsonSchema = {}

  if (schema.type !== undefined) out.type = schema.type

  if (schema.description !== undefined) out.description = schema.description

  if (schema.enum !== undefined) out.enum = schema.enum

  if (schema.const !== undefined) out.const = schema.const

  if (schema.anyOf !== undefined) out.anyOf = schema.anyOf.map(toStrictSchema)

  if (schema.items !== undefined) out.items = toStrictSchema(schema.items)

  if (schema.properties !== undefined) {
    const requiredSet = new Set(schema.required ?? [])
    const props: Record<string, StrictJsonSchema> = {}
    const allKeys = Object.keys(schema.properties)

    for (const key of allKeys) {
      const prop = schema.properties[key]

      if (prop === undefined) continue
      const normalized = requiredSet.has(key) ? prop : withNull(prop)

      props[key] = toStrictSchema(normalized)
    }

    out.type = schema.type ?? "object"
    out.properties = props
    out.required = allKeys
    out.additionalProperties = false
  } else if (schema.type === "object") {
    out.properties = {}
    out.required = []
    out.additionalProperties = false
  }

  return out
}

const stripOptionalNulls = (s: JsonSchema, v: Json): Json => {
  if (v === null || Predicate.isString(v) || Predicate.isNumber(v) || Predicate.isBoolean(v))
    return v

  if (Array.isArray(v)) {
    const itemSchema = s.items

    return itemSchema === undefined ? v : v.map((item) => stripOptionalNulls(itemSchema, item))
  }

  const props = s.properties

  if (props === undefined) return v

  const requiredSet = new Set(s.required ?? [])
  const result: Record<string, Json> = {}

  for (const [key, val] of Object.entries(v)) {
    const prop = props[key]

    if (prop === undefined) {
      result[key] = val
      continue
    }

    const allowsNull =
      prop.type === "null" ||
      (Array.isArray(prop.type) && prop.type.includes("null")) ||
      prop.anyOf?.some((sub) => sub.type === "null") === true

    if (val === null && !requiredSet.has(key) && !allowsNull) continue

    result[key] = stripOptionalNulls(prop, val)
  }

  return result
}

/**
 * Strip `null` values for keys that were optional (not in original `required`) and not nullable
 * in the original OpenBelt schema, then validate with OpenBelt's `misfit()`.
 */
export const normalizeAndValidateSchema = (
  schema: JsonSchema,
  raw: Json,
): { readonly ok: true; readonly data: Json } | { readonly ok: false; readonly error: string } => {
  const cleaned = stripOptionalNulls(schema, raw)
  const problem = misfit(schema, cleaned, "output")

  return problem === undefined ? { ok: true, data: cleaned } : { ok: false, error: problem }
}

export const decodeJsonObject = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
)

export const decodeJsonFromString = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))

export const stripJsonCodeFence = (raw: string): string => {
  const trimmed = raw.trim()
  const match = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed)

  return match?.[1]?.trim() ?? trimmed
}
