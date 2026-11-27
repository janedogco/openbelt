import { lookup } from "node:dns/promises"
import * as Config from "effect/Config"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as References from "effect/References"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import { Base64 } from "effect/encoding"
import type { HttpClientError } from "effect/http"
import { type Json, Refused } from "./model.ts"
import * as Runtime from "./runtime/index.ts"
import { privateAddress } from "./runtime/egress.ts"
import { bearerChallenge, LIMITED } from "./oauth-wire.ts"
import { type Answer, exchange, firstWords, textUpTo } from "./outbound.ts"

export const correlation = Effect.map(References.CurrentLogAnnotations, (annotations) =>
  Option.match(Schema.decodeUnknownOption(Schema.String)(annotations["trace"]), {
    onNone: (): Readonly<Record<string, string>> => ({}),
    onSome: (trace) => ({ "x-correlation-id": trace }),
  }),
)

const PROTOCOL = "2025-11-25"

const PROTOCOL_2026 = "2026-07-28"

const TASKS_EXTENSION = "io.modelcontextprotocol/tasks"

const CLIENT_INFO = { name: "openbelt", version: "1.0.0" } as const

const TASK_POLL_DEFAULT_MS = 500

const TASK_POLL_MIN_MS = 100

const TASK_POLL_MAX_MS = 5_000

const BASE64_HEADER = "=?base64?"

const PLAIN_HEADER = /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/

const routingNameOf = (name: string) =>
  PLAIN_HEADER.test(name) && !name.startsWith(BASE64_HEADER)
    ? name
    : `${BASE64_HEADER}${Base64.encode(name)}?=`

const MAX_RESULT_CHARS = 100_000

/** How long a server has to answer initialize and tools/list. */
const OPEN_MS = 20_000

/**
 * How long a tool call may take: some run for minutes (a model run, a crawl). Waiting holds nothing: the request and every read
 * of its streamed answer leave the object's turn (runtime/events.ts yieldOnFetch).
 */
const CALL_MS = 600_000

export type UpstreamTool = {
  readonly name: string
  readonly description: string
  readonly inputSchema: Json
  readonly annotations: Json
  readonly readOnly: boolean
}

export type UpstreamCredential =
  | {
      readonly kind: "unsigned"
      readonly token: string | undefined
      readonly challenged: (challenge: string) => Effect.Effect<never, Refused, Runtime.HoldingTurn>
    }
  | {
      readonly kind: "signed_in"
      readonly token: string
      readonly renew: Effect.Effect<string, Refused, Runtime.HoldingTurn>
      readonly turnedDown: Effect.Effect<void, never, Runtime.HoldingTurn>
      readonly missingScope: (scope: string) => Refused
    }

export type UpstreamCallHooks = {
  readonly onTaskStarted?: ((statusMessage: string) => Effect.Effect<void>) | undefined
  readonly onProgress?: ((statusMessage: string) => Effect.Effect<void>) | undefined
  readonly cancelSignal?: Deferred.Deferred<void> | undefined
  readonly isCancelled?: (() => boolean) | undefined
}

export type Upstream = {
  readonly connection: string
  readonly url: string
  readonly key: string
  readonly credential: UpstreamCredential
}

const tokenOf = (upstream: Upstream) => upstream.credential.token

type Attempt = Upstream & { readonly renewed: boolean }

export const redact = (text: string, token: string | undefined) =>
  token === undefined || token.length < 4 ? text : text.replaceAll(token, "***")

export const sealing = Effect.fn("upstream.sealing")(function* (master: string) {
  const key = yield* Effect.promise(async () => {
    const material = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(master),
      "HKDF",
      false,
      ["deriveKey"],
    )

    return crypto.subtle.deriveKey(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: new TextEncoder().encode("openbelt-connections"),
        info: new TextEncoder().encode("v1"),
      },
      material,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    )
  })

  return {
    seal: Effect.fnUntraced(function* (plain: string, bound: string) {
      const iv = crypto.getRandomValues(new Uint8Array(12))

      const sealed = yield* Effect.promise(() =>
        crypto.subtle.encrypt(
          { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(bound) },
          key,
          new TextEncoder().encode(plain),
        ),
      )

      return `v1.${iv.toBase64()}.${new Uint8Array(sealed).toBase64()}`
    }),

    open: Effect.fnUntraced(function* (sealed: string, bound: string) {
      const [version, iv, data] = sealed.split(".")

      if (version !== "v1" || iv === undefined || data === undefined) return undefined

      return yield* Effect.tryPromise(() =>
        crypto.subtle.decrypt(
          {
            name: "AES-GCM",
            iv: Uint8Array.fromBase64(iv),
            additionalData: new TextEncoder().encode(bound),
          },
          key,
          Uint8Array.fromBase64(data),
        ),
      ).pipe(
        Effect.map((plain) => new TextDecoder().decode(plain)),
        Effect.orElseSucceed(() => undefined),
      )
    }),
  }
})

const LOCAL_NAMES = new Set(["localhost", "127.0.0.1", "[::1]"])

const PRIVATE_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home.arpa", ".ts.net"]

export type Reach = {
  readonly allowLocal: boolean
  readonly host: string
  /** OPENBELT_BASE_HOST when the base host is on a domain of its own, else "". */
  readonly baseHost: string
  readonly ports: ReadonlyArray<string>
}

export const REACH = Config.all({
  allowLocal: Config.String("OPENBELT_ALLOW_LOCAL_CONNECTIONS").pipe(
    Config.withDefault(""),
    Config.map((v) => v === "1"),
  ),
  host: Config.String("OPENBELT_HOST").pipe(
    Config.withDefault("localhost"),
    Config.map((h) => h.toLowerCase()),
  ),
  baseHost: Config.String("OPENBELT_BASE_HOST").pipe(
    Config.withDefault(""),
    Config.map((h) => h.toLowerCase()),
  ),
  ports: Config.all([
    Config.String("OPENBELT_PORT").pipe(Config.withDefault("")),
    Config.String("OPENBELT_DOOR_PORT").pipe(Config.withDefault("")),
  ]).pipe(Config.map((ports) => ports.filter((p) => p !== ""))),
})

type Sender = "connection" | "fetch" | "client" | "file" | "icon"

const FROM: Record<Sender, string> = {
  connection: "OpenBelt calls a connection from its own servers",
  fetch: "a function's fetch goes out from OpenBelt's own servers",
  client: "OpenBelt fetches an OAuth client's metadata document from its own servers",
  file: "file_from_url fetches the file from OpenBelt's own servers",
  icon: "OpenBelt looks for a connection's icon from its own servers",
}

const INSTEAD: Record<Sender, string> = {
  connection: "connect a server outside OpenBelt",
  fetch:
    "a function reaches its workspace's data through its ctx (db, call), and another app's through that app's functions, not over HTTP",
  client: "host the client's metadata document on a public https URL",
  file: "upload the file from your computer with file_upload_url",
  icon: "upload the icon on the connection's page",
}

export const urlProblem = (url: string, reach: Reach, sender: Sender) => {
  if (!URL.canParse(url))
    return sender === "connection"
      ? `"${url.slice(0, 100)}" isn't a URL: send the server's MCP URL, like https://mcp.deepwiki.com/mcp`
      : `"${url.slice(0, 100)}" isn't a URL`

  const parsed = new URL(url)
  const host = parsed.hostname
  const local = LOCAL_NAMES.has(host)
  const port = parsed.port === "" ? (parsed.protocol === "https:" ? "443" : "80") : parsed.port

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:")
    return `${parsed.protocol} isn't http or https`

  if (parsed.username !== "" || parsed.password !== "")
    return sender === "connection"
      ? "a connection's URL can't carry a user or password: set its token with connections token instead"
      : "a URL can't carry a user or password: put it in a header with a secret (secrets.NAME)"

  if (local && reach.allowLocal && reach.ports.includes(port))
    return `${parsed.host} is OpenBelt itself (it listens on port ${port} here), and ${FROM[sender]}, so it would act as OpenBelt: ${INSTEAD[sender]}. A test server goes on another port`

  if (local && reach.allowLocal) return undefined

  const bare = host.replace(/^\[|\]$/g, "").replace(/\.$/, "")
  const literal = /^[\d.]+$/.test(bare) || bare.includes(":")

  if (
    bare === reach.host ||
    bare.endsWith(`.${reach.host}`) ||
    (reach.baseHost !== "" && bare === reach.baseHost)
  )
    return `${host} is OpenBelt's own (its workspace and app hosts are under ${reach.host}${reach.baseHost === "" || reach.baseHost === reach.host ? "" : `, its base host is ${reach.baseHost}`}), and ${FROM[sender]}, so it would act as OpenBelt: ${INSTEAD[sender]}`

  if (
    LOCAL_NAMES.has(bare) ||
    (literal && privateAddress(bare)) ||
    !bare.includes(".") ||
    PRIVATE_SUFFIXES.some((suffix) => bare.endsWith(suffix))
  ) {
    return `${host} is this machine's or a private network's address, and ${FROM[sender]}, so it must be a public host`
  }

  if (parsed.protocol !== "https:")
    return sender === "connection"
      ? `${url.slice(0, 100)} isn't https: a connection's server must be https${reach.allowLocal ? " (or http to localhost, here)" : ""}`
      : `use https:// (plain http is only for localhost under bun run dev and verify)`

  return undefined
}

export type ResolvedPublic = {
  readonly address: string
  readonly family: 4 | 6
}

export const resolvePublic = Effect.fn("upstream.resolvePublic")(function* (url: string) {
  const host = new URL(url).hostname

  if (LOCAL_NAMES.has(host) || /^[\d.]+$/.test(host) || host.startsWith("[")) return undefined

  // A lookup is a wait outside the object: whoever asked gives up its turn meanwhile, so a slow resolver holds up one call, not the workspace.
  const addresses = yield* Runtime.idle(
    Effect.tryPromise({
      try: () => lookup(host, { all: true }),
      catch: (cause) =>
        cause instanceof Error &&
        "code" in cause &&
        ["ENOTFOUND", "ENODATA"].includes(String(cause.code))
          ? new Refused({ message: `${host} doesn't resolve to an address: check the URL` })
          : new Refused({
              message: `couldn't look up ${host} (the DNS lookup failed), so OpenBelt can't tell it's a public host: try again`,
            }),
    }).pipe(
      Effect.timeoutOrElse({
        duration: "5 seconds",
        orElse: () =>
          Effect.fail(
            new Refused({
              message: `couldn't look up ${host} (the DNS lookup took over 5 seconds), so OpenBelt can't tell it's a public host: try again`,
            }),
          ),
      }),
    ),
  )

  if (addresses.length === 0) {
    return yield* new Refused({ message: `${host} doesn't resolve to an address: check the URL` })
  }

  const inside = addresses.find((found) => privateAddress(found.address))

  if (inside !== undefined) {
    return yield* new Refused({
      message: `${host} points at ${inside.address}, a private or local address, which OpenBelt doesn't send to: it sends from its own servers, so it must be a public host`,
    })
  }

  const first = addresses[0]

  if (first === undefined) return undefined

  const resolved: ResolvedPublic = {
    address: first.address,
    family: first.family === 6 ? 6 : 4,
  }

  return resolved
})

export const resolvesPrivate = Effect.fn("upstream.resolvesPrivate")(function* (url: string) {
  yield* resolvePublic(url)
})

const LOOKUP_MS = 60_000

const lookups = new Map<string, { readonly until: number; readonly problem: string | undefined }>()

export const lookedUp = Effect.fn("upstream.lookedUp")(function* (url: string) {
  const host = new URL(url).hostname
  const known = lookups.get(host)

  if (known !== undefined && known.until > Date.now()) return known.problem

  const checked = yield* Effect.result(resolvesPrivate(url))
  const problem = Result.isFailure(checked) ? checked.failure.message : undefined

  if (problem === undefined || !problem.startsWith("couldn't look up"))
    lookups.set(host, { until: Date.now() + LOOKUP_MS, problem })

  return problem
})

const RpcReply = Schema.Struct({
  id: Schema.optionalKey(Schema.Union([Schema.Number, Schema.String, Schema.Null])),
  result: Schema.optionalKey(Schema.Json),
  error: Schema.optionalKey(Schema.Struct({ code: Schema.Number, message: Schema.String })),
})

type RpcReply = typeof RpcReply.Type

const decodeReply = Schema.decodeUnknownOption(Schema.fromJsonString(RpcReply))

const ListedTool = Schema.Struct({
  name: Schema.String,
  description: Schema.optionalKey(Schema.String),
  inputSchema: Schema.optionalKey(Schema.Json),
  annotations: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
})

const ToolsPage = Schema.Struct({
  tools: Schema.Array(ListedTool),
  nextCursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
})

const decodeToolsPage = Schema.decodeUnknownOption(Schema.fromJsonString(ToolsPage))

const InitializeResult = Schema.Struct({
  protocolVersion: Schema.String,
  capabilities: Schema.optionalKey(
    Schema.Struct({
      extensions: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
    }),
  ),
})

const decodeInitialize = Schema.decodeUnknownOption(InitializeResult)

const DiscoverResult = Schema.Struct({
  supportedVersions: Schema.Array(Schema.String),
  capabilities: Schema.optionalKey(
    Schema.Struct({
      extensions: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
    }),
  ),
})

const decodeDiscover = Schema.decodeUnknownOption(DiscoverResult)

const UpstreamSkillResource = Schema.Struct({
  uri: Schema.String,
  digest: Schema.String,
  size: Schema.Number,
})

const UpstreamSkillFrontmatter = Schema.StructWithRest(
  Schema.Struct({
    name: Schema.String,
    description: Schema.String,
    license: Schema.optionalKey(Schema.String),
    compatibility: Schema.optionalKey(Schema.String),
    metadata: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    "allowed-tools": Schema.optionalKey(Schema.String),
  }),
  [Schema.Record(Schema.String, Schema.Json)],
)

const UpstreamSkillEntry = Schema.Struct({
  uri: Schema.String,
  frontmatter: UpstreamSkillFrontmatter,
  resources: Schema.Array(UpstreamSkillResource),
})

export type UpstreamSkillEntry = typeof UpstreamSkillEntry.Type

const SkillsPage = Schema.Struct({
  skills: Schema.Array(UpstreamSkillEntry),
  nextCursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
})

const decodeSkillsPage = Schema.decodeUnknownOption(Schema.fromJsonString(SkillsPage))

const ReadResourceResult = Schema.Struct({
  contents: Schema.Array(
    Schema.Struct({
      uri: Schema.String,
      mimeType: Schema.optionalKey(Schema.String),
      text: Schema.optionalKey(Schema.String),
      blob: Schema.optionalKey(Schema.String),
    }),
  ),
})

const decodeReadResource = Schema.decodeUnknownOption(Schema.fromJsonString(ReadResourceResult))

type UpstreamResourceContent =
  | { readonly mimeType: string; readonly text: string }
  | { readonly mimeType: string; readonly blob: string }

const ToolResult = Schema.Struct({
  content: Schema.Array(Schema.Json),
  structuredContent: Schema.optionalKey(Schema.Json),
  isError: Schema.optionalKey(Schema.Boolean),
})

export type ToolResult = typeof ToolResult.Type

const decodeToolResult = Schema.decodeUnknownOption(Schema.fromJsonString(ToolResult))

const TaskStatus = Schema.Literals([
  "working",
  "input_required",
  "completed",
  "failed",
  "cancelled",
])

const UpstreamTask = Schema.Struct({
  taskId: Schema.String,
  status: TaskStatus,
  statusMessage: Schema.optionalKey(Schema.String),
  pollIntervalMs: Schema.optionalKey(Schema.Number),
  ttlMs: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  result: Schema.optionalKey(ToolResult),
  error: Schema.optionalKey(Schema.Struct({ code: Schema.Number, message: Schema.String })),
})

const CreateTaskReply = Schema.Struct({
  resultType: Schema.Literal("task"),
  ...UpstreamTask.fields,
})

const decodeCreateTask = Schema.decodeUnknownOption(Schema.fromJsonString(CreateTaskReply))

const decodeTaskReply = Schema.decodeUnknownOption(Schema.fromJsonString(UpstreamTask))

type Session = {
  readonly id: string | undefined
  readonly protocol: string
  readonly hasSkills: boolean
}

type Sent = {
  readonly status: number
  readonly session: string | undefined
  readonly reply: RpcReply | undefined
  readonly challenge: string | null
  readonly said: string
  readonly retryAfter: string | null
  /** Its reply went past MAX_REPLY_BYTES and wasn't read. */
  readonly tooLarge: boolean
}

/**
 * The most a connection's server may answer one call with: past it the rest isn't read. Every byte read is held in the platform
 * process until the reply is decoded: a server that answered tools/list with 1.2 GB ended the process (out of memory).
 */
const MAX_REPLY_BYTES = 16 * 1024 * 1024

/**
 * The reply to request `id` in a Server-Sent Events answer: read until it arrives (the rest is not read), the answer ends, or
 * MAX_REPLY_BYTES are read without it (`over`).
 */
const readSse = Effect.fnUntraced(function* (stream: Answer["stream"], id: number) {
  const decoder = new TextDecoder()
  let buffer = ""
  let found: RpcReply | undefined

  let over = false
  let bytes = 0

  const take = (text: string) => {
    buffer += text

    let end = buffer.search(/\r?\n\r?\n/)

    while (end !== -1) {
      const event = buffer.slice(0, end)

      buffer = buffer.slice(end).replace(/^\r?\n\r?\n/, "")

      const data = event
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n")

      const reply = Option.getOrUndefined(decodeReply(data))

      if (reply !== undefined && reply.id === id) {
        found = reply

        return false
      }

      end = buffer.search(/\r?\n\r?\n/)
    }

    return true
  }

  yield* Stream.runForEachWhile(stream, (chunk) =>
    Effect.sync(() => {
      bytes += chunk.byteLength

      if (bytes > MAX_REPLY_BYTES) {
        over = true

        return false
      }

      return take(decoder.decode(chunk, { stream: true }))
    }),
  )

  if (found === undefined && !over) take(`${decoder.decode()}\n\n`)

  return { reply: found, over }
})

const metaFor2026 = () => ({
  "io.modelcontextprotocol/protocolVersion": PROTOCOL_2026,
  "io.modelcontextprotocol/clientInfo": CLIENT_INFO,
  "io.modelcontextprotocol/clientCapabilities": {
    extensions: { [TASKS_EXTENSION]: {} },
  },
})

const JsonRecord = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Json))

const paramsFor2026 = (params: Json | undefined) => {
  const base = Option.getOrElse(JsonRecord(params), () => ({}))

  return Object.assign({}, base, { _meta: metaFor2026() })
}

const send = Effect.fnUntraced(function* (
  upstream: Upstream,
  session: Session | undefined,
  method: string,
  params: Json | undefined,
  timeoutMs: number,
  routingName?: string,
) {
  const request = !method.startsWith("notifications/")
  // From the turn's randomness (a journal keeps it), not a counter over the process: a replay asks with the recorded id, and
  // finds the recorded reply to it (readSse).
  const id = crypto.getRandomValues(new Uint32Array(1))[0] ?? 0
  const is2026 = session?.protocol === PROTOCOL_2026

  const headers = new Headers({
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "user-agent": "OpenBelt-Connections/1",
    ...(yield* correlation),
  })

  if (tokenOf(upstream) !== undefined) headers.set("authorization", `Bearer ${tokenOf(upstream)}`)

  if (session !== undefined) headers.set("mcp-protocol-version", session.protocol)

  if (session?.id !== undefined) headers.set("mcp-session-id", session.id)

  if (is2026) {
    headers.set("mcp-method", method)

    if (routingName !== undefined) headers.set("mcp-name", routingNameOf(routingName))
  }

  const wireParams = is2026 ? paramsFor2026(params) : params

  const message =
    wireParams === undefined
      ? { jsonrpc: "2.0", method }
      : { jsonrpc: "2.0", method, params: wireParams }

  return yield* exchange(
    {
      kind: "mcp",
      url: upstream.url,
      method: "POST",
      headers,
      body: JSON.stringify(request ? { ...message, id } : message),
      timeoutMs,
    },
    (answer): Effect.Effect<Sent, HttpClientError.HttpClientError> => {
      const sessionId = answer.headers.get("mcp-session-id") ?? undefined
      const ok = answer.status >= 200 && answer.status < 300

      if (!request || !ok)
        return Effect.map(ok ? Effect.succeed("") : firstWords(answer), (said) => ({
          status: answer.status,
          session: sessionId,
          reply: undefined,
          challenge: answer.headers.get("www-authenticate"),
          said,
          retryAfter: answer.headers.get("retry-after"),
          tooLarge: false,
        }))

      const reply = (answer.headers.get("content-type") ?? "").includes("text/event-stream")
        ? readSse(answer.stream, id)
        : Effect.map(textUpTo(answer, MAX_REPLY_BYTES), (text) => ({
            reply: text === undefined ? undefined : Option.getOrUndefined(decodeReply(text)),
            over: text === undefined,
          }))

      return Effect.map(reply, ({ reply: got, over }) => ({
        status: answer.status,
        session: sessionId,
        tooLarge: over,
        reply: got,
        challenge: null,
        said: "",
        retryAfter: null,
      }))
    },
  ).pipe(
    Effect.catchTag("OutboundFailed", (failed) =>
      failed.reason === "timeout"
        ? Effect.fail(
            new Refused({
              message: `${upstream.connection} didn't answer ${method} within ${timeoutMs / 1000}s: it may be busy or down; try again later`,
            }),
          )
        : Effect.logWarning(
            `couldn't reach ${upstream.connection} on ${method}: ${redact(failed.detail, tokenOf(upstream)).slice(0, 300)}`,
          ).pipe(
            Effect.andThen(
              Effect.fail(
                new Refused({
                  message: `couldn't reach ${upstream.connection} at ${upstream.url}: it couldn't connect, or the connection broke. If it's down, try again later.`,
                }),
              ),
            ),
          ),
    ),
  )
})

const failed = (upstream: Upstream, method: string, sent: Sent) => {
  const { error, scope } = bearerChallenge(sent.challenge)
  const { credential } = upstream

  if (
    sent.status === 403 &&
    error === "insufficient_scope" &&
    scope !== undefined &&
    credential.kind === "signed_in"
  )
    return credential.missingScope(scope)

  // A rate limit isn't a refusal of the token (Google answers some with 403): nothing changes,
  // the sign-in included; the call is tried again later.
  if (
    sent.status === 429 ||
    ((sent.status === 403 || sent.status === 503) && LIMITED.test(sent.said))
  )
    return new Refused({
      message: `${upstream.connection} is limiting how often it's called (HTTP ${sent.status}${LIMITED.test(sent.said) ? `: ${redact(sent.said, tokenOf(upstream)).replace(/\s+/g, " ").slice(0, 120)}` : ""}): nothing changed; try again ${sent.retryAfter === null ? "in a minute" : `after ${sent.retryAfter.slice(0, 40)}${/^\d+$/.test(sent.retryAfter) ? "s" : ""}`}`,
    })

  if (sent.status === 401 || sent.status === 403) {
    return new Refused({
      message: `${upstream.connection} refused OpenBelt (HTTP ${sent.status}) on ${method}: ${tokenOf(upstream) === undefined ? "it wants a token, and this call had none" : "it didn't accept the token (it may be wrong, expired or missing a scope): set it again"}`,
    })
  }

  if (sent.status >= 300 && sent.status < 400) {
    return new Refused({
      message: `${upstream.connection} answered ${method} with a redirect (HTTP ${sent.status}), which OpenBelt doesn't follow: an admin sets the URL it redirects to (connections add)`,
    })
  }

  if (sent.tooLarge)
    return new Refused({
      message: `${upstream.connection} answered ${method} with more than ${MAX_REPLY_BYTES / 1024 / 1024} MB, the most OpenBelt reads of one reply: ask for less (a narrower call), or ask the server's owner`,
    })

  if (sent.reply?.error !== undefined) {
    return new Refused({
      message: `${upstream.connection} answered ${method} with error ${sent.reply.error.code}: ${redact(sent.reply.error.message, tokenOf(upstream)).slice(0, 500)}`,
    })
  }

  return new Refused({
    message: `${upstream.connection} answered ${method} with HTTP ${sent.status} and no MCP reply: is ${upstream.url} a Streamable HTTP MCP endpoint?`,
  })
}

const open = Effect.fnUntraced(function* (upstream: Attempt) {
  const { credential } = upstream

  // Probe MCP 2026-07-28 first (stateless discovery + Tasks extension); any older server falls straight back to initialize.
  const discovered = yield* send(
    upstream,
    { id: undefined, protocol: PROTOCOL_2026, hasSkills: false },
    "server/discover",
    {},
    OPEN_MS,
  ).pipe(Effect.option)

  if (Option.isSome(discovered)) {
    const found = Option.getOrUndefined(decodeDiscover(discovered.value.reply?.result))

    if (found !== undefined && found.supportedVersions.includes(PROTOCOL_2026))
      return {
        id: undefined,
        protocol: PROTOCOL_2026,
        hasSkills: found.capabilities?.extensions?.["io.modelcontextprotocol/skills"] !== undefined,
      }

    if (discovered.value.status === 401 && credential.kind === "signed_in" && !upstream.renewed)
      return undefined
  }

  const sent = yield* send(
    upstream,
    undefined,
    "initialize",
    {
      protocolVersion: PROTOCOL,
      capabilities: {},
      clientInfo: CLIENT_INFO,
    },
    OPEN_MS,
  )

  const result = Option.getOrUndefined(decodeInitialize(sent.reply?.result))

  // A 2026-07-28 server has no initialize or sessions: every request stands alone.
  const sessionless = sent.reply?.error?.code === -32601 || [400, 404, 405].includes(sent.status)

  if (result === undefined && sessionless)
    return { id: undefined, protocol: PROTOCOL_2026, hasSkills: true }

  if (result === undefined && sent.status === 401 && credential.kind === "signed_in") {
    if (!upstream.renewed) return undefined

    yield* credential.turnedDown
  }

  if (result === undefined) return yield* failed(upstream, "initialize", sent)

  const hasSkills =
    result.capabilities?.extensions?.["io.modelcontextprotocol/skills"] !== undefined

  const session: Session = { id: sent.session, protocol: result.protocolVersion, hasSkills }

  yield* send(upstream, session, "notifications/initialized", undefined, OPEN_MS)

  return session
})

export const upstreamClient = () => {
  const sessions = new Map<string, Deferred.Deferred<Session | undefined, Refused>>()

  const sessionOf = Effect.fnUntraced(function* (upstream: Attempt) {
    const known = sessions.get(upstream.key)

    // Waiting on another call's opening gives up the turn: that call's own steps need it.
    if (known !== undefined) return yield* Runtime.idle(Deferred.await(known))

    const deferred = Deferred.makeUnsafe<Session | undefined, Refused>()

    sessions.set(upstream.key, deferred)

    yield* Deferred.into(open(upstream), deferred)

    const opened = yield* Effect.result(Deferred.await(deferred))

    if (Result.isFailure(opened) || opened.success === undefined) {
      if (sessions.get(upstream.key) === deferred) sessions.delete(upstream.key)
    }

    if (Result.isFailure(opened)) return yield* opened.failure

    return opened.success
  })

  const drop = Effect.fnUntraced(function* (upstream: Upstream, session: Session) {
    const known = sessions.get(upstream.key)

    if (known === undefined) return

    const current = yield* Runtime.idle(Deferred.await(known)).pipe(Effect.option)

    if (Option.isNone(current) || current.value?.id === session.id) sessions.delete(upstream.key)
  })

  const request = Effect.fnUntraced(function* (
    first: Upstream,
    method: string,
    params: Json,
    timeoutMs: number,
    routingName?: string,
  ) {
    let upstream: Attempt = { ...first, renewed: false }

    const renewable = () => upstream.credential.kind === "signed_in" && !upstream.renewed

    const renew = Effect.fnUntraced(function* () {
      const { credential } = upstream

      if (credential.kind !== "signed_in") return

      yield* Effect.logInfo(`${upstream.connection}: it answered 401, so the sign-in is refreshed`)
      upstream = {
        ...upstream,
        credential: { ...credential, token: yield* credential.renew },
        renewed: true,
      }
    })

    let opened = yield* sessionOf(upstream)

    if (opened === undefined && renewable()) {
      yield* renew()
      opened = yield* sessionOf(upstream)
    }

    if (opened === undefined) return yield* Effect.die("a session opens or fails")

    let session = opened
    let sent = yield* send(upstream, session, method, params, timeoutMs, routingName)

    const again = Effect.fnUntraced(function* () {
      yield* drop(upstream, session)

      const next = yield* sessionOf(upstream)

      if (next === undefined) return yield* failed(upstream, "initialize", { ...sent, status: 401 })

      session = next
      sent = yield* send(upstream, session, method, params, timeoutMs, routingName)

      return sent
    })

    if (sent.status === 404 && session.id !== undefined) {
      yield* Effect.logInfo(`${upstream.connection}: its session expired, so another was opened`)
      yield* again()
    }

    if (sent.status === 401 && renewable()) {
      yield* renew()
      yield* again()
    }

    if (sent.reply?.result === undefined) {
      const { credential } = upstream

      if (sent.status === 401 || sent.status === 403) yield* drop(upstream, session)

      if (sent.status === 401 && credential.kind === "signed_in" && upstream.renewed)
        yield* credential.turnedDown

      // Asked for OAuth on a call with no sign-in to renew (Google's tools/call).
      if (
        sent.status === 401 &&
        credential.kind === "unsigned" &&
        bearerChallenge(sent.challenge).metadata !== undefined
      )
        return yield* credential.challenged(sent.challenge ?? "")

      return yield* failed(upstream, method, sent)
    }

    return redact(redact(JSON.stringify(sent.reply.result), tokenOf(first)), tokenOf(upstream))
  })

  return {
    forget: (match: (key: string) => boolean) => {
      for (const key of sessions.keys()) if (match(key)) sessions.delete(key)
    },

    listTools: Effect.fnUntraced(function* (upstream: Upstream) {
      const tools: Array<UpstreamTool> = []
      let cursor: string | undefined

      for (let page = 0; page < 20; page++) {
        const result = yield* request(
          upstream,
          "tools/list",
          cursor === undefined ? {} : { cursor },
          OPEN_MS,
        )

        const decoded = Option.getOrUndefined(decodeToolsPage(result))

        if (decoded === undefined) {
          return yield* new Refused({
            message: `${upstream.connection}'s tools/list reply isn't a list of tools`,
          })
        }

        for (const tool of decoded.tools) {
          tools.push({
            name: tool.name,
            description: tool.description ?? "",
            inputSchema: tool.inputSchema ?? { type: "object" },
            annotations: tool.annotations ?? {},
            readOnly: tool.annotations?.["readOnlyHint"] === true,
          })
        }

        cursor = decoded.nextCursor ?? undefined

        if (cursor === undefined) break
      }

      return tools
    }),

    callTool: Effect.fnUntraced(function* (
      upstream: Upstream,
      tool: string,
      args: Json,
      hooks?: UpstreamCallHooks,
    ) {
      const result = yield* request(
        upstream,
        "tools/call",
        { name: tool, arguments: args },
        CALL_MS,
        tool,
      )

      const created = Option.getOrUndefined(decodeCreateTask(result))

      if (created !== undefined) {
        if (hooks?.onTaskStarted !== undefined) {
          yield* hooks.onTaskStarted(
            created.statusMessage ?? `Running ${upstream.connection}.${tool}...`,
          )
        }

        const started = Date.now()

        const deadline =
          created.ttlMs !== undefined && created.ttlMs !== null && created.ttlMs > 0
            ? started + Math.min(created.ttlMs, CALL_MS)
            : started + CALL_MS

        let current: typeof UpstreamTask.Type = created

        while (current.status === "working") {
          if (hooks?.isCancelled?.() === true) {
            yield* request(
              upstream,
              "tasks/cancel",
              { taskId: current.taskId },
              OPEN_MS,
              current.taskId,
            ).pipe(Effect.ignore)

            return yield* new Refused({
              message: `${upstream.connection}'s task for ${tool} was cancelled`,
            })
          }

          const remaining = deadline - Date.now()

          if (remaining <= 0) {
            return yield* new Refused({
              message: `${upstream.connection}'s task for ${tool} didn't finish within ${Math.round((deadline - started) / 1000)}s: try again later`,
            })
          }

          const rawPoll = current.pollIntervalMs ?? TASK_POLL_DEFAULT_MS

          const waitMs = Math.min(
            remaining,
            Math.max(TASK_POLL_MIN_MS, Math.min(TASK_POLL_MAX_MS, rawPoll)),
          )

          // Release the object's turn between polls so other connection calls and cancellation run freely.
          if (hooks?.cancelSignal !== undefined) {
            yield* Runtime.holdingTimeout(Duration.millis(waitMs))(
              Runtime.idle(Deferred.await(hooks.cancelSignal)),
            )
          } else {
            yield* Runtime.idle(Effect.sleep(Duration.millis(waitMs)))
          }

          if (hooks?.isCancelled?.() === true) {
            yield* request(
              upstream,
              "tasks/cancel",
              { taskId: current.taskId },
              OPEN_MS,
              current.taskId,
            ).pipe(Effect.ignore)

            return yield* new Refused({
              message: `${upstream.connection}'s task for ${tool} was cancelled`,
            })
          }

          const polled = yield* request(
            upstream,
            "tasks/get",
            { taskId: current.taskId },
            OPEN_MS,
            current.taskId,
          )

          const next = Option.getOrUndefined(decodeTaskReply(polled))

          if (next === undefined) {
            return yield* new Refused({
              message: `${upstream.connection}'s tasks/get reply for ${tool} wasn't a valid task`,
            })
          }

          current = next

          if (
            current.status === "working" &&
            current.statusMessage !== undefined &&
            hooks?.onProgress !== undefined
          )
            yield* hooks.onProgress(current.statusMessage)
        }

        if (current.status === "completed") {
          if (current.result === undefined) {
            return yield* new Refused({
              message: `${upstream.connection}'s task for ${tool} completed without a tool result`,
            })
          }

          return capped(current.result)
        }

        if (current.status === "failed") {
          const detail =
            current.error !== undefined
              ? `error ${current.error.code}: ${current.error.message}`
              : (current.statusMessage ?? "the task failed")

          return yield* new Refused({
            message: `${upstream.connection}'s task for ${tool} failed (${redact(detail, tokenOf(upstream)).slice(0, 500)})`,
          })
        }

        if (current.status === "cancelled") {
          return yield* new Refused({
            message: `${upstream.connection}'s task for ${tool} was cancelled${current.statusMessage === undefined ? "" : `: ${redact(current.statusMessage, tokenOf(upstream)).slice(0, 300)}`}`,
          })
        }

        return yield* new Refused({
          message: `${upstream.connection}'s task for ${tool} paused for interactive input (input_required), which OpenBelt doesn't forward to upstream connections yet`,
        })
      }

      const decoded = Option.getOrUndefined(decodeToolResult(result))

      if (decoded === undefined) {
        return yield* new Refused({
          message: `${upstream.connection}'s reply to ${tool} isn't a tool result`,
        })
      }

      return capped(decoded)
    }),

    listSkills: Effect.fnUntraced(function* (upstream: Upstream) {
      const opened = yield* sessionOf({ ...upstream, renewed: false }).pipe(
        Effect.orElseSucceed(() => undefined),
      )

      const empty: ReadonlyArray<UpstreamSkillEntry> = []

      if (opened !== undefined && !opened.hasSkills) return empty

      const skills: Array<UpstreamSkillEntry> = []
      let cursor: string | undefined

      for (let page = 0; page < 10; page++) {
        const result = yield* request(
          upstream,
          "skills/list",
          cursor === undefined ? {} : { cursor },
          OPEN_MS,
        ).pipe(Effect.orElseSucceed(() => undefined))

        if (result === undefined) break

        const decoded = Option.getOrUndefined(decodeSkillsPage(result))

        if (decoded === undefined) break

        skills.push(...decoded.skills)
        cursor = decoded.nextCursor ?? undefined

        if (cursor === undefined || skills.length >= 50) break
      }

      return skills.slice(0, 50)
    }),

    readSkillResource: Effect.fnUntraced(function* (upstream: Upstream, uri: string) {
      const result = yield* request(upstream, "resources/read", { uri }, OPEN_MS).pipe(
        Effect.orElseSucceed(() => undefined),
      )

      if (result === undefined) return undefined

      const first = Option.getOrUndefined(decodeReadResource(result))?.contents[0]

      if (first === undefined) return undefined

      const mimeType = first.mimeType ?? "text/markdown"

      if (first.text !== undefined) {
        const content: UpstreamResourceContent = { mimeType, text: first.text }

        return content
      }

      if (first.blob !== undefined) {
        const content: UpstreamResourceContent = { mimeType, blob: first.blob }

        return content
      }

      return undefined
    }),
  }
}

const decodeText = Schema.decodeUnknownOption(
  Schema.Union([
    Schema.Struct({ type: Schema.Literal("text"), text: Schema.String }),
    Schema.Struct({
      type: Schema.Literal("resource"),
      resource: Schema.Struct({ text: Schema.String }),
    }),
  ]),
)

const blockText = (block: Json) =>
  Option.map(decodeText(block), (b) => (b.type === "text" ? b.text : b.resource.text))

const capped = (result: ToolResult): ToolResult => {
  if (JSON.stringify(result).length <= MAX_RESULT_CHARS) return result

  let left = MAX_RESULT_CHARS

  const content = result.content.map((block): Json => {
    const said = Option.getOrUndefined(blockText(block))

    if (said === undefined) return block

    const kept = said.slice(0, Math.max(0, left))

    left -= kept.length

    return kept.length === said.length
      ? block
      : {
          type: "text",
          text: `${kept}\n... (OpenBelt cut this: the server's reply was ${said.length} characters, past the ${MAX_RESULT_CHARS} a result keeps; ask for less)`,
        }
  })

  return { content, isError: result.isError ?? false }
}

export const textOf = (result: ToolResult) =>
  result.content.flatMap((block) => Option.toArray(blockText(block))).join("\n")
