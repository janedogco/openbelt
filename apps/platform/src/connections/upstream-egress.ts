import { lookup } from "node:dns/promises"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as References from "effect/References"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { Refused } from "@openbelt/model"
import * as Runtime from "@openbelt/runtime"
import { privateAddress } from "@openbelt/runtime/egress"

export const correlation = Effect.map(References.CurrentLogAnnotations, (annotations) =>
  Option.match(Schema.decodeUnknownOption(Schema.String)(annotations["trace"]), {
    onNone: (): Readonly<Record<string, string>> => ({}),
    onSome: (trace) => ({ "x-correlation-id": trace }),
  }),
)

export const redact = (text: string, token: string | undefined) =>
  token === undefined || token.length < 4 ? text : text.replaceAll(token, "***")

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
