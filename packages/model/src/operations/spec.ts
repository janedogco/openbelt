import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import type { Json } from "../docs.ts"
import { Refused } from "../errors.ts"

export type OperationMethod = "GET" | "POST"

export type OperationInputMode = "json" | "raw-text"

export type OperationRequest = {
  readonly route: string
  readonly method: OperationMethod
  readonly text: string
}

type OperationFields = {
  readonly [x: PropertyKey]: Schema.Constraint & { readonly DecodingServices: never }
}

export type OperationSpec<
  Name extends string = string,
  F extends OperationFields = OperationFields,
> = {
  readonly name: Name
  readonly description: string
  readonly usage: string
  readonly route: string
  readonly method: OperationMethod
  readonly parameters: F
  readonly schema: Schema.Top
  readonly inputMode: OperationInputMode
  readonly admin: boolean
  readonly workspace: boolean
  readonly readonly: boolean
  /** Only under email sign-in, where people make workspaces (base.ts); hidden otherwise. */
  readonly emailSignIn: boolean
  /** Optional direct HTTP endpoint template for CLI stdin/--from-env secret upload. */
  readonly secretEndpoint?: string
  readonly request: (params: Schema.Struct<F>["Type"]) => OperationRequest
  readonly decodeAndRequest: (payload: Json | undefined) => Effect.Effect<OperationRequest, Refused>
}

export type AnyOperationSpec = {
  readonly name: string
  readonly description: string
  readonly usage: string
  readonly route: string
  readonly method: OperationMethod
  readonly schema: Schema.Top
  readonly inputMode: OperationInputMode
  readonly admin: boolean
  readonly workspace: boolean
  readonly readonly: boolean
  readonly emailSignIn: boolean
  readonly secretEndpoint?: string
  readonly decodeAndRequest: (payload: Json | undefined) => Effect.Effect<OperationRequest, Refused>
}

export const defineOperation = <const Name extends string, F extends OperationFields>(config: {
  readonly name: Name
  readonly description: string
  readonly usage: string
  readonly route: string
  readonly method: OperationMethod
  readonly parameters: F
  readonly inputMode?: OperationInputMode
  readonly rawField?: keyof F & string
  readonly body?: (params: Schema.Struct<F>["Type"]) => Readonly<Record<string, Json | undefined>>
  readonly admin?: boolean
  readonly workspace?: boolean
  readonly readonly?: boolean
  readonly emailSignIn?: boolean
  readonly secretEndpoint?: string
}): OperationSpec<Name, F> => {
  const schema = Schema.Struct(config.parameters)
  const decode = Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" })
  const inputMode: OperationInputMode = config.inputMode ?? "json"
  const placeholders = [...config.route.matchAll(/<([^>]+)>/g)].map((m) => m[1] ?? "")
  const placeholderSet = new Set(placeholders)

  const request = (params: Schema.Struct<F>["Type"]): OperationRequest => {
    let route = config.route
    const entries = Object.entries(params)

    for (const key of placeholders) {
      const hit = entries.find(([k]) => k === key)

      route = route.replace(`<${key}>`, encodeURIComponent(String(hit?.[1] ?? "")))
    }

    if (config.method === "GET")
      return { route, method: "GET", text: config.body ? JSON.stringify(config.body(params)) : "" }

    if (inputMode === "raw-text") {
      const field = config.rawField ?? "value"
      const hit = entries.find(([k]) => k === field)

      return { route, method: "POST", text: String(hit?.[1] ?? "") }
    }

    if (config.body !== undefined) {
      return { route, method: "POST", text: JSON.stringify(config.body(params)) }
    }

    if (placeholderSet.size === 0) {
      return { route, method: "POST", text: JSON.stringify(params) }
    }

    return {
      route,
      method: "POST",
      text: JSON.stringify(Object.fromEntries(entries.filter(([key]) => !placeholderSet.has(key)))),
    }
  }

  const decodeAndRequest = (payload: Json | undefined): Effect.Effect<OperationRequest, Refused> =>
    decode(payload ?? {}).pipe(
      Effect.mapError(
        (cause) =>
          new Refused({
            message: `${config.name}'s arguments don't fit: ${cause.message.replaceAll(/\s*\n\s*/g, " ")}`,
          }),
      ),
      Effect.map(request),
    )

  const base = {
    name: config.name,
    description: config.description,
    usage: config.usage,
    route: config.route,
    method: config.method,
    parameters: config.parameters,
    schema,
    inputMode,
    admin: config.admin ?? false,
    workspace: config.workspace ?? false,
    readonly: config.readonly ?? false,
    emailSignIn: config.emailSignIn ?? false,
    request,
    decodeAndRequest,
  }

  return config.secretEndpoint === undefined
    ? base
    : { ...base, secretEndpoint: config.secretEndpoint }
}
