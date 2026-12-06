import * as Effect from "effect/Effect"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import { type Json, Refused } from "@openbelt/model"
import { exchange, type Sending, textUpTo } from "../lib/outbound.ts"
import { correlation, pinned, type Reach, urlProblem } from "./upstream-egress.ts"
import type { UpstreamTool } from "./upstream-wire.ts"

const MAX_UNPICKED = 300

/**
 * A spec bigger than this isn't read (GitHub's is 14 MB): it's read in the workspace's Durable Object,
 * whose isolate has 128 MB, and parsing one takes about three times its size.
 */
const MAX_SPEC_BYTES = 32_000_000

export const MAX_ANSWER_BYTES = 10_000_000

export const MAX_BODY_CHARS = 1_000_000

export const MAX_INPUT_CHARS = 16_000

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

export type Param = typeof Param.Type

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

export type Node = Schema.JsonObject

const EMPTY: Node = {}

export const isNode = (v: Json | undefined): v is Node =>
  v !== undefined &&
  v !== null &&
  !Predicate.isString(v) &&
  !Predicate.isNumber(v) &&
  !Predicate.isBoolean(v) &&
  !Array.isArray(v)

export const node = (v: Json | undefined): Node => (isNode(v) ? v : EMPTY)

export const list = (v: Json | undefined): ReadonlyArray<Json> => (Array.isArray(v) ? v : [])

export const text = (v: Json | undefined): string | undefined =>
  Predicate.isString(v) ? v : undefined

export const short = (s: string, n: number) => {
  const line = s.trim().split("\n")[0] ?? ""

  return line.length > n ? `${line.slice(0, n - 3)}...` : line
}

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

export const tagCounts = (tools: ReadonlyArray<{ readonly tags: ReadonlyArray<string> }>) => {
  const counts = new Map<string, number>()

  for (const t of tools)
    for (const tag of t.tags.length === 0 ? ["(untagged)"] : t.tags)
      counts.set(tag, (counts.get(tag) ?? 0) + 1)

  return [...counts].toSorted((a, b) => b[1] - a[1])
}

export const pick = <T extends { readonly tags: ReadonlyArray<string> }>(
  connection: string,
  tools: ReadonlyArray<T>,
  tags: ReadonlyArray<string> | null,
): Effect.Effect<ReadonlyArray<T>, Refused> => {
  const counts = tagCounts(tools)

  const shown = counts
    .slice(0, 40)
    .map(([tag, n]) => `${tag} (${n})`)
    .join(", ")

  if (tags === null) {
    if (tools.length <= MAX_UNPICKED) return Effect.succeed(tools)

    return Effect.fail(
      new Refused({
        message: `${connection}'s spec has ${tools.length} operations, past the ${MAX_UNPICKED} a workspace takes without picking: pick the tags it needs with tags (bun run workspace connections add ... --tags repos,users), or tags ["*"] for every one. Its tags: ${shown}${counts.length > 40 ? ", ..." : ""}`,
      }),
    )
  }

  if (tags.includes("*")) return Effect.succeed(tools)

  const unknown = tags.filter((t) => !counts.some(([tag]) => tag === t))

  if (unknown.length > 0)
    return Effect.fail(
      new Refused({
        message: `${connection}'s spec has no tag ${unknown.map((t) => `"${t}"`).join(", ")}: its tags are ${shown}`,
      }),
    )

  return Effect.succeed(
    tools.filter(
      (t) =>
        t.tags.some((tag) => tags.includes(tag)) ||
        (t.tags.length === 0 && tags.includes("(untagged)")),
    ),
  )
}

export const baseProblem = (base: string | undefined, reach: Reach) =>
  base === undefined
    ? "the spec names no server (servers, or host and basePath): send the API's base URL as url"
    : urlProblem(base, reach, "connection")
