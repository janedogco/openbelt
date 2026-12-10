import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import { Base64 } from "effect/encoding"
import type { HttpClientError } from "effect/http"
import { type Json, Refused } from "@openbelt/model"
import { type Answer, exchange, firstWords, textUpTo } from "../lib/outbound.ts"
import { bearerChallenge, LIMITED } from "./signins/oauth-wire.ts"
import { correlation, pinned, redact } from "../lib/upstream-egress.ts"
import {
  type Attempt,
  CLIENT_INFO,
  decodeDiscover,
  decodeInitialize,
  decodeReply,
  MAX_REPLY_BYTES,
  OPEN_MS,
  PROTOCOL,
  PROTOCOL_2026,
  type RpcReply,
  type Sent,
  type Session,
  TASKS_EXTENSION,
  tokenOf,
  type Upstream,
} from "./upstream-wire.ts"

const BASE64_HEADER = "=?base64?"

const PLAIN_HEADER = /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/

const routingNameOf = (name: string) =>
  PLAIN_HEADER.test(name) && !name.startsWith(BASE64_HEADER)
    ? name
    : `${BASE64_HEADER}${Base64.encode(name)}?=`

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

export const send = Effect.fnUntraced(function* (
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
      at: yield* pinned(upstream.url),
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

export const failed = (upstream: Upstream, method: string, sent: Sent) => {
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

export const open = Effect.fnUntraced(function* (upstream: Attempt) {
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
