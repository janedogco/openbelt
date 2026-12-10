// JSON Schema validator for plugin MCP tool arguments backed by Ajv (Draft 2020-12 with Draft-07 fallback).
// Overrides Ajv's O(n^2) uniqueItems with O(n) canonical sorted-key JSON hashing, caches compiled validators
// weakly per schema object (auto-GC on plugin reload), clears Ajv's schema table after each compile to avoid
// cross-plugin $id collisions, and fails closed on invalid schemas, unresolved $ref, or depth overflow.
import type { Json } from "@openbelt/model"
import Ajv7 from "ajv"
import Ajv2020, { type ErrorObject, type ValidateFunction } from "ajv/dist/2020.js"
import * as Predicate from "effect/Predicate"

const MAX_CANONICAL_DEPTH = 256

class DepthLimitError extends Error {
  constructor() {
    super("arguments exceed maximum nesting depth")
  }
}

const canonicalJson = (value: Json, depth: number): string => {
  if (depth > MAX_CANONICAL_DEPTH) throw new DepthLimitError()

  if (
    value === null ||
    Predicate.isString(value) ||
    Predicate.isNumber(value) ||
    Predicate.isBoolean(value)
  ) {
    return JSON.stringify(value)
  }

  if (Array.isArray(value)) {
    let out = "["

    for (let i = 0; i < value.length; i += 1) {
      if (i > 0) out += ","

      const item = value[i]

      out += item === undefined ? "null" : canonicalJson(item, depth + 1)
    }

    return `${out}]`
  }

  const entries = Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  let out = "{"

  for (let i = 0; i < entries.length; i += 1) {
    if (i > 0) out += ","

    const entry = entries[i]

    if (entry !== undefined) {
      out += `${JSON.stringify(entry[0])}:${canonicalJson(entry[1], depth + 1)}`
    }
  }

  return `${out}}`
}

const configureAjv = <T extends Ajv2020 | Ajv7>(ajv: T): T => {
  ajv.removeKeyword("uniqueItems")
  ajv.addKeyword({
    keyword: "uniqueItems",
    type: "array",
    schemaType: "boolean",
    error: { message: "must NOT have duplicate items" },
    validate(schemaVal: boolean, data: ReadonlyArray<Json>): boolean {
      if (!schemaVal || data.length <= 1) return true

      const seen = new Set<string>()

      for (const item of data) {
        const key = canonicalJson(item, 0)

        if (seen.has(key)) return false

        seen.add(key)
      }

      return true
    },
  })

  return ajv
}

let ajv2020Instance: Ajv2020 | undefined

let ajv7Instance: Ajv7 | undefined

const getAjv2020 = (): Ajv2020 => {
  ajv2020Instance ??= configureAjv(
    new Ajv2020({ strict: false, allErrors: false, validateFormats: false }),
  )

  return ajv2020Instance
}

const getAjv7 = (): Ajv7 => {
  ajv7Instance ??= configureAjv(
    new Ajv7({ strict: false, allErrors: false, validateFormats: false }),
  )

  return ajv7Instance
}

type CompiledEntry =
  | { readonly ok: true; readonly validate: ValidateFunction }
  | { readonly ok: false; readonly error: string }

const compiledCache = new WeakMap<object, CompiledEntry>()

const compileWith = (ajv: Ajv2020 | Ajv7, schema: Readonly<Record<string, Json>>) => {
  try {
    return ajv.compile(schema)
  } finally {
    ajv.removeSchema()
  }
}

const stripSchemaKeyword = (schema: Readonly<Record<string, Json>>) =>
  Object.hasOwn(schema, "$schema")
    ? Object.fromEntries(Object.entries(schema).filter(([key]) => key !== "$schema"))
    : schema

const compileSchema = (schema: Readonly<Record<string, Json>>): CompiledEntry => {
  const cached = compiledCache.get(schema)

  if (cached !== undefined) return cached

  const rawUri = schema["$schema"]
  const uri = Predicate.isString(rawUri) ? rawUri : ""

  const preferDraft7 =
    uri.includes("draft-07") || uri.includes("draft-06") || uri.includes("draft-04")

  const compiledInput = stripSchemaKeyword(schema)

  let entry: CompiledEntry

  try {
    const validate = compileWith(preferDraft7 ? getAjv7() : getAjv2020(), compiledInput)

    entry =
      "$async" in validate && validate.$async === true
        ? { ok: false, error: "invalid tool inputSchema: $async schemas are not supported" }
        : { ok: true, validate }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)

    entry = { ok: false, error: `invalid tool inputSchema: ${msg}` }
  }

  compiledCache.set(schema, entry)

  return entry
}

const formatAjvError = (err: ErrorObject | undefined): string => {
  if (err === undefined) return "arguments are invalid"

  const rawPath = err.instancePath

  const path =
    rawPath === ""
      ? "arguments"
      : `arguments.${rawPath
          .slice(1)
          .split("/")
          .map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"))
          .join(".")}`

  return `${path} ${err.message ?? "is invalid"}`
}

const isJsonObject = (value: Json): value is Readonly<Record<string, Json>> =>
  Predicate.isObject(value) && !Array.isArray(value)

/** Validates a JSON value against a JSON Schema. Returns an error string or undefined when valid. */
export const validateJsonSchema = (schema: Json | undefined, value: Json): string | undefined => {
  if (schema === undefined || schema === true) return undefined

  if (schema === false) return "arguments are not allowed"

  if (!isJsonObject(schema)) return undefined

  const compiled = compileSchema(schema)

  if (!compiled.ok) return compiled.error

  try {
    const valid = compiled.validate(value)

    return valid ? undefined : formatAjvError(compiled.validate.errors?.[0])
  } catch (err) {
    if (err instanceof DepthLimitError) return err.message

    return "arguments exceed maximum nesting depth or could not be validated"
  }
}
