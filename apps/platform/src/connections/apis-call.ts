import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import { type Json, Refused } from "@openbelt/model"
import { exchange, textUpTo } from "../lib/outbound.ts"
import {
  type ApiAuth,
  type Binding,
  CALL_MS,
  isNode,
  MAX_ANSWER_BYTES,
  MAX_BODY_CHARS,
  node,
  text,
  withToken,
} from "./apis-shared.ts"
import { bearerChallenge } from "./signins/oauth-wire.ts"
import {
  correlation,
  lookedUp,
  pinned,
  type Reach,
  redact,
  urlProblem,
  withoutToken,
} from "../lib/upstream-egress.ts"
import type { ToolResult } from "./upstream-wire.ts"

/** An API call's method and body, filled in by its kind (REST or GraphQL) before it is sent. */
type CallInit = { method?: string; body?: string }

const queryValues = (value: Json): ReadonlyArray<string> =>
  Array.isArray(value)
    ? value.flatMap(queryValues)
    : isNode(value)
      ? [JSON.stringify(value)]
      : [Predicate.isString(value) ? value : JSON.stringify(value)]

const result = (said: string, isError: boolean): ToolResult => ({
  content: [{ type: "text", text: said }],
  isError,
})

const cut = (body: string) =>
  body.length <= MAX_BODY_CHARS
    ? body
    : `${body.slice(0, MAX_BODY_CHARS)}\n... (OpenBelt cut this: the answer was ${body.length} characters; ask for less, a page at a time)`

const REDIRECTS = 3

const closes = (c: string) => ({ "}": "{", ")": "(", "]": "[" })[c]

const selectProblem = (select: string) => {
  const open: Array<string> = []
  let i = 0

  while (i < select.length) {
    const c = select[i] ?? ""

    if (c === "#") {
      while (i < select.length && select[i] !== "\n") i++
    } else if (select.startsWith('"""', i)) {
      const end = select.indexOf('"""', i + 3)

      if (end === -1) return "a block string that never ends"

      i = end + 3
      continue
    } else if (c === '"') {
      i++

      while (i < select.length && select[i] !== '"') {
        if (select[i] === "\n") return "a string that never ends"

        i += select[i] === "\\" ? 2 : 1
      }

      if (i >= select.length) return "a string that never ends"
    } else if (c === "{" || c === "(" || c === "[") open.push(c)
    else if (c === "}" || c === ")" || c === "]") {
      if (open.pop() !== closes(c)) return `a "${c}" that closes nothing it opened`
    }

    i++
  }

  return open.length === 0 ? undefined : `a "${open.at(-1) ?? ""}" it never closes`
}

const selectionOfAsked = (select: string) => {
  const trimmed = select.trim()

  return trimmed.startsWith("{") && trimmed.endsWith("}") ? trimmed.slice(1, -1).trim() : trimmed
}

export const inputProblem = (connection: string, tool: string, binding: Binding, input: Json) => {
  const given = isNode(input) ? input : {}

  const known =
    binding.kind === "http"
      ? [...binding.params.map((p) => p.key), ...(binding.body === null ? [] : ["body"])]
      : [...binding.args.map((a) => a.name), ...(binding.select === "" ? [] : ["select"])]

  const extra = Object.keys(given).filter((k) => !known.includes(k))
  const schema = `connections({ connection: "${connection}", search: "${tool}" }) has its input schema`

  if (extra.length > 0)
    return `${connection}.${tool} takes ${known.length === 0 ? "no input" : known.join(", ")}, not ${extra.join(", ")}${binding.kind === "http" && binding.body !== null ? " (the request body goes in body)" : ""}: ${schema}`

  const needed =
    binding.kind === "http"
      ? binding.required
      : binding.args.filter((a) => a.type.endsWith("!")).map((a) => a.name)

  const missing = needed.filter((k) => given[k] === undefined || given[k] === null)

  if (missing.length > 0) return `${connection}.${tool} needs ${missing.join(", ")}: ${schema}`

  const select = text(given["select"])
  const problem = select === undefined ? undefined : selectProblem(selectionOfAsked(select))

  if (problem !== undefined)
    return `${connection}.${tool}'s select has ${problem}: send the fields to select, like "name capital languages { name }"`

  return undefined
}

/** The token a call sends; a sign-in's can be refreshed, and says which scope is missing. */
type ApiCredential<R> =
  | { readonly kind: "unsigned"; readonly token: string | undefined }
  | {
      readonly kind: "signed_in"
      readonly token: string
      readonly renew: Effect.Effect<string, Refused, R>
      readonly turnedDown: Effect.Effect<void, never, R>
      readonly missingScope: (scope: string) => Refused
    }

const RESERVED_STATIC_HEADERS = new Set(["authorization", "host", "content-type", "content-length"])

export const callApi = Effect.fn("apis.call")(function* <R = never>(
  connection: string,
  tool: string,
  base: string,
  auth: ApiAuth,
  binding: Binding,
  input: Json,
  credential: ApiCredential<R> | undefined,
  reach: Reach,
  defaultHeaders?: Readonly<Record<string, string>>,
) {
  const given = isNode(input) ? input : {}

  const headers = new Headers({
    accept: "application/json",
    "user-agent": "OpenBelt-Connections/1",
    ...(yield* correlation),
  })

  if (defaultHeaders !== undefined)
    for (const [k, v] of Object.entries(defaultHeaders))
      if (!RESERVED_STATIC_HEADERS.has(k.toLowerCase())) headers.set(k, v)

  let url: URL
  let init: CallInit

  if (binding.kind === "http") {
    const path = binding.path.replace(
      /\{(\+?)([^}]+)\}/g,
      (whole, reserved: string, name: string) => {
        const p = binding.params.find((q) => q.in === "path" && q.name === name)
        const v = p === undefined ? undefined : given[p.key]

        if (v === undefined) return whole
        const raw = queryValues(v).join(",")

        return reserved === "+"
          ? raw.split("/").map(encodeURIComponent).join("/")
          : encodeURIComponent(raw)
      },
    )

    url = new URL(`${base.replace(/\/+$/, "")}${path}`)

    for (const p of binding.params) {
      const v = given[p.key]

      if (v === undefined || v === null || p.in === "path") continue

      if (p.in === "query") for (const each of queryValues(v)) url.searchParams.append(p.name, each)
      else headers.set(p.name, queryValues(v).join(","))
    }

    const body = given["body"]

    init = { method: binding.method }

    if (body !== undefined && binding.body !== null) {
      if (binding.body === "json") {
        headers.set("content-type", "application/json")
        init.body = JSON.stringify(body)
      } else if (binding.body === "form") {
        const form = new URLSearchParams()

        for (const [k, v] of Object.entries(node(body)))
          for (const each of queryValues(v)) form.append(k, each)

        headers.set("content-type", "application/x-www-form-urlencoded")
        init.body = form.toString()
      } else init.body = Predicate.isString(body) ? body : JSON.stringify(body)
    }
  } else {
    const used = binding.args.filter((a) => given[a.name] !== undefined)
    const vars = used.map((a) => `$${a.name}: ${a.type}`).join(", ")
    const passed = used.map((a) => `${a.name}: $${a.name}`).join(", ")
    const asked = selectionOfAsked(text(given["select"]) ?? "")
    const select = asked === "" ? selectionOfAsked(binding.select) : asked
    const braced = select === "" ? "" : `{\n${select}\n}`

    url = new URL(base)
    headers.set("content-type", "application/json")
    init = {
      method: "POST",
      body: JSON.stringify({
        query: `${binding.operation} OpenBelt${vars === "" ? "" : `(${vars})`} {\n${binding.field}${passed === "" ? "" : `(${passed})`} ${braced}\n}`,
        operationName: "OpenBelt",
        variables: Object.fromEntries(used.map((a) => [a.name, given[a.name]])),
      }),
    }
  }

  const first = url

  const sendWith = Effect.fnUntraced(function* (token: string | undefined) {
    let at = new URL(first)
    const sent = new Headers(headers)

    withToken(at, sent, auth, token)

    for (let hop = 0; ; hop++) {
      const problem = urlProblem(at.href, reach, "connection") ?? (yield* lookedUp(at.href))

      if (problem !== undefined) return yield* new Refused({ message: `${connection}: ${problem}` })

      const target = at

      const answer = yield* exchange(
        {
          kind: "api",
          url: target.href,
          at: yield* pinned(target.href),
          ...init,
          headers: sent,
          timeoutMs: CALL_MS,
        },
        (got) =>
          Effect.map(textUpTo(got, MAX_ANSWER_BYTES), (body) => ({
            status: got.status,
            body,
            location: got.headers.get("location"),
            createdId: got.headers.get("x-restli-id"),
            retryAfter: got.headers.get("retry-after"),
            challenge: got.headers.get("www-authenticate"),
          })),
      ).pipe(
        Effect.catchTag("OutboundFailed", (failed) =>
          Effect.fail(
            new Refused({
              message:
                failed.reason === "timeout"
                  ? `${connection} didn't answer ${tool} within ${CALL_MS / 1000}s: it may be busy or down; try again later`
                  : `couldn't reach ${connection} at ${target.origin}: it couldn't connect, or the connection broke. If it's down, try again later.`,
            }),
          ),
        ),
      )

      const moved =
        answer.location === null
          ? undefined
          : URL.canParse(answer.location, at.href)
            ? new URL(answer.location, at)
            : undefined

      if (answer.status < 300 || answer.status >= 400 || hop >= REDIRECTS) {
        yield* Effect.logInfo(
          `${connection}.${tool}: ${init.method ?? "GET"} ${at.origin}${at.pathname}${[...at.searchParams.keys()].length === 0 ? "" : `?${[...new Set(at.searchParams.keys())].join("&")}`} answered ${answer.status} (${answer.body === undefined ? `past ${MAX_ANSWER_BYTES} bytes, not read` : `${answer.body.length} bytes`})`,
        )

        return { ...answer, path: at.pathname }
      }

      if (moved === undefined || moved.origin !== at.origin)
        return yield* new Refused({
          message: `${connection} answered ${tool} with a redirect to ${answer.location ?? "nowhere"} (HTTP ${answer.status}), another host, which OpenBelt doesn't follow: an admin sets the API's base URL to it`,
        })

      at = moved
    }
  })

  // A token in the query comes back in what the server says of the request (a redirect's address, an error): none is quoted with it.
  const send = (token: string | undefined) => Effect.mapError(sendWith(token), withoutToken(token))

  let token = credential?.token
  let answer = yield* send(token)

  // A sign-in's token can end before OpenBelt knows (revoked, or the clock): it's refreshed once,
  // and a second 401 means the person connects again.
  if (answer.status === 401 && credential?.kind === "signed_in") {
    yield* Effect.logInfo(`${connection}: it answered 401, so the sign-in is refreshed`)
    token = yield* credential.renew
    answer = yield* send(token)

    if (answer.status === 401) yield* credential.turnedDown
  }

  if (answer.body === undefined)
    return yield* new Refused({
      message: `${connection} answered ${tool} with more than ${MAX_ANSWER_BYTES / 1_000_000} MB, which OpenBelt doesn't read: ask for less (a page size, a narrower query)`,
    })

  const said = redact(redact(answer.body, credential?.token), token)
  const challenge = bearerChallenge(answer.challenge)

  if (
    answer.status === 403 &&
    challenge.error === "insufficient_scope" &&
    challenge.scope !== undefined &&
    credential?.kind === "signed_in"
  )
    return yield* credential.missingScope(challenge.scope)

  if (answer.status === 401)
    return yield* new Refused({
      message: `${connection} refused OpenBelt (HTTP 401) on ${tool}: ${token === undefined ? "it wants a token, and this call had none: set the connection's token (bun run workspace connections token, or Settings, Connections)" : credential?.kind === "signed_in" ? "it didn't accept the sign-in, even refreshed: connect again (the connection's page, or bun run workspace connections connect)" : "it didn't accept the token (it may be wrong or expired): set it again"}. It said: ${said.replace(/\s+/g, " ").slice(0, 300)}`,
    })

  if (answer.status === 429)
    return yield* new Refused({
      message: `${connection} is limiting how often it's called (HTTP 429): nothing changed; try again ${answer.retryAfter === null ? "in a minute" : `after ${answer.retryAfter.slice(0, 40)}`}`,
    })

  if (binding.kind === "graphql") {
    // GraphQL answers 200 with errors: the field's data, or the errors as the tool's failure.
    const parsed = Option.getOrUndefined(
      Schema.decodeUnknownOption(
        Schema.fromJsonString(
          Schema.Struct({
            data: Schema.optionalKey(Schema.NullOr(Schema.Record(Schema.String, Schema.Json))),
            errors: Schema.optionalKey(Schema.Array(Schema.Json)),
          }),
        ),
      )(said),
    )

    if (parsed === undefined)
      return result(`HTTP ${answer.status} from ${connection}, not GraphQL: ${cut(said)}`, true)

    const data = parsed.data?.[binding.field]

    if (parsed.errors !== undefined && parsed.errors.length > 0)
      return result(
        `${connection} answered with errors: ${cut(JSON.stringify(parsed.errors))}${data === undefined || data === null ? "" : `\ndata: ${cut(JSON.stringify(data))}`}`,
        true,
      )

    return result(cut(JSON.stringify(data ?? null)), answer.status >= 400)
  }

  if (answer.status >= 200 && answer.status < 300) {
    if (said !== "") return result(cut(said), false)

    if (answer.createdId !== null || answer.location !== null) {
      const baseMeta = { status: answer.status }
      const withId = answer.createdId === null ? baseMeta : { ...baseMeta, id: answer.createdId }
      const meta = answer.location === null ? withId : { ...withId, location: answer.location }

      return result(JSON.stringify(meta), false)
    }

    return result(`(HTTP ${answer.status}, no body)`, false)
  }

  return result(
    `HTTP ${answer.status} from ${binding.method} ${answer.path}: ${cut(said).slice(0, 4000)}`,
    true,
  )
})
