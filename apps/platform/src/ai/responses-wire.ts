import type * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import type { AiMessage, AiUsage, MappedProviderError, ResolvedAttachment } from "./schemas.ts"
import type { StrictJsonSchema } from "./strict-schema.ts"

const ErrorCodeValueSchema = Schema.Union([Schema.String, Schema.Number])

export const ProviderErrorBodySchema = Schema.decodeUnknownOption(
  Schema.Struct({
    detail: Schema.optionalKey(Schema.String),
    code: Schema.optionalKey(ErrorCodeValueSchema),
    message: Schema.optionalKey(Schema.String),
    error: Schema.optionalKey(
      Schema.Union([
        Schema.String,
        Schema.Struct({
          code: Schema.optionalKey(ErrorCodeValueSchema),
          message: Schema.optionalKey(Schema.String),
        }),
      ]),
    ),
  }),
)

type ProviderErrorBody = NonNullable<
  Option.Option.Value<ReturnType<typeof ProviderErrorBodySchema>>
>

export type MutableProviderErrorBody = {
  error?: ProviderErrorBody["error"]
  detail?: string
  code?: string | number
  message?: string
}

export const mapProviderError = (
  status: number,
  body: MutableProviderErrorBody,
): MappedProviderError => {
  const errField = body.error

  const rawCode =
    (Predicate.isObject(errField)
      ? errField.code
      : Predicate.isString(errField)
        ? errField
        : undefined) ?? body.code

  const errCode = rawCode === undefined ? "" : String(rawCode)

  const detail =
    (Predicate.isObject(errField) ? errField.message : undefined) ??
    body.message ??
    body.detail ??
    `AI provider answered HTTP ${status}`

  if (
    status === 402 ||
    errCode === "402" ||
    errCode === "subscription_sharing_usage_limit_exceeded" ||
    errCode === "subscription_sharing_workplace_individual_usage_limit_exceeded" ||
    errCode === "insufficient_quota"
  ) {
    return { code: "quota_exceeded", message: detail, retryable: false }
  }

  if (
    errCode === "subscription_sharing_user_not_eligible" ||
    errCode === "subscription_sharing_unsupported_capability" ||
    errCode === "subscription_sharing_route_not_supported" ||
    errCode === "unsupported_value"
  ) {
    return { code: "unsupported_feature", message: detail, retryable: false }
  }

  if (
    errCode === "subscription_sharing_invalid_user" ||
    errCode === "chatpass_v2_scope_not_authorized" ||
    errCode === "chatpass_v2_invalid_authorization_context" ||
    status === 401
  ) {
    return { code: "needs_token", message: detail, retryable: false }
  }

  if (errCode === "context_length_exceeded") {
    return { code: "context_too_long", message: detail, retryable: false }
  }

  if (status === 429) return { code: "rate_limited", message: detail, retryable: true }

  return { code: "provider_error", message: detail, retryable: status >= 500 }
}

type ResponsesInputPart =
  | { readonly type: "input_text"; readonly text: string }
  | { readonly type: "input_image"; readonly image_url: string }
  | { readonly type: "input_file"; readonly filename: string; readonly file_data: string }

type ResponsesInputItem =
  | { readonly role: "user"; readonly content: string | ReadonlyArray<ResponsesInputPart> }
  | { readonly role: "assistant"; readonly content: string }
  | {
      readonly type: "function_call"
      readonly call_id: string
      readonly name: string
      readonly arguments: string
    }
  | { readonly type: "function_call_output"; readonly call_id: string; readonly output: string }

export const buildResponsesInput = (
  messages: ReadonlyArray<AiMessage>,
  attachmentsByMessage: ReadonlyMap<number, ReadonlyArray<ResolvedAttachment>>,
): Array<ResponsesInputItem> => {
  const items: Array<ResponsesInputItem> = []

  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i]

    if (msg === undefined) continue

    if (msg.role === "user") {
      const files = attachmentsByMessage.get(i) ?? []

      if (files.length === 0) {
        items.push({ role: "user", content: msg.content })
      } else {
        const parts: Array<ResponsesInputPart> = [{ type: "input_text", text: msg.content }]

        for (const f of files) {
          if (f.mime.startsWith("image/")) {
            parts.push({ type: "input_image", image_url: `data:${f.mime};base64,${f.dataBase64}` })
          } else {
            parts.push({
              type: "input_file",
              filename: f.name,
              file_data: `data:${f.mime};base64,${f.dataBase64}`,
            })
          }
        }

        items.push({ role: "user", content: parts })
      }

      continue
    }

    if (msg.role === "assistant") {
      if (msg.content !== "") items.push({ role: "assistant", content: msg.content })

      for (const call of msg.calls ?? []) {
        items.push({
          type: "function_call",
          call_id: call.id,
          name: call.name,
          arguments: JSON.stringify(call.input),
        })
      }

      continue
    }

    items.push({
      type: "function_call_output",
      call_id: msg.callId,
      output: Predicate.isString(msg.result) ? msg.result : JSON.stringify(msg.result),
    })
  }

  return items
}

const ProviderUsageSchema = Schema.Struct({
  input_tokens: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  output_tokens: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  total_tokens: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  output_tokens_details: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({ reasoning_tokens: Schema.optionalKey(Schema.NullOr(Schema.Number)) }),
    ),
  ),
})

type ProviderUsage = typeof ProviderUsageSchema.Type

export const parseUsage = (
  raw: ProviderUsage | null | undefined,
  isSubscription: boolean,
): AiUsage => {
  const inputTokens = raw?.input_tokens ?? 0
  const outputTokens = raw?.output_tokens ?? 0
  const reasoningTokens = raw?.output_tokens_details?.reasoning_tokens ?? 0
  const totalTokens = raw?.total_tokens ?? inputTokens + outputTokens

  return {
    inputTokens,
    outputTokens,
    reasoningTokens,
    totalTokens,
    costUsd: isSubscription ? 0 : null,
  }
}

const ProviderAnnotationSchema = Schema.Struct({
  type: Schema.optionalKey(Schema.NullOr(Schema.String)),
  url: Schema.optionalKey(Schema.NullOr(Schema.String)),
  title: Schema.optionalKey(Schema.NullOr(Schema.String)),
})

const ProviderContentPartSchema = Schema.Struct({
  type: Schema.optionalKey(Schema.NullOr(Schema.String)),
  refusal: Schema.optionalKey(Schema.NullOr(Schema.String)),
  annotations: Schema.optionalKey(Schema.NullOr(Schema.Array(ProviderAnnotationSchema))),
})

const ProviderItemSchema = Schema.Struct({
  type: Schema.optionalKey(Schema.NullOr(Schema.String)),
  name: Schema.optionalKey(Schema.NullOr(Schema.String)),
  call_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  arguments: Schema.optionalKey(Schema.NullOr(Schema.String)),
  content: Schema.optionalKey(Schema.NullOr(Schema.Array(ProviderContentPartSchema))),
})

const ProviderErrorFieldSchema = Schema.NullOr(
  Schema.Union([
    Schema.String,
    Schema.Struct({
      code: Schema.optionalKey(Schema.NullOr(ErrorCodeValueSchema)),
      message: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ]),
)

export const ProviderSseEventSchema = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.String,
      delta: Schema.optionalKey(Schema.Json),
      annotation: Schema.optionalKey(Schema.NullOr(ProviderAnnotationSchema)),
      item: Schema.optionalKey(Schema.NullOr(ProviderItemSchema)),
      error: Schema.optionalKey(ProviderErrorFieldSchema),
      detail: Schema.optionalKey(Schema.NullOr(Schema.String)),
      code: Schema.optionalKey(Schema.NullOr(ErrorCodeValueSchema)),
      message: Schema.optionalKey(Schema.NullOr(Schema.String)),
      response: Schema.optionalKey(
        Schema.NullOr(
          Schema.Struct({
            usage: Schema.optionalKey(Schema.NullOr(ProviderUsageSchema)),
            error: Schema.optionalKey(ProviderErrorFieldSchema),
          }),
        ),
      ),
    }),
  ),
)

export type ResponsesApiTool =
  | {
      readonly type: "function"
      readonly name: string
      readonly description: string
      readonly parameters: StrictJsonSchema
      readonly strict: true
    }
  | { readonly type: "web_search" }

export type ResponsesApiPayload = {
  model: string
  input: ReadonlyArray<ResponsesInputItem>
  store: false
  stream: true
  instructions?: string
  max_output_tokens?: number
  tools?: ReadonlyArray<ResponsesApiTool>
  tool_choice?: "required" | { readonly type: "function"; readonly name: string }
  text?: {
    readonly format: {
      readonly type: "json_schema"
      readonly name: string
      readonly strict: true
      readonly schema: StrictJsonSchema
    }
  }
  reasoning?: { readonly effort: "low" }
}
