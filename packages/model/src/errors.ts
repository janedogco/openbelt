import * as Schema from "effect/Schema"

export const ConnectLink = Schema.Struct({
  url: Schema.String,
  why: Schema.Literals(["not_connected", "reconnect", "scope", "admin_setup"]),
  tool: Schema.optionalKey(Schema.String),
})

export type ConnectLink = typeof ConnectLink.Type

export const ReconnectKind = Schema.Literals([
  "revoked",
  "expired",
  "cut_short",
  "rapt",
  "unsaved",
  "registration",
  "rejected_after_refresh",
])

export type ReconnectKind = typeof ReconnectKind.Type

export class Refused extends Schema.TaggedError<Refused>()("Refused", {
  code: Schema.optionalKey(Schema.Literals(["storage_full", "needs_token", "needs_consent"])),
  /** What an agent reads: why, and what to call or run next. */
  message: Schema.String,
  /** What a person reads on a settings page instead, when the message's next step is an API call or a command: why, in a line. */
  said: Schema.optionalKey(Schema.String),
  connect: Schema.optionalKey(ConnectLink),
}) {}

export class Missing extends Schema.TaggedError<Missing>()("Missing", { message: Schema.String }) {}

export class Denied extends Schema.TaggedError<Denied>()("Denied", {
  message: Schema.String,
  hint: Schema.String,
  rule: Schema.String,
  /** On the public host: what the page tells the visitor instead. */
  visitor: Schema.optional(Schema.String),
}) {}

export type ErrorCode =
  | "invalid"
  | "denied"
  | "not_writable"
  | "cross_origin"
  | "live_from_preview"
  | "check_readonly"
  | "missing"
  | "method"
  | "conflict"
  | "unauthorized"
  | "not_member"
  | "not_admin"
  | "internal"
  | "not_bound"
  | "signed_out"
  | "test_person"
  | "not_allowed"
  | "needs_token"
  | "needs_consent"
  | "upstream_failed"
  | "function_failed"
  | "bad_input"
  | "not_callable"
  | "file_too_large"
  | "workspace_storage_full"
  | "disk_low"
  | "busy"
  | "storage"
  | "unavailable"
  | "uploads_off"
  | "storage_full"
  | "rate_limited"
  | "private"
  | "aborted"
  | "refused"
  | "invalid_output"
  | "unsupported_feature"
  | "quota_exceeded"
  | "context_too_long"
  | "stream_interrupted"
  | "provider_error"
  | "blocked_content_type"
  | "response_too_large"
  | "too_many_headers"
  | "unsafe_redirect"

export class Conflict extends Schema.TaggedError<Conflict>()("Conflict", {
  message: Schema.String,
  seq: Schema.Number,
}) {}

export const newTrace = () => crypto.randomUUID().replaceAll("-", "").slice(0, 12)
