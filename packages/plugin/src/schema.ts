// Config validation helpers supporting both Effect v4 Schema and Standard Schema v1 (Zod, Valibot, ArkType).
import type { Json } from "@openbelt/model"
import * as Cause from "effect/Cause"
import * as Exit from "effect/Exit"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"

export type StandardSchemaIssue = {
  readonly message: string
  readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> | undefined
}

export type StandardSchemaResult<Output> =
  | { readonly value: Output; readonly issues?: undefined }
  | { readonly issues: ReadonlyArray<StandardSchemaIssue> }

export type PluginConfigInput = Json | undefined

/** Standard Schema v1 structural interface so external plugins can validate config with Zod/Valibot/etc. */
export type StandardSchemaV1<Output = unknown> = {
  readonly "~standard": {
    readonly version: 1
    readonly vendor: string
    readonly validate: (
      value: PluginConfigInput,
    ) => StandardSchemaResult<Output> | Promise<StandardSchemaResult<Output>>
  }
}

export type PluginConfigSchema<T = unknown> = Schema.ConstraintDecoder<T> | StandardSchemaV1<T>

export type ConfigValidationResult<T = unknown> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string }

const isEffectSchema = <T>(schema: PluginConfigSchema<T>): schema is Schema.ConstraintDecoder<T> =>
  Schema.isSchema(schema)

const isAsyncStandardResult = <T>(
  outcome: StandardSchemaResult<T> | Promise<StandardSchemaResult<T>>,
): outcome is Promise<StandardSchemaResult<T>> =>
  Predicate.isObject(outcome) && "then" in outcome && Predicate.isFunction(outcome.then)

const formatIssuePath = (path: StandardSchemaIssue["path"]): string => {
  if (path === undefined || path.length === 0) return ""

  const parts = path.map((seg) =>
    Predicate.isObject(seg) && "key" in seg ? String(seg.key) : String(seg),
  )

  return `${parts.join(".")}: `
}

/** Validates raw plugin config synchronously using either an Effect v4 Schema or a Standard Schema v1 validator. */
export const validatePluginConfig = <T>(
  schema: PluginConfigSchema<T>,
  raw: PluginConfigInput,
): ConfigValidationResult<T> => {
  if (isEffectSchema(schema)) {
    const exit = Schema.decodeUnknownExit(schema)(raw)

    if (Exit.isSuccess(exit)) return { ok: true, value: exit.value }

    return { ok: false, error: Cause.pretty(exit.cause) }
  }

  let outcome: StandardSchemaResult<T> | Promise<StandardSchemaResult<T>>

  try {
    outcome = schema["~standard"].validate(raw)
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }

  if (isAsyncStandardResult(outcome)) {
    return { ok: false, error: "plugin configSchema must validate synchronously" }
  }

  if ("issues" in outcome && outcome.issues !== undefined) {
    const detail = outcome.issues
      .map((issue) => `${formatIssuePath(issue.path)}${issue.message}`)
      .join("; ")

    return { ok: false, error: detail.length > 0 ? detail : "config validation failed" }
  }

  return { ok: true, value: outcome.value }
}
