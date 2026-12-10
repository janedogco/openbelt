import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { Refused } from "@openbelt/model"
import { exchange, type Sending, textUpTo } from "../lib/outbound.ts"
import {
  isJsonNode as isNode,
  jsonList as list,
  jsonNode as node,
  jsonText as text,
  tagCounts,
  type JsonNode as Node,
} from "../plugins/contracts/index.ts"
import { correlation, pinned, type Reach, urlProblem } from "../lib/upstream-egress.ts"
import type { UpstreamTool } from "./upstream-wire.ts"

/**
 * A spec bigger than this isn't read (GitHub's is 14 MB): it's read in the workspace's Durable Object,
 * whose isolate has 128 MB, and parsing one takes about three times its size.
 */
const MAX_SPEC_BYTES = 32_000_000

export const MAX_ANSWER_BYTES = 10_000_000

export const MAX_BODY_CHARS = 1_000_000

const SPEC_MS = 30_000

export const CALL_MS = 60_000

const ApiAuth = Schema.Union([
  Schema.Struct({ in: Schema.Literal("header"), name: Schema.String, prefix: Schema.String }),
  Schema.Struct({ in: Schema.Literal("query"), name: Schema.String }),
])

export type ApiAuth = typeof ApiAuth.Type

export const BEARER: ApiAuth = { in: "header", name: "authorization", prefix: "Bearer " }

const ApiSource = Schema.Struct({
  kind: Schema.Literals(["openapi", "graphql"]),
  spec: Schema.NullOr(Schema.String),
  auth: ApiAuth,
  tags: Schema.NullOr(Schema.Array(Schema.String)),
  headers: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
})

export const decodeApiSource = Schema.decodeUnknownOption(Schema.fromJsonString(ApiSource))

const Param = Schema.Struct({
  key: Schema.String,
  name: Schema.String,
  in: Schema.Literals(["path", "query", "header"]),
})

const Binding = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("http"),
    method: Schema.String,
    path: Schema.String,
    params: Schema.Array(Param),
    body: Schema.NullOr(Schema.Literals(["json", "form", "text"])),
    required: Schema.Array(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("graphql"),
    operation: Schema.Literals(["query", "mutation"]),
    field: Schema.String,
    args: Schema.Array(Schema.Struct({ name: Schema.String, type: Schema.String })),
    select: Schema.String,
  }),
])

export type Binding = typeof Binding.Type

export const decodeBinding = Schema.decodeUnknownOption(Schema.fromJsonString(Binding))

export type ApiTool = UpstreamTool & {
  readonly binding: Binding
  readonly tags: ReadonlyArray<string>
}

export type Read = {
  readonly tools: ReadonlyArray<ApiTool>
  readonly base: string | undefined
  readonly auth: ApiAuth | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly title: string
}

export { isNode, list, node, tagCounts, text, type Node }

export const fetchText = Effect.fnUntraced(function* (
  url: string,
  reach: Reach,
  init: Sending,
  what: string,
) {
  const problem = urlProblem(url, reach, "connection")

  if (problem !== undefined) return yield* new Refused({ message: `${what}: ${problem}` })

  const at = yield* pinned(url)
  const headers = { "user-agent": "OpenBelt-Connections/1", ...(yield* correlation) }

  return yield* exchange(
    {
      kind: "api",
      url,
      at,
      ...init,
      headers: { ...headers, ...Object.fromEntries(new Headers(init.headers).entries()) },
      timeoutMs: SPEC_MS,
    },
    (answer) =>
      Effect.map(textUpTo(answer, MAX_SPEC_BYTES), (body) => ({
        status: answer.status,
        body,
        location: answer.headers.get("location"),
      })),
  ).pipe(
    Effect.catchTag("OutboundFailed", () =>
      Effect.fail(
        new Refused({
          message: `couldn't fetch ${what} from ${url.slice(0, 200)} (it didn't answer within ${SPEC_MS / 1000}s, or the connection broke): check the URL, or try again`,
        }),
      ),
    ),
    Effect.flatMap((got) =>
      got.status >= 300 && got.status < 400
        ? Effect.fail(
            new Refused({
              message: `${url.slice(0, 200)} redirects to ${got.location ?? "elsewhere"} (HTTP ${got.status}), which OpenBelt doesn't follow for ${what}: send that URL instead`,
            }),
          )
        : got.body === undefined
          ? Effect.fail(
              new Refused({
                message: `${what} at ${url.slice(0, 200)} is past the ${MAX_SPEC_BYTES / 1_000_000} MB OpenBelt reads: send a smaller one (a spec of just the operations the workspace needs)`,
              }),
            )
          : got.status >= 400
            ? Effect.fail(
                new Refused({
                  message: `${url.slice(0, 200)} answered HTTP ${got.status} for ${what}: ${got.body.replace(/\s+/g, " ").slice(0, 200)}`,
                }),
              )
            : Effect.succeed(got.body),
    ),
  )
})

export const withToken = (url: URL, headers: Headers, auth: ApiAuth, token: string | undefined) => {
  if (token === undefined) return

  if (auth.in === "query") url.searchParams.set(auth.name, token)
  else
    headers.set(
      auth.name,
      `${auth.prefix}${auth.prefix === "Basic " && token.includes(":") ? btoa(token) : token}`,
    )
}

export const baseProblem = (base: string | undefined, reach: Reach) =>
  base === undefined
    ? "the spec names no server (servers, or host and basePath): send the API's base URL as url"
    : urlProblem(base, reach, "connection")
