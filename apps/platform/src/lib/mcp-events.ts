/**
 * MCP Events (2026-07-28 webhook profile): event catalog (`collection.changed`), Standard Webhooks
 * signing (`whsec_` + HMAC-SHA256 `v1,<base64>`), verification challenge handshake, SSRF-checked
 * IP-pinned outbound POST delivery (no redirects), and JSON-RPC codecs for `events/list`,
 * `events/subscribe`, and `events/unsubscribe`.
 */
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto"
import * as http from "node:http"
import * as https from "node:https"
import { isIP } from "node:net"
import * as Effect from "effect/Effect"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import type { Change, Json } from "@openbelt/model"
import { privateAddress } from "@openbelt/runtime/egress"
import { type Reach, type ResolvedPublic, resolvePublic } from "./upstream-egress.ts"

export const EVENTS_EXTENSION = "io.modelcontextprotocol/events"

export const COLLECTION_CHANGED = "collection.changed"

const WHSEC_PREFIX = "whsec_"

export const DEFAULT_TTL_MS = 60 * 60 * 1000

export const MAX_TTL_MS = 24 * 60 * 60 * 1000

export const MIN_TTL_MS = 1_000

export const MAX_SUBS_PER_PERSON = 50

export const MAX_SUBS_PER_APP = 100

export const MAX_CONSECUTIVE_FAILURES = 10

export const MAX_RETRIES = 5

export const BASE_RETRY_MS = 500

export const DELIVERY_TIMEOUT_MS = 5_000

const CHALLENGE_TIMEOUT_MS = 5_000

const MAX_RESPONSE_BYTES = 16_384

const LOCAL_NAMES = new Set(["localhost", "127.0.0.1", "[::1]", "::1"])

const PRIVATE_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home.arpa", ".ts.net"]

const Scalar = Schema.Union([Schema.String, Schema.Number, Schema.Boolean, Schema.Null])

const CollectionChangedArgsSchema = Schema.Struct({
  app: Schema.String.annotate({ description: "The app's name" }),
  collection: Schema.String.annotate({ description: "One of its collections" }),
  ops: Schema.optionalKey(
    Schema.Array(Schema.Literals(["add", "update", "delete"])).annotate({
      description: "Only these kinds of change (default: all)",
    }),
  ),
  where: Schema.optionalKey(
    Schema.Record(Schema.String, Scalar).annotate({
      description:
        'Only documents whose data has these top-level fields with these values, e.g. { "to": "reviewer" } (a delete has no data, so it never matches)',
    }),
  ),
  includeOwn: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Also the changes you make yourself (default false: you aren't woken by your own writes)",
    }),
  ),
})

export type CollectionChangedArgs = typeof CollectionChangedArgsSchema.Type

export const decodeCollectionChangedArgs = Schema.decodeUnknownOption(CollectionChangedArgsSchema)

export const ARGS_HINT =
  'arguments: { app, collection } (both required), ops: ["add" | "update" | "delete"], where: { field: string | number | boolean | null }, includeOwn: boolean'

export const PUSH_HEARTBEAT_MS = 30_000

export const MAX_PUSH_STREAMS_PER_PERSON = 20

export const MAX_PUSH_STREAMS_PER_WORKSPACE = 100

const PUSH_SUBSCRIPTION_ID_META = "io.modelcontextprotocol/subscriptionId"

const sseEncoder = new TextEncoder()

export type EventStreamMeta = {
  readonly [PUSH_SUBSCRIPTION_ID_META]: string | number
}

export type EventStreamNotificationParams =
  | {
      readonly kind: "active"
      readonly cursor: string | null
      readonly truncated: boolean
      readonly heartbeatMs: number
    }
  | {
      readonly kind: "event"
      readonly eventId: string
      readonly name: string
      readonly timestamp: string
      readonly cursor: string
      readonly data: { readonly op: Change["op"]; readonly doc: Change["doc"] }
    }
  | {
      readonly kind: "heartbeat"
      readonly cursor: string | null
    }
  | {
      readonly kind: "terminated"
      readonly error: { readonly code: number; readonly message: string }
    }

export type EventStreamWireMessage =
  | {
      readonly jsonrpc: "2.0"
      readonly method: "notifications/events/active"
      readonly params: {
        readonly cursor: string | null
        readonly truncated: boolean
        readonly heartbeatMs: number
        readonly _meta: EventStreamMeta
      }
    }
  | {
      readonly jsonrpc: "2.0"
      readonly method: "notifications/events/event"
      readonly params: {
        readonly eventId: string
        readonly name: string
        readonly timestamp: string
        readonly cursor: string
        readonly data: { readonly op: Change["op"]; readonly doc: Change["doc"] }
        readonly _meta: EventStreamMeta
      }
    }
  | {
      readonly jsonrpc: "2.0"
      readonly method: "notifications/events/heartbeat"
      readonly params: {
        readonly cursor: string | null
        readonly _meta: EventStreamMeta
      }
    }
  | {
      readonly jsonrpc: "2.0"
      readonly method: "notifications/events/terminated"
      readonly params: {
        readonly error: { readonly code: number; readonly message: string }
        readonly _meta: EventStreamMeta
      }
    }
  | {
      readonly jsonrpc: "2.0"
      readonly id: string | number
      readonly result: { readonly resultType: "complete" }
    }

export const sseFrame = (message: EventStreamWireMessage): Uint8Array =>
  sseEncoder.encode(`data: ${JSON.stringify(message)}\n\n`)

export const eventStreamNotification = (
  subscriptionId: string | number,
  payload: EventStreamNotificationParams,
): EventStreamWireMessage => {
  const meta: EventStreamMeta = { [PUSH_SUBSCRIPTION_ID_META]: subscriptionId }

  if (payload.kind === "active")
    return {
      jsonrpc: "2.0",
      method: "notifications/events/active",
      params: {
        cursor: payload.cursor,
        truncated: payload.truncated,
        heartbeatMs: payload.heartbeatMs,
        _meta: meta,
      },
    }

  if (payload.kind === "event")
    return {
      jsonrpc: "2.0",
      method: "notifications/events/event",
      params: {
        eventId: payload.eventId,
        name: payload.name,
        timestamp: payload.timestamp,
        cursor: payload.cursor,
        data: payload.data,
        _meta: meta,
      },
    }

  if (payload.kind === "heartbeat")
    return {
      jsonrpc: "2.0",
      method: "notifications/events/heartbeat",
      params: { cursor: payload.cursor, _meta: meta },
    }

  return {
    jsonrpc: "2.0",
    method: "notifications/events/terminated",
    params: { error: payload.error, _meta: meta },
  }
}

/** What events/list answers: the event catalog with webhook and push delivery and JSON Schemas. */
export const EVENT_TYPES = [
  {
    name: COLLECTION_CHANGED,
    description:
      "A document was added, changed or deleted in one of an app's collections, as you can read it (the collection's rules apply).",
    delivery: ["webhook", "push"],
    inputSchema: Schema.toJsonSchemaDocument(CollectionChangedArgsSchema).schema,
    payloadSchema: {
      type: "object",
      properties: {
        op: { enum: ["add", "update", "delete"] },
        doc: {
          type: "object",
          description: "The document as it is now (data null after a delete)",
        },
      },
    },
  },
] as const

/** Lightweight active subscription summary pushed from WorkspaceDO to AppDO for fast-path matching. */
export type ActiveEventSub = {
  readonly id: string
  readonly personId: string
  readonly personEmail: string
  /** The person's workspace groups when the subscriptions were last sent to the app (again on each group change). */
  readonly groups: ReadonlyArray<string>
  readonly standing: "manage" | "view"
  readonly collection: string
  readonly eventName: string
  readonly args: CollectionChangedArgs
  readonly url: string
  readonly sealedSecret: string
  readonly expiresAt: number
  readonly consecutiveFailures: number
}

/** Outcome of a fast-path delivery reported post-turn from AppDO to WorkspaceDO. */
export type EventDeliveryReport = {
  readonly subId: string
  readonly webhookId: string
  readonly payload: string
  readonly outcome: "ok" | "gone" | "retry" | "permanent"
  readonly detail: string
}

const fieldsOf = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Json))

const whereHolds = (data: Json, where: CollectionChangedArgs["where"]) => {
  if (where === undefined) return true

  const fields = Option.getOrUndefined(fieldsOf(data))

  return (
    fields !== undefined && Object.entries(where).every(([field, value]) => fields[field] === value)
  )
}

/** Whether a change matches a subscription's ops, where, and includeOwn filters. */
export const wants = (change: Change, args: CollectionChangedArgs, me: string): boolean =>
  (args.ops === undefined || args.ops.includes(change.op)) &&
  (args.includeOwn === true || change.doc.updatedBy !== me) &&
  whereHolds(change.doc.data, args.where)

const canonicalArgs = (args: CollectionChangedArgs): string => {
  const parts: Array<string> = [
    `"app":${JSON.stringify(args.app)}`,
    `"collection":${JSON.stringify(args.collection)}`,
  ]

  if (args.includeOwn !== undefined) parts.push(`"includeOwn":${JSON.stringify(args.includeOwn)}`)

  if (args.ops !== undefined) parts.push(`"ops":${JSON.stringify(args.ops)}`)

  if (args.where !== undefined) {
    const entries = Object.entries(args.where)
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`)

    parts.push(`"where":{${entries.join(",")}}`)
  }

  return `{${parts.join(",")}}`
}

/** Deterministic subscription id for idempotent subscribe/renewal upserts. */
export const deterministicSubId = (
  personId: string,
  url: string,
  eventName: string,
  args: CollectionChangedArgs,
): string => {
  const digest = createHash("sha256")
    .update(`${personId}\n${url}\n${eventName}\n${canonicalArgs(args)}`)
    .digest("hex")
    .slice(0, 24)

  return `sub_${digest}`
}

/** Decode a Standard Webhooks `whsec_<base64>` secret (24-64 raw bytes). */
export const decodeWhsec = (secret: string): Uint8Array | undefined => {
  if (!secret.startsWith(WHSEC_PREFIX)) return undefined

  const b64 = secret.slice(WHSEC_PREFIX.length)

  if (b64.length === 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return undefined

  const raw = Buffer.from(b64, "base64")

  if (raw.length < 24 || raw.length > 64) return undefined

  return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
}

/** Sign a Standard Webhooks payload (`v1,<base64(HMAC-SHA256(key, id.timestamp.body))>`). */
const signStandardWebhook = (
  secret: string,
  webhookId: string,
  timestampSec: number,
  rawBody: string,
): string | undefined => {
  const key = decodeWhsec(secret)

  if (key === undefined) return undefined

  const sig = createHmac("sha256", key)
    .update(`${webhookId}.${timestampSec}.${rawBody}`, "utf8")
    .digest("base64")

  return `v1,${sig}`
}

export const buildWebhookHeaders = (params: {
  readonly secret: string
  readonly subscriptionId: string
  readonly webhookId: string
  readonly timestampSec: number
  readonly rawBody: string
}): Record<string, string> | undefined => {
  const signature = signStandardWebhook(
    params.secret,
    params.webhookId,
    params.timestampSec,
    params.rawBody,
  )

  if (signature === undefined) return undefined

  return {
    "content-type": "application/json",
    "webhook-id": params.webhookId,
    "webhook-timestamp": String(params.timestampSec),
    "webhook-signature": signature,
    "x-mcp-subscription-id": params.subscriptionId,
  }
}

/** Validate a webhook URL against SSRF policy before any outbound network I/O. */
export const validateWebhookUrl = (url: string, reach: Reach): string | undefined => {
  if (!URL.canParse(url)) return `invalid URL: "${url.slice(0, 80)}"`

  const parsed = new URL(url)
  const host = parsed.hostname.toLowerCase()
  const bare = host.replace(/^\[|\]$/g, "").replace(/\.$/, "")
  const port = parsed.port === "" ? (parsed.protocol === "https:" ? "443" : "80") : parsed.port

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:")
    return `unsupported scheme ${parsed.protocol}: must be https:`

  if (parsed.username !== "" || parsed.password !== "")
    return "webhook URL must not contain credentials (userinfo)"

  const isLocal = LOCAL_NAMES.has(host) || LOCAL_NAMES.has(bare)

  if (isLocal && reach.allowLocal && reach.ports.includes(port))
    return `${parsed.host} is OpenBelt's own listener port (${port})`

  if (isLocal && reach.allowLocal) return undefined

  if (
    bare === reach.host ||
    bare.endsWith(`.${reach.host}`) ||
    (reach.baseHost !== "" && bare === reach.baseHost)
  )
    return `${host} is OpenBelt's own host`

  const literal = isIP(bare) !== 0 || /^[\d.]+$/.test(bare) || bare.includes(":")

  if (
    isLocal ||
    (literal && privateAddress(bare)) ||
    (!literal && !bare.includes(".")) ||
    PRIVATE_SUFFIXES.some((suffix) => bare.endsWith(suffix))
  )
    return `${host} is a loopback, link-local, or private network address`

  if (parsed.protocol !== "https:")
    return "webhook URL must use https:// (plain http:// is only allowed for localhost when OPENBELT_ALLOW_LOCAL_CONNECTIONS=1)"

  return undefined
}

export type WebhookPostOutcome =
  | { readonly kind: "ok"; readonly status: number; readonly body: string }
  | { readonly kind: "redirect"; readonly status: number }
  | { readonly kind: "gone"; readonly status: number }
  | { readonly kind: "retry"; readonly status: number; readonly detail: string }
  | { readonly kind: "permanent"; readonly status: number; readonly detail: string }
  | { readonly kind: "ssrf"; readonly detail: string }

const rawPinnedPost = (params: {
  readonly url: string
  readonly pinned: ResolvedPublic | undefined
  readonly headers: Readonly<Record<string, string>>
  readonly body: string
  readonly readBody: boolean
  readonly signal: AbortSignal
}): Promise<{ readonly status: number; readonly body: string }> =>
  new Promise((resolve, reject) => {
    const parsed = new URL(params.url)
    const isHttps = parsed.protocol === "https:"
    const bareHost = parsed.hostname.replace(/^\[|\]$/g, "")
    const servername = isIP(bareHost) === 0 ? bareHost : undefined
    const payloadBytes = Buffer.from(params.body, "utf8")

    const lookup: http.RequestOptions["lookup"] =
      params.pinned === undefined
        ? undefined
        : (_host, opts, cb) => {
            const addr = params.pinned

            if (addr === undefined) return

            if (Predicate.isFunction(opts)) {
              opts(null, addr.address, addr.family)

              return
            }

            if (opts.all) {
              cb(null, [{ address: addr.address, family: addr.family }])

              return
            }

            cb(null, addr.address, addr.family)
          }

    const reqHeaders = {
      ...params.headers,
      "content-length": String(payloadBytes.byteLength),
      "user-agent": "OpenBelt-Events/1 (+https://openbelt.com)",
    }

    const onResponse = (res: http.IncomingMessage) => {
      const status = res.statusCode ?? 502

      if (!params.readBody || (status >= 300 && status < 400)) {
        res.resume()
        res.once("end", () => resolve({ status, body: "" }))
        res.once("error", () => resolve({ status, body: "" }))

        return
      }

      const chunks: Array<Buffer> = []
      let total = 0

      res.on("data", (chunk: Buffer | Uint8Array) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)

        if (total < MAX_RESPONSE_BYTES) {
          const remaining = MAX_RESPONSE_BYTES - total

          chunks.push(buf.byteLength > remaining ? buf.subarray(0, remaining) : buf)
        }

        total += buf.byteLength
      })

      res.once("end", () => {
        resolve({ status, body: Buffer.concat(chunks).toString("utf8") })
      })

      res.once("error", reject)
    }

    const baseOpts: http.RequestOptions = {
      method: "POST",
      headers: reqHeaders,
      lookup,
      signal: params.signal,
    }

    const httpsOpts: https.RequestOptions =
      servername === undefined ? baseOpts : { ...baseOpts, servername }

    const req = isHttps
      ? https.request(parsed, httpsOpts, onResponse)
      : http.request(parsed, baseOpts, onResponse)

    req.on("error", reject)
    req.end(payloadBytes)
  })

/** Send an SSRF-validated, DNS-pinned, no-redirect Standard Webhooks POST. */
export const pinnedWebhookPost = Effect.fn("mcpEvents.pinnedWebhookPost")(function* (params: {
  readonly url: string
  readonly reach: Reach
  readonly headers: Readonly<Record<string, string>>
  readonly body: string
  readonly timeoutMs: number
  readonly readBody: boolean
}): Effect.fn.Return<WebhookPostOutcome> {
  const urlErr = validateWebhookUrl(params.url, params.reach)

  if (urlErr !== undefined) return { kind: "ssrf", detail: urlErr }

  const resolved = yield* Effect.result(resolvePublic(params.url))

  if (Result.isFailure(resolved)) return { kind: "ssrf", detail: resolved.failure.message }

  const posted = yield* Effect.tryPromise({
    try: () =>
      rawPinnedPost({
        url: params.url,
        pinned: resolved.success,
        headers: params.headers,
        body: params.body,
        readBody: params.readBody,
        signal: AbortSignal.timeout(params.timeoutMs),
      }),
    catch: (cause) =>
      cause instanceof Error && cause.name === "TimeoutError"
        ? { reason: "timeout" as const, detail: `no answer within ${params.timeoutMs / 1000}s` }
        : {
            reason: "network" as const,
            detail: cause instanceof Error ? cause.message : String(cause),
          },
  }).pipe(Effect.result)

  if (Result.isFailure(posted)) return { kind: "retry", status: 0, detail: posted.failure.detail }

  const { status, body } = posted.success

  if (status >= 200 && status < 300) return { kind: "ok", status, body }

  if (status >= 300 && status < 400) return { kind: "redirect", status }

  if (status === 404 || status === 410) return { kind: "gone", status }

  if (status === 429 || status >= 500) return { kind: "retry", status, detail: `HTTP ${status}` }

  return { kind: "permanent", status, detail: `HTTP ${status}` }
})

const ChallengeReply = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ challenge: Schema.String })),
)

export type ChallengeOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: number; readonly message: string }

/** Perform the signed verification challenge handshake with a webhook receiver. */
export const runVerificationChallenge = Effect.fn("mcpEvents.verifyChallenge")(function* (params: {
  readonly url: string
  readonly secret: string
  readonly subscriptionId: string
  readonly reach: Reach
}): Effect.fn.Return<ChallengeOutcome> {
  const challenge = randomBytes(24).toString("base64url")

  const rawBody = JSON.stringify({
    type: "verification",
    subscriptionId: params.subscriptionId,
    challenge,
  })

  const headers = buildWebhookHeaders({
    secret: params.secret,
    subscriptionId: params.subscriptionId,
    webhookId: `msg_verify_${randomUUID()}`,
    timestampSec: Math.floor(Date.now() / 1000),
    rawBody,
  })

  if (headers === undefined)
    return {
      ok: false,
      code: -32602,
      message: "InvalidParams: delivery.secret must be whsec_<base64 of 24-64 bytes>",
    }

  const outcome = yield* pinnedWebhookPost({
    url: params.url,
    reach: params.reach,
    headers,
    body: rawBody,
    timeoutMs: CHALLENGE_TIMEOUT_MS,
    readBody: true,
  })

  const checked = Match.value(outcome).pipe(
    Match.discriminatorsExhaustive("kind")({
      ok: (o): ChallengeOutcome => {
        const parsed = Option.getOrUndefined(ChallengeReply(o.body))

        return parsed !== undefined && parsed.challenge === challenge
          ? { ok: true }
          : {
              ok: false,
              code: -32004,
              message: "VerificationFailed: challenge response did not match",
            }
      },
      ssrf: (o): ChallengeOutcome => ({
        ok: false,
        code: -32602,
        message: `InvalidDestination: ${o.detail}`,
      }),
      redirect: (o): ChallengeOutcome => ({
        ok: false,
        code: -32004,
        message: `VerificationFailed: webhook destination returned redirect (${o.status}), which is disallowed`,
      }),
      gone: (o): ChallengeOutcome => ({
        ok: false,
        code: -32004,
        message: `VerificationFailed: webhook destination returned HTTP ${o.status}`,
      }),
      permanent: (o): ChallengeOutcome => ({
        ok: false,
        code: -32004,
        message: `VerificationFailed: webhook destination returned HTTP ${o.status}`,
      }),
      retry: (o): ChallengeOutcome => ({
        ok: false,
        code: -32004,
        message:
          o.status > 0
            ? `VerificationFailed: webhook destination returned HTTP ${o.status}`
            : `VerificationFailed: webhook destination unreachable or timed out (${o.detail})`,
      }),
    }),
  )

  return checked
})

// ---- JSON-RPC wire helpers ----

const EventRpcSchema = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.Union([Schema.String, Schema.Number]),
    method: Schema.Literals(["events/list", "events/subscribe", "events/unsubscribe"]),
    params: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  }),
)

const decodeEventRpc = Schema.decodeUnknownOption(EventRpcSchema)

export const eventRpcOf = (body: string) =>
  body.includes('"events/') ? Option.getOrUndefined(decodeEventRpc(body)) : undefined

export type EventRpc = NonNullable<ReturnType<typeof eventRpcOf>>

const EventWriteRpcSchema = Schema.fromJsonString(
  Schema.Struct({
    method: Schema.Literals(["events/subscribe", "events/unsubscribe"]),
  }),
)

const decodeEventWriteRpc = Schema.decodeUnknownOption(EventWriteRpcSchema)

export const isEventWriteRpc = (body: string): boolean =>
  (body.includes('"events/subscribe"') || body.includes('"events/unsubscribe"')) &&
  Option.isSome(decodeEventWriteRpc(body))

const ServerDiscoverSchema = Schema.fromJsonString(
  Schema.Struct({ method: Schema.Literal("server/discover") }),
)

const decodeServerDiscover = Schema.decodeUnknownOption(ServerDiscoverSchema)

export const isServerDiscover = (body: string): boolean =>
  body.includes('"server/discover"') && Option.isSome(decodeServerDiscover(body))

const JsonRecord = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Json))

/** Add top-level `capabilities.events = {}` on 2026-07-28 discovery/initialize replies. */
export const withEventsCapability = (reply: Json): Json => {
  const root = Option.getOrUndefined(JsonRecord(reply))

  if (root === undefined) return reply

  const result = Option.getOrUndefined(JsonRecord(root["result"]))

  if (result === undefined) return reply

  const caps = Option.getOrUndefined(JsonRecord(result["capabilities"]))

  if (caps === undefined) return reply

  return {
    ...root,
    result: {
      ...result,
      capabilities: {
        ...caps,
        events: {},
      },
    },
  }
}

export type EventResult =
  | { readonly events: typeof EVENT_TYPES }
  | { readonly id: string; readonly refreshBefore: string; readonly expiresAt: string }
  | { readonly unsubscribed: boolean }

export const eventResult = (id: string | number, result: EventResult) =>
  HttpServerResponse.jsonUnsafe({
    jsonrpc: "2.0",
    id,
    result: { resultType: "complete", ...result },
  })

export const eventError = (id: string | number, code: number, message: string) =>
  HttpServerResponse.jsonUnsafe({ jsonrpc: "2.0", id, error: { code, message } })

const SubscribeParamsSchema = Schema.Struct({
  name: Schema.String,
  arguments: Schema.optionalKey(Schema.Json),
  delivery: Schema.Struct({
    mode: Schema.Literal("webhook"),
    url: Schema.String,
    secret: Schema.String,
  }),
  ttlMs: Schema.optionalKey(Schema.Number),
})

export const decodeSubscribeParams = Schema.decodeUnknownOption(SubscribeParamsSchema)

const UnsubscribeParamsSchema = Schema.Struct({
  id: Schema.String,
})

export const decodeUnsubscribeParams = Schema.decodeUnknownOption(UnsubscribeParamsSchema)

const EventStreamRpcSchema = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.Union([Schema.String, Schema.Number]),
    method: Schema.Literal("events/stream"),
    params: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  }),
)

const decodeEventStreamRpc = Schema.decodeUnknownOption(EventStreamRpcSchema)

export const eventStreamRpcOf = (body: string) =>
  body.includes('"events/stream"') ? Option.getOrUndefined(decodeEventStreamRpc(body)) : undefined

export type EventStreamRpc = NonNullable<ReturnType<typeof eventStreamRpcOf>>

const StreamParamsSchema = Schema.Struct({
  name: Schema.String,
  arguments: Schema.optionalKey(Schema.Json),
  cursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
  maxAgeMs: Schema.optionalKey(Schema.Number),
})

export const decodeStreamParams = Schema.decodeUnknownOption(StreamParamsSchema)
