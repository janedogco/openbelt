// OpenBelt's own requests to the outside: a workspace's MCP servers, sign-in servers, API connections and the documents they point at,
// the email it sends (mail.ts) and the CDN purges (cdn.ts).
// One way to send them, through Effect's HttpClient: each is a span (`<METHOD> <host>`, openbelt.outbound saying what for, and the
// status), a caller that is interrupted (a timeout, a client gone) cancels it, and none follows a redirect, outlasts its time or
// reads past its size. Not a function's own fetch: capabilities.ts sends that byte for byte, and reads the raw answer.
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import {
  FetchHttpClient,
  HttpClient,
  HttpClientError,
  HttpClientRequest,
  HttpMethod,
} from "effect/http"
import type { HttpClientResponse } from "effect/http"
import * as Stream from "effect/Stream"
import { recordOutbound } from "@openbelt/runtime/metrics"

/** What a request was for: its span's openbelt.outbound, and the outbound metrics' `kind`. */
export type Kind =
  | "mcp"
  | "oauth"
  | "api"
  | "client-document"
  | "mail"
  | "cdn"
  | "push"
  | "picture"
  | "billing"

/** It didn't answer within its time, or couldn't be reached at all (no connection, a reset, a TLS failure). */
class OutboundFailed extends Data.TaggedError("OutboundFailed")<{
  readonly reason: "timeout" | "unreachable"
  readonly detail: string
}> {}

/** What is sent: a method, headers, and a body when it has one (always text: JSON, a form, a GraphQL query). */
export type Sending = {
  readonly method?: string
  readonly headers?: ConstructorParameters<typeof Headers>[0]
  readonly body?: string
}

/** The address a host name was looked up at. */
export type Address = {
  readonly address: string
  readonly family: 4 | 6
}

/** The kinds that go to a host someone outside named: a workspace's connection, its sign-in server, a client's metadata document. */
type Named = "mcp" | "oauth" | "api" | "client-document"

export type Request = Sending & {
  readonly url: string
  readonly timeoutMs: number
  /** A body of bytes instead of text (an encrypted push, push.ts). */
  readonly bytes?: Uint8Array
} & (
    | { readonly kind: Exclude<Kind, Named> }
    | {
        readonly kind: Named
        /**
         * Where the host was found when it was checked to be public (lib/upstream-egress.ts, `pinned`): the request goes
         * to that address, so a name that points elsewhere a moment later reaches nothing else. `undefined` for a URL that names
         * an address itself, or localhost.
         */
        readonly at: Address | undefined
      }
  )

/** The answer's status and headers, with its body as a stream to read (once) the way the caller needs. */
export type Answer = {
  readonly status: number
  readonly headers: Headers
  readonly stream: Stream.Stream<Uint8Array, HttpClientError.HttpClientError>
}

/** The body, or undefined when it is over `most` bytes (what is past it is not read). */
export const bytesUpTo = Effect.fnUntraced(function* (answer: Answer, most: number) {
  if (Number(answer.headers.get("content-length") ?? "0") > most) return undefined

  const chunks: Array<Uint8Array> = []
  let size = 0

  yield* Stream.runForEachWhile(answer.stream, (chunk) =>
    Effect.sync(() => {
      size += chunk.byteLength

      if (size > most) return false

      chunks.push(chunk)

      return true
    }),
  )

  return size > most ? undefined : new Uint8Array(Buffer.concat(chunks))
})

/** The body as text, or undefined when it is over `most` bytes (what is past it is not read). */
export const textUpTo = (answer: Answer, most: number) =>
  Effect.map(bytesUpTo(answer, most), (bytes) =>
    bytes === undefined ? undefined : new TextDecoder().decode(bytes),
  )

/** The first chunk of the body, as text (at most 2 KB): what a refusal says, without reading the rest. */
export const firstWords = Effect.fnUntraced(function* (answer: Answer) {
  let first: Uint8Array | undefined

  yield* Stream.runForEachWhile(answer.stream, (chunk) =>
    Effect.sync(() => {
      first = chunk

      return false
    }),
  )

  return first === undefined ? "" : new TextDecoder().decode(first.slice(0, 2048))
})

const statusClass = (status: number) => `${Math.floor(status / 100)}xx`

/**
 * Where a request to `url` is sent when its host was found `at` an address: the same URL at that address, with the name kept in
 * the Host header and as the name the server's certificate must be for (fetch's tls.serverName). With no address, the URL as is.
 */
export const destinationOf = (url: string, at: Address | undefined) => {
  if (at === undefined) return { url, host: undefined, serverName: undefined }

  const named = new URL(url)
  const pinned = new URL(url)

  pinned.hostname = at.family === 6 ? `[${at.address}]` : at.address

  return {
    url: pinned.href,
    host: named.host,
    serverName: named.protocol === "https:" ? named.hostname : undefined,
  }
}

/** fetch's own options for a destination: no redirect followed, and for a pinned https one the name its certificate must be for. */
export const fetchInit = (to: ReturnType<typeof destinationOf>): BunFetchRequestInit =>
  to.serverName === undefined
    ? { redirect: "manual" }
    : { redirect: "manual", tls: { serverName: to.serverName } }

const requestOf = (request: Request, to: ReturnType<typeof destinationOf>) => {
  const headers = new Headers(request.headers)
  const method = (request.method ?? "GET").toUpperCase()

  if (to.host !== undefined) headers.set("host", to.host)

  const base = HttpClientRequest.make(HttpMethod.isHttpMethod(method) ? method : "GET")(to.url, {
    headers: Object.fromEntries(headers.entries()),
  })

  if (request.bytes !== undefined)
    return HttpClientRequest.bodyUint8Array(
      base,
      request.bytes,
      headers.get("content-type") ?? "application/octet-stream",
    )

  return request.body === undefined
    ? base
    : HttpClientRequest.bodyText(
        base,
        request.body,
        headers.get("content-type") ?? "text/plain;charset=UTF-8",
      )
}

/**
 * Send `request`, and `read` its answer within the same time limit (the body is the answer's too). The span is OpenBelt's own (the
 * HttpClient's records the request's headers, a token among them); no trace context is sent, so what reaches the server is what
 * OpenBelt sent before.
 */
export const exchange = <A, E>(request: Request, read: (answer: Answer) => Effect.Effect<A, E>) => {
  const url = new URL(request.url)
  const method = (request.method ?? "GET").toUpperCase()
  const to = destinationOf(request.url, "at" in request ? request.at : undefined)

  return Effect.suspend(() => {
    // One count per exchange, once its answer is read or it failed: its status class, or why it has none.
    const started = Date.now()
    let answered: string | undefined

    const record = (outcome: string) => recordOutbound(request.kind, outcome, Date.now() - started)

    return Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient

      const response: HttpClientResponse.HttpClientResponse = yield* client.execute(
        requestOf(request, to),
      )

      answered = statusClass(response.status)

      // When the headers came: the rest of the span is the body (a streamed SSE answer can take minutes).
      yield* Effect.annotateCurrentSpan({
        "openbelt.status": String(response.status),
        "openbelt.headers_ms": Date.now() - started,
      })

      return yield* read({
        status: response.status,
        headers: new Headers(Object.entries(response.headers)),
        stream: Stream.catchIf(
          response.stream,
          (error) => error.reason instanceof HttpClientError.EmptyBodyError,
          () => Stream.empty,
        ),
      })
    }).pipe(
      Effect.timeoutOrElse({
        duration: request.timeoutMs,
        orElse: () =>
          Effect.fail(
            new OutboundFailed({
              reason: "timeout",
              detail: `no answer within ${request.timeoutMs / 1000}s`,
            }),
          ),
      }),
      Effect.catchIf(HttpClientError.isHttpClientError, (error) =>
        Effect.fail(new OutboundFailed({ reason: "unreachable", detail: error.message })),
      ),
      Effect.tap(() => record(answered ?? "unreachable")),
      Effect.tapError((error) =>
        record(error instanceof OutboundFailed ? error.reason : (answered ?? "unreachable")),
      ),
    )
  }).pipe(
    Effect.withSpan(`${method} ${url.host}`, {
      kind: "client",
      attributes: { "openbelt.outbound": request.kind, "openbelt.host": url.host },
    }),
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    Effect.provideService(HttpClient.TracerPropagationEnabled, false),
    Effect.provideService(FetchHttpClient.RequestInit, fetchInit(to)),
    Effect.provide(FetchHttpClient.layer),
  )
}
