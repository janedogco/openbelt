import * as Runtime from "@openbelt/runtime"
import type * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { OUTBOUND_LIMITS } from "./capabilities.ts"
import { type InputReads, InputReadsCodec } from "@openbelt/model/contracts"
import { positive } from "@openbelt/runtime/settings"
import type { Conflict, Denied, ErrorCode, Json, Missing, Refused, Viewer } from "@openbelt/model"
import type { InternalAppCapabilityOp } from "../../plugins/contracts/index.ts"
import { findInternalAppCapabilityByOp } from "./app-messaging.ts"

export const functionPath = (name: string) => `functions/${name}.js`

export const FUNCTION_LIMITS = {
  ms: positive("OPENBELT_FUNCTION_SECONDS", 30) * 1000,
  calls: 200,
  requests: OUTBOUND_LIMITS.requests,
  inputBytes: 100_000,
  resultBytes: 256_000,
  logLines: 50,
  logChars: 1_000,
  tree: { runs: 100, calls: 2_000, requests: 200 },
} as const

export const PAST_LIMIT = `it ran past ${FUNCTION_LIMITS.ms / 1000}s, the most a run may: OpenBelt stopped it, and refuses its db calls from then on`

export const HOLD_UNREADABLE = { holdMs: 60 * 60 * 1000, giveUpMs: 30 * 24 * 60 * 60 * 1000 }

export type Caller = Viewer & {
  readonly groups: ReadonlyArray<string>
  readonly testFor?: string
  /** The agent that called for them (model.ts Writer): their function's caller.agent, and its writes carry it. */
  readonly agent?: string | undefined
}

export type RunContext = {
  readonly caller: Caller | null
  readonly via: string
  readonly env: string | null
  readonly app: string
  readonly run: {
    readonly id: string
    readonly attempt: number
    readonly key: string | null
  }
  readonly kind: "function" | "query"
  readonly schedule: {
    readonly scheduledFor: string
    readonly lastOkAt: string | null
    readonly manual: boolean
  } | null
}

export type HttpRunContext = RunContext & {
  readonly path: string
  readonly audience: "workspace" | "public"
}

export type HttpRequestInit = {
  readonly url: string
  readonly method: string
  readonly headers: ReadonlyArray<readonly [string, string]>
  readonly bodyBase64: string | null
}

type HttpResponseRaw = {
  readonly status: number
  readonly headers: ReadonlyArray<readonly [string, string]>
  readonly encoding: "utf8" | "base64" | "empty" | "too_large"
  readonly body: string
}

export type Grants = {
  readonly secrets: Readonly<Record<string, { readonly problem?: string }>>
  readonly uses: ReadonlyArray<string>
  readonly app: string
  readonly nonce: string
}

const Op = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("list"),
    collection: Schema.String,
    limit: Schema.optionalKey(Schema.Number),
    cursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
    where: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
    orderBy: Schema.optionalKey(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
    search: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({ op: Schema.Literal("get"), collection: Schema.String, id: Schema.String }),
  Schema.Struct({ op: Schema.Literal("add"), collection: Schema.String, data: Schema.Json }),
  Schema.Struct({
    op: Schema.Literals(["set", "update"]),
    collection: Schema.String,
    id: Schema.String,
    data: Schema.Json,
    ifSeq: Schema.optionalKey(Schema.Number),
  }),
  Schema.Struct({
    op: Schema.Literal("delete"),
    collection: Schema.String,
    id: Schema.String,
    ifSeq: Schema.optionalKey(Schema.Number),
  }),
  Schema.Struct({ op: Schema.Literal("collections") }),
  Schema.Struct({
    op: Schema.Literal("later"),
    fn: Schema.String,
    input: Schema.optionalKey(Schema.Json),
    at: Schema.optionalKey(Schema.Union([Schema.String, Schema.Number])),
    in: Schema.optionalKey(Schema.Union([Schema.String, Schema.Number])),
    key: Schema.optionalKey(Schema.String),
    retries: Schema.optionalKey(Schema.Number),
    backoff: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    op: Schema.Literal("laterCancel"),
    key: Schema.String,
  }),
  Schema.Struct({
    op: Schema.Literal("laterList"),
    prefix: Schema.optionalKey(Schema.String),
    fn: Schema.optionalKey(Schema.String),
    limit: Schema.optionalKey(Schema.Number),
  }),
  Schema.Struct({
    op: Schema.Literal("cacheCheck"),
    key: Schema.String,
    freshFor: Schema.Union([Schema.String, Schema.Number]),
    staleFor: Schema.optionalKey(Schema.Union([Schema.String, Schema.Number])),
    scope: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    op: Schema.Literal("cachePut"),
    claimId: Schema.String,
    value: Schema.Json,
    freshFor: Schema.Union([Schema.String, Schema.Number]),
    staleFor: Schema.optionalKey(Schema.Union([Schema.String, Schema.Number])),
  }),
  Schema.Struct({
    op: Schema.Literal("cacheAbort"),
    claimId: Schema.String,
    error: Schema.String,
  }),
  Schema.Struct({
    op: Schema.Literal("cacheInvalidate"),
    key: Schema.String,
    prefix: Schema.optionalKey(Schema.Boolean),
    scope: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    op: Schema.Literal("fetch"),
    url: Schema.String,
    method: Schema.String,
    headers: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
    body: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({ op: Schema.Literal("hmac"), secret: Schema.String, text: Schema.String }),
  Schema.Struct({
    op: Schema.Literal("call"),
    fn: Schema.String,
    input: Schema.optionalKey(Schema.Json),
  }),
  Schema.Struct({ op: Schema.Literal("fileRead"), id: Schema.String }),
  Schema.Struct({
    op: Schema.Literal("fileUrl"),
    id: Schema.String,
    expiresIn: Schema.optionalKey(Schema.Union([Schema.String, Schema.Number])),
  }),
  Schema.Struct({
    op: Schema.Literal("fileFromUrl"),
    url: Schema.String,
    name: Schema.optionalKey(Schema.String),
    type: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    op: Schema.Literal("webhookUrl"),
    fn: Schema.String,
    key: Schema.optionalKey(Schema.String),
    expiresIn: Schema.optionalKey(Schema.Union([Schema.String, Schema.Number])),
  }),
  Schema.Struct({
    op: Schema.Literal("pluginCapability"),
    capability: Schema.String,
    input: Schema.Json,
  }),
])

export type CoreOp = typeof Op.Type

export type InternalCapabilityDispatchOp = {
  readonly op: "internalCapability"
  readonly opName: string
  readonly payload: InternalAppCapabilityOp
}

export type Op = CoreOp | InternalCapabilityDispatchOp

const opResult = Schema.decodeUnknownResult(Op)

const isJsonObject = (v: Json): v is Readonly<Record<string, Json>> =>
  v !== null &&
  !Predicate.isString(v) &&
  !Predicate.isNumber(v) &&
  !Predicate.isBoolean(v) &&
  !Array.isArray(v)

/** Which call a sandbox message is, read even when the rest of it doesn't fit its op. */
const headOf = Schema.decodeUnknownOption(
  Schema.Struct({ op: Schema.String, collection: Schema.optionalKey(Schema.String) }),
)

const DB_OPS = new Set(["list", "get", "add", "set", "update", "delete"])

const CALLED = new Map([
  ["laterCancel", "later.cancel(…)"],
  ["laterList", "later.list(…)"],
  ["fileRead", "files.read(…)"],
  ["fileUrl", "files.url(…)"],
  ["fileFromUrl", "files.fromUrl(…)"],
  ["webhookUrl", "webhooks.url(…)"],
  ["cacheCheck", "cache(…)"],
  ["cachePut", "cache(…)"],
  ["cacheAbort", "cache(…)"],
  ["cacheInvalidate", "cache.invalidate(…)"],
])

/** What the function's code called, as it wrote it (`db.collection("jobs").get(…)`), for a refusal that points at its line. */
const calledAs = (sent: Json) =>
  Option.match(headOf(sent), {
    onNone: () => "a call",
    onSome: ({ op, collection }) =>
      DB_OPS.has(op)
        ? `db.collection(${JSON.stringify(collection ?? "?")}).${op}(…)`
        : (CALLED.get(op) ?? `${op}(…)`),
  })

/**
 * The call a function's code made, or why it can't run in words its author can act on: an argument that was undefined (a
 * missing input key, a typo) leaves its field out, and "Missing key at ["id"]" names it.
 */
export const decodeOp = (sent: Json): Result.Result<Op, string> => {
  const core = opResult(sent)

  if (Result.isSuccess(core)) return Result.succeed(core.success)

  if (isJsonObject(sent) && Predicate.isString(sent["op"])) {
    const opName = sent["op"]
    const internalCap = findInternalAppCapabilityByOp(opName)

    if (internalCap !== undefined) {
      const payload = { ...Object.fromEntries(Object.entries(sent)), op: opName }

      return Result.succeed({
        op: "internalCapability",
        opName,
        payload,
      })
    }

    if (Runtime.text("OPENBELT_REPLAY", "") === "1") {
      return Result.succeed({
        op: "pluginCapability",
        capability: opName,
        input: sent,
      })
    }
  }

  return Result.mapError(
    core,
    (error) =>
      `${calledAs(sent)} got an argument it can't use (${error.message.replace(/\s*\n\s*/g, " ")}): check the value passed there isn't undefined (a missing input key, a typo) or of another type`,
  )
}

export const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))

export type Answer = (
  op: Op,
) => Effect.Effect<Json, Refused | Denied | Missing | Conflict, Runtime.HoldingTurn>

export type Thrown = {
  readonly ok: false
  readonly error: string
  readonly status: number
  readonly code: ErrorCode
  readonly seq?: number
  readonly url?: string
  readonly tool?: string
}

export const thrown = (error: string, status = 400, code: ErrorCode = "invalid"): Thrown => ({
  ok: false,
  error,
  status,
  code,
})

export const thrownOf = Match.type<Refused | Denied | Missing | Conflict>().pipe(
  Match.tagsExhaustive({
    Refused: (e): Thrown => {
      const base = thrown(
        e.message,
        e.code === "needs_token" || e.code === "needs_consent" ? 401 : 400,
        e.code ?? "invalid",
      )

      if (e.connect === undefined) return base

      return e.connect.tool === undefined
        ? { ...base, url: e.connect.url }
        : { ...base, url: e.connect.url, tool: e.connect.tool }
    },
    Denied: (e): Thrown => thrown(e.message, 403, "denied"),
    Missing: (e): Thrown => thrown(e.message, 404, "missing"),
    Conflict: (e): Thrown => ({ ...thrown(e.message, 409, "conflict"), seq: e.seq }),
  }),
)

/**
 * Whose runs may share a warm box (sandbox.ts WorkerStub): the same caller (every field) by the same way in.
 * Anonymous page/webhook/http callers get "" (never pooled), so two untrusted visitors never share a box.
 */
export const partyOf = (context: RunContext) =>
  context.caller === null &&
  (context.via === "page" || context.via === "webhook" || context.via === "http")
    ? ""
    : JSON.stringify([context.caller, context.via])

const LogEntry = Schema.Struct({
  level: Schema.Literals(["info", "warn", "error"]),
  text: Schema.String,
})

export type LogEntry = typeof LogEntry.Type

const Returned = Schema.Struct({
  ok: Schema.Boolean,
  json: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String),
  code: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
  tool: Schema.optionalKey(Schema.String),
  logs: Schema.optionalKey(Schema.Array(LogEntry)),
  clock: Schema.optionalKey(Schema.Boolean),
  read: Schema.optionalKey(InputReadsCodec),
})

export const decodeReturned = Schema.decodeUnknownOption(Returned)

const HttpReturned = Schema.Struct({
  ok: Schema.Boolean,
  status: Schema.optionalKey(Schema.Number),
  headers: Schema.optionalKey(Schema.Array(Schema.Tuple([Schema.String, Schema.String]))),
  encoding: Schema.optionalKey(Schema.Literals(["utf8", "base64", "empty", "too_large"])),
  body: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String),
  code: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
  tool: Schema.optionalKey(Schema.String),
  logs: Schema.optionalKey(Schema.Array(LogEntry)),
  clock: Schema.optionalKey(Schema.Boolean),
})

export const decodeHttpReturned = Schema.decodeUnknownOption(HttpReturned)

const Checked = Schema.NullOr(Schema.String)

export const decodeChecked = Schema.decodeUnknownOption(Checked)

export type Reply = { readonly ok: true; readonly value: Json } | Thrown

export type Runner = {
  readonly check: (name: string) => Effect.Effect<unknown, Error>
  readonly run: (
    name: string,
    host: (op: Json) => Promise<Reply>,
    input: Json,
    context: RunContext,
    grants: Grants,
    watch: boolean,
    /** Read by the sandbox's turns (runtime/turns.ts), not by the harness. */
    nested: typeof Runtime.NESTED_RUN | null,
  ) => Effect.Effect<unknown, Error>
  readonly runHttp: (
    name: string,
    host: (op: Json) => Promise<Reply>,
    request: HttpRequestInit,
    context: HttpRunContext,
    grants: Grants,
    nested: typeof Runtime.NESTED_RUN | null,
  ) => Effect.Effect<unknown, Error>
}

export type HttpRan =
  | {
      readonly ok: true
      readonly response: HttpResponseRaw
      readonly logs: ReadonlyArray<LogEntry>
      readonly calls: number
      readonly requests: number
      readonly ms: number
      readonly clock: boolean
    }
  | {
      readonly ok: false
      readonly error: string
      readonly code?: string
      readonly url?: string
      readonly tool?: string
      readonly kind: "threw" | "timeout" | "load" | "limit" | "busy"
      readonly logs: ReadonlyArray<LogEntry>
      readonly calls: number
      readonly requests: number
      readonly ms: number
      readonly clock: boolean
    }

export type Ran =
  | {
      readonly ok: true
      readonly result: Json
      readonly logs: ReadonlyArray<LogEntry>
      readonly calls: number
      readonly requests: number
      readonly ms: number
      readonly clock: boolean
      /** What it read of its input, when it was watched (an object or array, with no input schema). */
      readonly read: InputReads | undefined
    }
  | {
      readonly ok: false
      readonly error: string
      readonly code?: string
      readonly url?: string
      readonly tool?: string
      readonly kind: "threw" | "timeout" | "load" | "limit" | "busy"
      readonly logs: ReadonlyArray<LogEntry>
      readonly calls: number
      readonly requests: number
      readonly ms: number
      readonly clock: boolean
    }

export const loadProblem = (text: string) => {
  const syntax = /SyntaxError: [^\n]*/.exec(text)?.[0]
  const at = /fn\/[\w-]+\.js:(\d+):(\d+)/.exec(text)
  const where = at === null ? "" : ` at line ${at[1]}, column ${at[2] ?? ""}`

  if (/does not provide an export named 'default'/.test(text)) return "it has no default export"

  if (syntax !== undefined)
    return `it doesn't parse: ${syntax}${where}. It runs as JavaScript (no TypeScript types)`

  return `the sandbox failed: ${text.replaceAll(/\s*\n\s*/g, " ").slice(0, 500)}`
}
