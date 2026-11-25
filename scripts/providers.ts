import { existsSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { extname, join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { Effect, Logger, Option, Result, Schema } from "effect"
import {
  applyFixes,
  BEARER,
  callApi,
  readSource,
  tagCounts,
} from "../packages/platform/src/apis.ts"
import type { findIcon } from "../packages/platform/src/connection-icon.ts"
import type { hasBrandMark, hasMark } from "../packages/platform/src/marks.ts"
import { Refused } from "../packages/platform/src/model.ts"
import { textOf } from "../packages/platform/src/upstream.ts"
import { howToRegister } from "../packages/platform/src/oauth-client.ts"
import { discover, discoverApi, type AuthServer } from "../packages/platform/src/oauth-discovery.ts"
import type { Fetcher } from "../packages/platform/src/oauth-wire.ts"
import type { Provider } from "../packages/platform/src/providers.ts"
import type { Sending } from "../packages/platform/src/outbound.ts"

const PROVIDERS = resolve(import.meta.dir, "../packages/platform/providers")

export const ICON_MIME_BY_EXT = new Map<string, string>([
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".webp", "image/webp"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".ico", "image/x-icon"],
])

const ICON_EXT_BY_MIME = new Map<string, string>([
  ["image/svg+xml", ".svg"],
  ["image/png", ".png"],
  ["image/webp", ".webp"],
  ["image/jpeg", ".jpg"],
  ["image/x-icon", ".ico"],
  ["image/vnd.microsoft.icon", ".ico"],
])

export const ICON_UNSAFE_SVG = /<script\b|\bon[a-z]+\s*=|javascript:|<foreignObject\b/i

const RESERVED = new Set(
  "break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with yield let static await".split(
    " ",
  ),
)

const FAMILY = "family.json"

const DEFAULT_CONCURRENCY = 16

const MS_PER_DAY = 86_400_000

const INTAKE_REDIRECT = "https://openbelt.com/_oauth/callback/intake-probe"

const CHANGES =
  /(^|[^a-z])(write|manage|admin|delete|modify|send|compose|full|repo)([^a-z]|$)|^https:\/\/mail\.google\.com\/?$|^https:\/\/www\.googleapis\.com\/auth\/(?!.*\.readonly$)/i

const iconHash = (bytes: Uint8Array) =>
  new Bun.CryptoHasher("sha256").update(bytes).digest("hex").slice(0, 12)

type DiscoveredIcon = {
  readonly file: string
  readonly type: string
  readonly hash: string
}

export const providerFiles = () => {
  const families = readdirSync(PROVIDERS, { withFileTypes: true })
    .flatMap((d) => (d.isDirectory() ? [d.name] : []))
    .toSorted()

  const entries: Array<string> = []
  const icons: Record<string, DiscoveredIcon> = {}

  const iconFiles: Array<{ readonly file: string; readonly type: string; readonly key: string }> =
    []

  const duplicateIcons: Array<string> = []

  for (const family of families) {
    const dir = join(PROVIDERS, family)
    const names = readdirSync(dir).toSorted()
    const byKey = new Map<string, DiscoveredIcon>()

    for (const name of names) {
      const ext = extname(name).toLowerCase()
      const type = ICON_MIME_BY_EXT.get(ext)

      if (type === undefined) continue

      const stem = name.slice(0, -ext.length)

      if (stem !== "icon" && !stem.endsWith(".icon")) continue

      const key = stem === "icon" ? family : `${family}/${stem.slice(0, -".icon".length)}`
      const file = `${family}/${name}`
      const bytes = readFileSync(join(dir, name))
      const found: DiscoveredIcon = { file, type, hash: iconHash(bytes) }

      iconFiles.push({ file, type, key })

      if (byKey.has(key)) duplicateIcons.push(`${file} duplicates ${byKey.get(key)?.file ?? key}`)
      else byKey.set(key, found)
    }

    const familyEntries = names.flatMap((f) =>
      f.endsWith(".json") && f !== FAMILY ? [`${family}/${f.slice(0, -".json".length)}`] : [],
    )

    for (const entryPath of familyEntries) {
      entries.push(entryPath)
      const icon = byKey.get(entryPath) ?? byKey.get(family)

      if (icon !== undefined) icons[entryPath] = icon
    }
  }

  return {
    entries,
    shared: families.filter((family) => existsSync(join(PROVIDERS, family, FAMILY))),
    icons,
    iconFiles,
    duplicateIcons,
  }
}

const importName = (path: string) => {
  const camel = path.replace(/[/-]([a-z0-9])/g, (_, c: string) => c.toUpperCase())

  return RESERVED.has(camel) ? `${camel}Provider` : camel
}

export const indexSource = (files: ReturnType<typeof providerFiles>) => {
  const iconEntries = Object.entries(files.icons).toSorted(([a], [b]) => a.localeCompare(b))

  return `// Every catalog entry, bundled with the Worker, by its path (<family>/<entry>), with what its
// family's family.json says under what it says itself. Written by \`bun run providers index\` from
// the folder: don't edit it (the guard says when it's stale). The format is in README.md;
// src/providers.ts decodes them.
${[
  ...files.shared.map(
    (f) => `import ${importName(`${f}/family`)} from "./${f}/${FAMILY}" with { type: "json" }`,
  ),
  ...files.entries.map((e) => `import ${importName(e)} from "./${e}.json" with { type: "json" }`),
].join("\n")}

export const FILES = {
${files.entries
  .map((e) => {
    const family = e.split("/")[0] ?? ""

    return `  "${e}": ${files.shared.includes(family) ? `{ ...${importName(`${family}/family`)}, ...${importName(e)} }` : importName(e)},`
  })
  .join("\n")}
}

export type ProviderIconMeta = {
  readonly file: string
  readonly type: string
  readonly hash: string
}

export const ICONS = {
${iconEntries
  .map(([entry, meta]) => {
    const one = `  "${entry}": { file: "${meta.file}", type: "${meta.type}", hash: "${meta.hash}" },`

    return one.length <= 100
      ? one
      : `  "${entry}": {\n    file: "${meta.file}",\n    type: "${meta.type}",\n    hash: "${meta.hash}",\n  },`
  })
  .join("\n")}
} as const satisfies Record<string, ProviderIconMeta>
`
}

export const INDEX = join(PROVIDERS, "index.ts")

const TIMEOUT_MS = 15_000

const PROTOCOL = "2025-06-18"

const ToolList = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      result: Schema.Struct({
        tools: Schema.Array(
          Schema.Struct({
            name: Schema.String,
            annotations: Schema.optional(
              Schema.NullOr(Schema.Struct({ readOnlyHint: Schema.optional(Schema.Boolean) })),
            ),
          }),
        ),
      }),
    }),
  ),
)

const DcrRegistered = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      client_id: Schema.String,
      client_secret: Schema.optionalKey(Schema.String),
      token_endpoint_auth_method: Schema.optionalKey(Schema.String),
    }),
  ),
)

const OAuthErrorBody = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      error: Schema.String,
      error_description: Schema.optionalKey(Schema.String),
    }),
  ),
)

const ALLOWLIST_ERRORS = new Set([
  "invalid_redirect_uri",
  "invalid_client_metadata",
  "access_denied",
  "unauthorized_client",
])

type Got = {
  readonly status: number
  readonly text: string
  readonly headers: Headers
}

const get = async (url: string, init: Sending = {}): Promise<Got> => {
  try {
    const r = await fetch(url, {
      method: init.method ?? "GET",
      headers: new Headers(init.headers),
      body: init.body ?? null,
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })

    return { status: r.status, text: await r.text(), headers: r.headers }
  } catch (e) {
    return { status: 0, text: e instanceof Error ? e.message : String(e), headers: new Headers() }
  }
}

type Message = {
  readonly id?: number
  readonly method: string
  readonly params?: Readonly<Record<string, Schema.Json>>
}

const rpc = (url: string, message: Message, session: string | null) => {
  const headers = new Headers({
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": PROTOCOL,
  })

  if (session !== null) headers.set("mcp-session-id", session)

  return get(url, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", ...message }),
  })
}

const payload = (text: string) =>
  text
    .split("\n")
    .flatMap((l) => (l.startsWith("data: ") ? [l.slice("data: ".length)] : []))
    .at(-1) ?? text

const bare = (url: string) => url.replace(/\/+$/, "")

const snippet = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 200)

const ResourceScopes = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      resource: Schema.String,
      scopes_supported: Schema.optional(Schema.Array(Schema.String)),
    }),
  ),
)

const fetcher = (answers: Array<string>): Fetcher => ({
  pageProblem: (url) =>
    URL.canParse(url) && new URL(url).protocol === "https:" ? undefined : "isn't https",
  fetch: (name, url, init) =>
    Effect.flatMap(
      Effect.promise(async () => get(url, init)),
      (got) => {
        if (got.status === 0)
          return Effect.fail(
            new Refused({ message: `${name}: ${url} doesn't answer: ${got.text}` }),
          )

        if (got.status === 200) answers.push(got.text)

        return Effect.succeed(got)
      },
    ),
})

const PUBLIC = { allowLocal: false, host: "openbelt.invalid", baseHost: "", ports: [] }

const SILENT = Logger.layer([])

const runQuiet = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.runPromise(Effect.provide(Effect.result(effect), SILENT))

type ApiOf<P> = P extends { readonly api?: infer A } ? NonNullable<A> : never

type ProbedApi = ApiOf<Provider> & { readonly test?: ApiOf<Provider & { signIn: "none" }>["test"] }

const probeApi = async (p: Provider, api: ProbedApi, drift: Array<string>) => {
  const read = await runQuiet(
    readSource(
      p.id,
      api.kind,
      api.spec ?? null,
      p.url,
      BEARER,
      undefined,
      PUBLIC,
      api.groups ?? null,
    ),
  )

  if (Result.isFailure(read)) {
    drift.push(
      `its ${api.kind === "graphql" ? "schema" : "spec"} doesn't read: ${read.failure.message}`,
    )

    return
  }

  const { tools, unused } = applyFixes(read.success.tools, api.fixes ?? [])

  for (const fix of unused) drift.push(`fixes: it has no tool ${fix.tool} anymore`)

  if (api.test === undefined) return

  const test = tools.find((t) => t.name === api.test?.tool)

  if (test === undefined) {
    drift.push(`test: it has no tool ${api.test.tool}`)

    return
  }

  const called = await runQuiet(
    callApi(
      p.id,
      test.name,
      p.url,
      read.success.auth ?? BEARER,
      test.binding,
      api.test.input,
      undefined,
      PUBLIC,
    ),
  )

  if (Result.isFailure(called))
    drift.push(`test: ${test.name} was refused: ${called.failure.message}`)
  else if (called.success.isError === true || !textOf(called.success).includes(api.test.expect))
    drift.push(
      `test: ${test.name}'s answer doesn't have "${api.test.expect}": ${snippet(textOf(called.success))}`,
    )
}

const probe = async (p: Provider): Promise<ReadonlyArray<string>> => {
  const drift: Array<string> = []

  const docs = await get(p.docs)

  if (docs.status === 0 || docs.status >= 400)
    drift.push(`its docs link answers ${docs.status === 0 ? docs.text : docs.status}`)

  if (p.signIn === "none" && p.api !== undefined) {
    await probeApi(p, p.api, drift)

    return drift
  }

  // An API people sign in to: its spec reads, and its issuer (where it signs in, as its own
  // metadata says, else as the file says) answers metadata.
  if (p.signIn === "oauth" && p.api !== undefined) {
    await probeApi(p, p.api, drift)

    const at = await runQuiet(discoverApi(fetcher([]), p.id, p.url, p.issuer))

    if (Result.isFailure(at)) drift.push(at.failure.message)
    else if (Option.isNone(at.success)) drift.push(`it names nowhere to sign in`)
    else if (bare(at.success.value.server.issuer) !== bare(p.issuer))
      drift.push(`it signs in at ${at.success.value.server.issuer} now, not ${p.issuer}`)

    return drift
  }

  const answers: Array<string> = []
  const found = await runQuiet(discover(fetcher(answers), p.id, p.url))

  if (Result.isFailure(found)) return [...drift, found.failure.message]

  if (p.signIn !== "oauth") {
    if (Option.isSome(found.success))
      drift.push(
        `it now signs in with OAuth at ${found.success.value.server.issuer}: it isn't "signIn": "${p.signIn}"`,
      )
    else {
      const init = await initialize(p.url)

      if (init.status === 0) drift.push(`its MCP URL doesn't answer: ${init.text}`)
      else if (p.signIn === "token" && init.status !== 401)
        drift.push(`initialize without a token answers ${init.status}, not 401`)
      else if (p.signIn === "none" && init.status === 401)
        drift.push(`it now asks for a sign-in (401): it isn't "signIn": "none"`)
      else if (p.signIn === "none" && init.status !== 200)
        drift.push(`initialize answers ${init.status}, not 200`)
      else if (p.signIn === "none") await toolDrift(p, init, drift)
    }

    return drift
  }

  if (Option.isNone(found.success))
    return [
      ...drift,
      "it doesn't sign in with OAuth anymore: no Bearer challenge, no protected resource metadata",
    ]

  const { server, resource } = found.success.value

  if (bare(server.issuer) !== bare(p.issuer))
    drift.push(`its authorization server is now ${server.issuer}, not ${p.issuer}`)

  const unreachable = howToRegister(server, false)
  const reachable = howToRegister(server, true)
  const kind = unreachable === "admin" && reachable === "cimd" ? "cimd" : unreachable

  const registrationOk =
    kind === p.registration.kind || (p.registration.kind === "cimd" && reachable === "cimd")

  if (!registrationOk)
    drift.push(
      kind === "admin"
        ? `no longer advertises dynamic registration (no registration_endpoint) or client metadata documents: "registration" is admin`
        : p.registration.kind === "admin"
          ? `now takes ${kind === "dcr" ? "dynamic registration" : "a client metadata document"}: "registration" could be ${kind}`
          : `"registration" is ${kind} now (registration_endpoint ${server.registration_endpoint === undefined ? "gone" : "advertised"}, client metadata documents ${server.client_id_metadata_document_supported === true ? "taken" : "not taken"})`,
    )

  const listed = answers.flatMap((text) =>
    Option.match(ResourceScopes(text), {
      onNone: () => [],
      onSome: (r) => (bare(r.resource) === bare(resource) ? (r.scopes_supported ?? []) : []),
    }),
  )

  const offered = [...new Set([...listed, ...(server.scopes_supported ?? [])])]

  if (offered.length > 0)
    for (const scope of p.scopes.filter((s) => !offered.includes(s)))
      drift.push(
        `no longer offers the scope ${scope} (it offers ${offered.slice(0, 6).join(" ")}${offered.length > 6 ? " ..." : ""})`,
      )

  const auth = p.quirks?.clientAuth
  const methods = server.token_endpoint_auth_methods_supported

  if (auth !== undefined && methods !== undefined && !methods.includes(auth))
    drift.push(`its quirks say ${auth}, but it lists ${methods.join(", ")}`)

  return drift
}

const initialize = (url: string) =>
  rpc(
    url,
    {
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: PROTOCOL,
        capabilities: {},
        clientInfo: { name: "openbelt-providers-probe", version: "0" },
      },
    },
    null,
  )

const listMcpTools = async (url: string, init: Got) => {
  const session = init.headers.get("mcp-session-id")

  await rpc(url, { method: "notifications/initialized" }, session)

  return ToolList(payload((await rpc(url, { id: 2, method: "tools/list" }, session)).text))
}

const toolDrift = async (p: Provider, init: Got, drift: Array<string>) => {
  const marked = p.readOnlyTools ?? []

  if (marked.length === 0) return

  const listed = await listMcpTools(p.url, init)

  if (Option.isNone(listed)) {
    drift.push("tools/list didn't answer a tool list")

    return
  }

  const tools = new Map(listed.value.result.tools.map((t) => [t.name, t]))

  for (const name of marked) {
    const tool = tools.get(name)

    if (tool === undefined) drift.push(`readOnlyTools: it lists no tool ${name} anymore`)
    else if (tool.annotations?.readOnlyHint === true)
      drift.push(`readOnlyTools: it marks ${name} readOnlyHint itself now, so the entry can go`)
  }
}

const stampProbed = (path: string, day: string) => {
  const own = join(PROVIDERS, `${path}.json`)
  const shared = join(PROVIDERS, path.split("/")[0] ?? "", FAMILY)
  const file = readFileSync(own, "utf8").includes('"probed"') ? own : shared

  writeFileSync(
    file,
    readFileSync(file, "utf8").replace(/"probed": "\d{4}-\d{2}-\d{2}"/, `"probed": "${day}"`),
  )
}

const mapConcurrent = async <T, U>(
  items: ReadonlyArray<T>,
  concurrency: number,
  work: (item: T) => Promise<U>,
): Promise<Array<U>> => {
  const out: Array<U> = []
  let next = 0

  const step = async (): Promise<void> => {
    const i = next

    if (i >= items.length) return

    next += 1
    const item = items[i]

    if (item === undefined) return

    out[i] = await work(item)

    return step()
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => step()))

  return out
}

const ageDays = (day: string, today: string) => {
  const nowMs = Date.parse(`${today}T00:00:00Z`)
  const probedMs = Date.parse(`${day}T00:00:00Z`)

  if (Number.isNaN(nowMs) || Number.isNaN(probedMs)) return 0

  return Math.max(0, Math.floor((nowMs - probedMs) / MS_PER_DAY))
}

const parsePositiveInt = (raw: string, flag: string) => {
  if (!/^\d+$/.test(raw)) {
    console.error(`providers: --${flag} must be a positive integer, got "${raw}"`)

    return undefined
  }

  const value = Number(raw)

  if (!Number.isSafeInteger(value) || value < 1) {
    console.error(`providers: --${flag} must be a positive integer, got "${raw}"`)

    return undefined
  }

  return value
}

const parseNonNegativeInt = (raw: string, flag: string) => {
  if (!/^\d+$/.test(raw)) {
    console.error(`providers: --${flag} must be a non-negative integer, got "${raw}"`)

    return undefined
  }

  const value = Number(raw)

  return Number.isSafeInteger(value) ? value : undefined
}

type Shard = { readonly index: number; readonly total: number }

const parseShard = (raw: string): Shard | undefined => {
  const match = /^(\d+)\/(\d+)$/.exec(raw)

  if (match === null) {
    console.error(`providers: --shard must be I/N (1-indexed, e.g. 1/4), got "${raw}"`)

    return undefined
  }

  const index = Number(match[1])
  const total = Number(match[2])

  if (
    !Number.isSafeInteger(index) ||
    !Number.isSafeInteger(total) ||
    total < 1 ||
    index < 1 ||
    index > total
  ) {
    console.error(`providers: --shard ${raw} is out of range (require 1 <= I <= N)`)

    return undefined
  }

  return { index, total }
}

const shardSlice = <T>(items: ReadonlyArray<T>, shard: Shard) => {
  const start = Math.floor(((shard.index - 1) * items.length) / shard.total)
  const end = Math.floor((shard.index * items.length) / shard.total)

  return items.slice(start, end)
}

type DcrCheck = {
  readonly verdict: "open-dcr" | "allowlist-dcr" | "dcr-refused" | "dcr-error"
  readonly status: number
  readonly detail: string
  readonly authMethod: string | undefined
  readonly hasSecret: boolean
}

const testDcr = async (endpoint: string): Promise<DcrCheck> => {
  const res = await get(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({
      client_name: "OpenBelt (intake-probe)",
      client_uri: "https://openbelt.com",
      redirect_uris: [INTAKE_REDIRECT],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  })

  if (res.status === 0)
    return {
      verdict: "dcr-error",
      status: 0,
      detail: res.text,
      authMethod: undefined,
      hasSecret: false,
    }

  if (res.status >= 200 && res.status < 300) {
    const reg = DcrRegistered(res.text)

    if (Option.isSome(reg))
      return {
        verdict: "open-dcr",
        status: res.status,
        detail: `HTTP ${res.status} (client_id issued, auth=${reg.value.token_endpoint_auth_method ?? "none"}${reg.value.client_secret === undefined ? "" : ", secret"})`,
        authMethod: reg.value.token_endpoint_auth_method ?? "none",
        hasSecret: reg.value.client_secret !== undefined,
      }

    return {
      verdict: "dcr-refused",
      status: res.status,
      detail: `HTTP ${res.status} without client_id: ${snippet(res.text)}`,
      authMethod: undefined,
      hasSecret: false,
    }
  }

  const parsed = OAuthErrorBody(res.text)

  const summary = Option.isSome(parsed)
    ? `${parsed.value.error}${parsed.value.error_description === undefined ? "" : `: ${parsed.value.error_description}`}`
    : snippet(res.text)

  if (
    res.status === 400 ||
    res.status === 401 ||
    res.status === 403 ||
    (res.status >= 400 &&
      res.status < 500 &&
      Option.isSome(parsed) &&
      ALLOWLIST_ERRORS.has(parsed.value.error))
  )
    return {
      verdict: "allowlist-dcr",
      status: res.status,
      detail: `HTTP ${res.status} (${summary})`,
      authMethod: undefined,
      hasSecret: false,
    }

  if (res.status === 429 || res.status >= 500)
    return {
      verdict: "dcr-error",
      status: res.status,
      detail: `HTTP ${res.status} (${summary})`,
      authMethod: undefined,
      hasSecret: false,
    }

  return {
    verdict: "dcr-refused",
    status: res.status,
    detail: `HTTP ${res.status} (${summary})`,
    authMethod: undefined,
    hasSecret: false,
  }
}

const HOST_PREFIXES = new Set(["mcp", "api", "www", "docs", "app", "oauth", "auth", "remote"])

const slugify = (raw: string) => {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30)

  return /^[a-z]/.test(cleaned) ? cleaned : `p-${cleaned || "provider"}`.slice(0, 30)
}

const guessId = (url: string) => {
  const labels = new URL(url).hostname.toLowerCase().split(".")
  const body = labels.length > 1 ? labels.slice(0, -1) : labels
  const picked = body.find((l) => !HOST_PREFIXES.has(l)) ?? body[0] ?? "provider"

  return slugify(picked)
}

const titleCase = (slug: string) =>
  slug
    .split("-")
    .map((part) => (part.length === 0 ? "" : `${part[0]?.toUpperCase() ?? ""}${part.slice(1)}`))
    .join(" ")

type RegistrationVerdict = {
  readonly verdict:
    | "open-dcr"
    | "cimd"
    | "allowlist-dcr"
    | "admin"
    | "dcr-untested"
    | "dcr-refused"
    | "dcr-error"
  readonly summary: string
  readonly registration:
    | { readonly kind: "dcr" }
    | { readonly kind: "cimd" }
    | { readonly kind: "admin"; readonly registerAt: string }
  readonly cimdSupported: boolean
  readonly dcrEndpoint: string | undefined
  readonly dcrCheck: DcrCheck | undefined
}

const assessRegistration = async (
  server: AuthServer,
  checkDcr: boolean,
): Promise<RegistrationVerdict> => {
  const cimdSupported = server.client_id_metadata_document_supported === true
  const dcrEndpoint = server.registration_endpoint

  const dcrCheck = dcrEndpoint !== undefined && checkDcr ? await testDcr(dcrEndpoint) : undefined

  if (dcrCheck?.verdict === "open-dcr")
    return {
      verdict: "open-dcr",
      summary: cimdSupported
        ? `open-dcr (${dcrCheck.detail}); also advertises cimd`
        : `open-dcr (${dcrCheck.detail})`,
      registration: { kind: "dcr" },
      cimdSupported,
      dcrEndpoint,
      dcrCheck,
    }

  if (cimdSupported) {
    const dcrNote =
      dcrCheck === undefined
        ? dcrEndpoint === undefined
          ? "no registration_endpoint"
          : "registration_endpoint present (untested)"
        : `registration_endpoint is ${dcrCheck.verdict}: ${dcrCheck.detail} (bypassed by cimd)`

    return {
      verdict: "cimd",
      summary: `cimd (${dcrNote})`,
      registration: { kind: "cimd" },
      cimdSupported,
      dcrEndpoint,
      dcrCheck,
    }
  }

  if (dcrCheck?.verdict === "allowlist-dcr")
    return {
      verdict: "allowlist-dcr",
      summary: `allowlist-dcr (${dcrCheck.detail}); no cimd fallback, needs admin OAuth app or skip`,
      registration: { kind: "admin", registerAt: "https://TODO-register-oauth-app" },
      cimdSupported,
      dcrEndpoint,
      dcrCheck,
    }

  if (dcrEndpoint !== undefined && dcrCheck === undefined)
    return {
      verdict: "dcr-untested",
      summary: "dcr (untested: re-run without --no-check-dcr to detect allowlist-dcr)",
      registration: { kind: "dcr" },
      cimdSupported,
      dcrEndpoint,
      dcrCheck,
    }

  if (dcrCheck !== undefined)
    return {
      verdict: dcrCheck.verdict,
      summary: `${dcrCheck.verdict} (${dcrCheck.detail}); no cimd fallback`,
      registration: { kind: "admin", registerAt: "https://TODO-register-oauth-app" },
      cimdSupported,
      dcrEndpoint,
      dcrCheck,
    }

  return {
    verdict: "admin",
    summary: "admin (no registration_endpoint and no cimd)",
    registration: { kind: "admin", registerAt: "https://TODO-register-oauth-app" },
    cimdSupported,
    dcrEndpoint,
    dcrCheck,
  }
}

type IntakeOptions = {
  readonly url: string
  readonly docs: string | undefined
  readonly name: string | undefined
  readonly about: string | undefined
  readonly kind: "mcp" | "openapi" | "graphql"
  readonly spec: string | undefined
  readonly issuer: string | undefined
  readonly checkDcr: boolean
  readonly json: boolean
  readonly existingId: string | undefined
}

const runIntake = async (opts: IntakeOptions) => {
  const today = new Date().toISOString().slice(0, 10)
  const id = opts.name === undefined ? guessId(opts.url) : slugify(opts.name)
  const displayName = opts.name ?? titleCase(id)
  const about = opts.about ?? "TODO: short description (max 60 chars)"
  const docsUrl = opts.docs ?? "https://TODO-docs-url"

  const notes: Array<string> = []

  if (opts.existingId !== undefined)
    notes.push(`already in catalog as "${opts.existingId}" (same URL)`)

  let docsStatus:
    | { readonly ok: boolean; readonly status: number; readonly detail: string }
    | undefined

  if (opts.docs !== undefined) {
    const res = await get(opts.docs)
    const location = res.headers.get("location")
    const ok = res.status > 0 && res.status < 400

    const detail =
      res.status === 0
        ? res.text
        : location === null
          ? `HTTP ${res.status}`
          : `HTTP ${res.status} -> ${location}`

    docsStatus = { ok, status: res.status, detail }
  }

  if (opts.kind !== "mcp") {
    const read = await runQuiet(
      readSource(id, opts.kind, opts.spec ?? null, opts.url, BEARER, undefined, PUBLIC, null),
    )

    const apiSummary = Result.isFailure(read)
      ? { ok: false as const, error: read.failure.message }
      : {
          ok: true as const,
          title: read.success.title,
          base: read.success.base ?? opts.url,
          toolCount: read.success.tools.length,
          readOnlyCount: read.success.tools.filter((t) => t.readOnly).length,
          topTags: tagCounts(read.success.tools).slice(0, 8),
          sampleTools: read.success.tools.slice(0, 10).map((t) => t.name),
        }

    const oauth = await runQuiet(discoverApi(fetcher([]), id, opts.url, opts.issuer))

    let oauthInfo:
      | {
          readonly issuer: string
          readonly pkceS256: boolean
          readonly pkceMethods: string
          readonly registration: RegistrationVerdict
          readonly scopes: ReadonlyArray<string>
          readonly authMethods: ReadonlyArray<string> | undefined
        }
      | undefined

    if (Result.isFailure(oauth)) {
      notes.push(`OAuth discovery failed: ${oauth.failure.message}`)
    } else if (Option.isSome(oauth.success)) {
      const { server, offered } = oauth.success.value
      const methods = server.code_challenge_methods_supported
      const pkceS256 = (methods ?? ["S256"]).includes("S256")
      const reg = await assessRegistration(server, opts.checkDcr)

      oauthInfo = {
        issuer: server.issuer,
        pkceS256,
        pkceMethods: methods === undefined ? "implicit (S256 default)" : methods.join(", "),
        registration: reg,
        scopes: offered,
        authMethods: server.token_endpoint_auth_methods_supported,
      }
    }

    const apiBase = { kind: opts.kind }
    const apiWithSpec = opts.spec === undefined ? apiBase : { ...apiBase, spec: opts.spec }

    const apiBlock = opts.kind === "graphql" ? { ...apiWithSpec, groups: ["query"] } : apiWithSpec

    const skeleton =
      oauthInfo === undefined
        ? {
            id,
            name: displayName,
            about,
            url: opts.url,
            docs: docsUrl,
            signIn: "none" as const,
            level: "read" as const,
            api: {
              ...apiBlock,
              test: {
                tool:
                  apiSummary.ok && apiSummary.sampleTools[0] !== undefined
                    ? apiSummary.sampleTools[0]
                    : "TODO_tool_name",
                input: {},
                expect: "TODO_expected_substring",
              },
            },
            probed: today,
          }
        : {
            id,
            name: displayName,
            about,
            url: opts.url,
            docs: docsUrl,
            signIn: "oauth" as const,
            issuer: oauthInfo.issuer,
            registration: oauthInfo.registration.registration,
            scopes: oauthInfo.scopes.slice(0, 5),
            credential: "person" as const,
            level: oauthInfo.scopes.some((s) => CHANGES.test(s))
              ? ("all" as const)
              : ("read" as const),
            api: apiBlock,
            probed: today,
          }

    if (opts.json) {
      console.log(
        JSON.stringify(
          {
            url: opts.url,
            kind: opts.kind,
            docs: docsStatus ?? null,
            api: apiSummary,
            oauth: oauthInfo ?? null,
            notes,
            skeleton,
          },
          null,
          2,
        ),
      )

      return apiSummary.ok ? 0 : 1
    }

    console.log(`Intake (${opts.kind}): ${opts.url}`)

    if (docsStatus !== undefined)
      console.log(`  docs: ${docsStatus.ok ? "ok" : "FAIL"} (${docsStatus.detail})`)

    if (!apiSummary.ok) {
      console.log(`  spec/schema: FAIL (${apiSummary.error})`)
    } else {
      console.log(
        `  spec/schema: ok (${apiSummary.toolCount} tools, ${apiSummary.readOnlyCount} read-only; title "${apiSummary.title}")`,
      )

      if (apiSummary.topTags.length > 0)
        console.log(
          `  groups: ${apiSummary.topTags.map(([tag, count]) => `${tag}(${count})`).join(", ")}`,
        )

      if (apiSummary.sampleTools.length > 0)
        console.log(`  sample tools: ${apiSummary.sampleTools.join(", ")}`)
    }

    if (oauthInfo !== undefined) {
      console.log(`  signIn: oauth (issuer ${oauthInfo.issuer})`)
      console.log(`  pkce S256: ${oauthInfo.pkceS256 ? "yes" : "NO"} (${oauthInfo.pkceMethods})`)
      console.log(`  registration: ${oauthInfo.registration.summary}`)
    } else {
      console.log(`  signIn: none (pass --issuer <url> if this API uses OAuth)`)
    }

    for (const note of notes) console.log(`  note: ${note}`)

    console.log("\nSkeleton JSON:")
    console.log(JSON.stringify(skeleton, null, 2))

    return apiSummary.ok ? 0 : 1
  }

  // Default: MCP intake
  const answers: Array<string> = []
  const found = await runQuiet(discover(fetcher(answers), id, opts.url))

  if (Result.isFailure(found)) {
    if (opts.json) {
      console.log(
        JSON.stringify(
          {
            url: opts.url,
            kind: "mcp",
            docs: docsStatus ?? null,
            ok: false,
            error: found.failure.message,
            notes,
          },
          null,
          2,
        ),
      )
    } else {
      console.log(`Intake (mcp): ${opts.url}`)

      if (docsStatus !== undefined)
        console.log(`  docs: ${docsStatus.ok ? "ok" : "FAIL"} (${docsStatus.detail})`)

      console.log(`  discovery: FAIL (${found.failure.message})`)

      for (const note of notes) console.log(`  note: ${note}`)
    }

    return 1
  }

  if (Option.isSome(found.success)) {
    const { server, resource, scopes, offered } = found.success.value
    const methods = server.code_challenge_methods_supported
    const pkceS256 = (methods ?? ["S256"]).includes("S256")
    const pkceMethods = methods === undefined ? "implicit (S256 default)" : methods.join(", ")
    const reg = await assessRegistration(server, opts.checkDcr)
    const writeScopes = scopes.filter((s) => CHANGES.test(s))
    const level = writeScopes.length > 0 ? "all" : "read"

    if (writeScopes.length > 0)
      notes.push(
        `default scopes include write-looking scope(s) (${writeScopes.join(", ")}): pick read-only scopes or keep "level": "all"`,
      )

    const skeleton = {
      id,
      name: displayName,
      about,
      url: opts.url,
      docs: docsUrl,
      signIn: "oauth",
      issuer: server.issuer,
      registration: reg.registration,
      scopes: [...scopes],
      credential: "person",
      level,
      probed: today,
    }

    if (opts.json) {
      console.log(
        JSON.stringify(
          {
            url: opts.url,
            kind: "mcp",
            signIn: "oauth",
            docs: docsStatus ?? null,
            issuer: server.issuer,
            resource,
            pkceS256,
            pkceMethods,
            verdict: reg.verdict,
            registration: reg,
            scopes,
            offeredScopes: offered,
            authMethods: server.token_endpoint_auth_methods_supported ?? null,
            notes,
            skeleton,
          },
          null,
          2,
        ),
      )

      return 0
    }

    console.log(`Intake (mcp): ${opts.url}`)

    if (docsStatus !== undefined)
      console.log(`  docs: ${docsStatus.ok ? "ok" : "FAIL"} (${docsStatus.detail})`)

    console.log(`  signIn: oauth`)
    console.log(`  issuer: ${server.issuer}`)
    console.log(`  resource: ${resource}`)
    console.log(`  pkce S256: ${pkceS256 ? "yes" : "NO"} (${pkceMethods})`)
    console.log(`  cimd advertised: ${reg.cimdSupported ? "yes" : "no"}`)
    console.log(`  dcr endpoint: ${reg.dcrEndpoint ?? "none"}`)

    if (reg.dcrCheck !== undefined)
      console.log(`  dcr probe: ${reg.dcrCheck.verdict} - ${reg.dcrCheck.detail}`)

    console.log(`  verdict: ${reg.summary}`)
    console.log(`  scopes (narrowed): ${scopes.length === 0 ? "[]" : scopes.join(" ")}`)

    if (offered.length > 0)
      console.log(
        `  scopes (offered, ${offered.length}): ${offered.slice(0, 10).join(" ")}${offered.length > 10 ? " ..." : ""}`,
      )

    if (server.token_endpoint_auth_methods_supported !== undefined)
      console.log(
        `  token auth methods: ${server.token_endpoint_auth_methods_supported.join(", ")}`,
      )

    for (const note of notes) console.log(`  note: ${note}`)

    console.log("\nSkeleton JSON:")
    console.log(JSON.stringify(skeleton, null, 2))

    return 0
  }

  // Not OAuth: try MCP initialize directly
  const init = await initialize(opts.url)

  if (init.status === 0) {
    if (opts.json) {
      console.log(
        JSON.stringify(
          {
            url: opts.url,
            kind: "mcp",
            docs: docsStatus ?? null,
            ok: false,
            error: `initialize failed: ${init.text}`,
            notes,
          },
          null,
          2,
        ),
      )
    } else {
      console.log(`Intake (mcp): ${opts.url}`)
      console.log(`  initialize: FAIL (${init.text})`)
    }

    return 1
  }

  if (init.status === 401) {
    const challenge = init.headers.get("www-authenticate")

    const skeleton = {
      id,
      name: displayName,
      about,
      url: opts.url,
      docs: docsUrl,
      signIn: "token",
      credential: "person",
      tokenAt: "https://TODO-token-page",
      level: "read",
      probed: today,
    }

    if (opts.json) {
      console.log(
        JSON.stringify(
          {
            url: opts.url,
            kind: "mcp",
            signIn: "token",
            docs: docsStatus ?? null,
            initializeStatus: init.status,
            wwwAuthenticate: challenge,
            notes,
            skeleton,
          },
          null,
          2,
        ),
      )

      return 0
    }

    console.log(`Intake (mcp): ${opts.url}`)

    if (docsStatus !== undefined)
      console.log(`  docs: ${docsStatus.ok ? "ok" : "FAIL"} (${docsStatus.detail})`)

    console.log(`  signIn: token (HTTP 401 without OAuth metadata)`)

    if (challenge !== null) console.log(`  www-authenticate: ${challenge}`)

    for (const note of notes) console.log(`  note: ${note}`)

    console.log("\nSkeleton JSON:")
    console.log(JSON.stringify(skeleton, null, 2))

    return 0
  }

  if (init.status !== 200) {
    if (opts.json) {
      console.log(
        JSON.stringify(
          {
            url: opts.url,
            kind: "mcp",
            docs: docsStatus ?? null,
            ok: false,
            initializeStatus: init.status,
            body: snippet(init.text),
            notes,
          },
          null,
          2,
        ),
      )
    } else {
      console.log(`Intake (mcp): ${opts.url}`)

      if (docsStatus !== undefined)
        console.log(`  docs: ${docsStatus.ok ? "ok" : "FAIL"} (${docsStatus.detail})`)

      console.log(`  initialize: FAIL (HTTP ${init.status}: ${snippet(init.text)})`)

      for (const note of notes) console.log(`  note: ${note}`)
    }

    return 1
  }

  const listed = await listMcpTools(opts.url, init)
  const tools = Option.isSome(listed) ? listed.value.result.tools : undefined

  const markedReadOnly = tools?.flatMap((t) =>
    t.annotations?.readOnlyHint === true ? [t.name] : [],
  )

  const missingReadOnlyHint = tools?.flatMap((t) =>
    t.annotations?.readOnlyHint === true ? [] : [t.name],
  )

  if (tools === undefined) notes.push("tools/list did not return a parseable MCP tool list")
  else if (missingReadOnlyHint !== undefined && missingReadOnlyHint.length > 0)
    notes.push(
      `${missingReadOnlyHint.length} tool(s) lack readOnlyHint: true; review readOnlyTools in skeleton and remove any write tools`,
    )

  const baseSkeleton = {
    id,
    name: displayName,
    about,
    url: opts.url,
    docs: docsUrl,
    signIn: "none" as const,
    level: "read" as const,
    probed: today,
  }

  const skeleton =
    missingReadOnlyHint !== undefined && missingReadOnlyHint.length > 0
      ? { ...baseSkeleton, readOnlyTools: missingReadOnlyHint }
      : baseSkeleton

  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          url: opts.url,
          kind: "mcp",
          signIn: "none",
          docs: docsStatus ?? null,
          initializeStatus: init.status,
          toolCount: tools?.length ?? null,
          readOnlyHintCount: markedReadOnly?.length ?? null,
          missingReadOnlyHint: missingReadOnlyHint ?? null,
          notes,
          skeleton,
        },
        null,
        2,
      ),
    )

    return 0
  }

  console.log(`Intake (mcp): ${opts.url}`)

  if (docsStatus !== undefined)
    console.log(`  docs: ${docsStatus.ok ? "ok" : "FAIL"} (${docsStatus.detail})`)

  console.log(`  signIn: none (initialize HTTP 200)`)

  if (tools !== undefined) {
    console.log(
      `  tools: ${tools.length} total (${markedReadOnly?.length ?? 0} with readOnlyHint: true, ${missingReadOnlyHint?.length ?? 0} without)`,
    )

    if (missingReadOnlyHint !== undefined && missingReadOnlyHint.length > 0)
      console.log(`  missing readOnlyHint: ${missingReadOnlyHint.join(", ")}`)
  }

  for (const note of notes) console.log(`  note: ${note}`)

  console.log("\nSkeleton JSON:")
  console.log(JSON.stringify(skeleton, null, 2))

  return 0
}

const iconWidth = (type: string, bytes: Uint8Array) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

  if (type === "image/svg+xml") return Number.POSITIVE_INFINITY

  if (type === "image/png" && bytes.length >= 24) return view.getUint32(16)

  if (type === "image/gif" && bytes.length >= 8) return view.getUint16(6, true)

  if (type === "image/x-icon" || type === "image/vnd.microsoft.icon")
    return Math.max(
      0,
      ...Array.from({ length: bytes.length >= 6 ? view.getUint16(4, true) : 0 }, (_, i) =>
        6 + i * 16 < bytes.length ? bytes[6 + i * 16] || 256 : 0,
      ),
    )

  return 32
}

const safeCatalogIcon = (
  type: string,
  bytes: Uint8Array,
  checkIcon: (type: string, bytes: Uint8Array) => string | undefined,
) => {
  if (checkIcon(type, bytes) !== undefined) return false

  if (type === "image/svg+xml") return !ICON_UNSAFE_SVG.test(new TextDecoder().decode(bytes))

  return true
}

const GENERIC_DOCS_HOSTS = new Set(["github.com", "gitlab.com", "npmjs.com", "www.npmjs.com"])

const fetchCatalogIcon = async (
  p: Provider,
  find: typeof findIcon,
  checkIcon: (type: string, bytes: Uint8Array) => string | undefined,
) => {
  const urlHost = new URL(p.url).hostname.toLowerCase()
  const docsHost = new URL(p.docs).hostname.toLowerCase()

  const sources =
    docsHost === urlHost || (GENERIC_DOCS_HOSTS.has(docsHost) && !GENERIC_DOCS_HOSTS.has(urlHost))
      ? [p.url]
      : [p.url, p.docs]

  const candidates = await Promise.all(
    sources.map(async (sourceUrl) => {
      const got = await runQuiet(find(sourceUrl, PUBLIC))

      if (Result.isFailure(got) || got.success === undefined) return undefined

      const icon = got.success

      if (!safeCatalogIcon(icon.type, icon.bytes, checkIcon)) return undefined

      return {
        type: icon.type,
        bytes: icon.bytes,
        from: icon.from,
        width: iconWidth(icon.type, icon.bytes),
      }
    }),
  )

  return candidates
    .filter((c) => c !== undefined)
    .reduce<(typeof candidates)[number]>(
      (best, cur) => (best === undefined || cur.width > best.width ? cur : best),
      undefined,
    )
}

const writeProviderIcon = (
  entryPath: string,
  perEntry: boolean,
  type: string,
  bytes: Uint8Array,
) => {
  const ext = ICON_EXT_BY_MIME.get(type)

  if (ext === undefined) return undefined

  const [family = "", entry = ""] = entryPath.split("/")
  const dir = join(PROVIDERS, family)
  const stem = perEntry ? `${entry}.icon` : "icon"

  for (const oldExt of ICON_MIME_BY_EXT.keys()) {
    const oldPath = join(dir, `${stem}${oldExt}`)

    if (existsSync(oldPath)) unlinkSync(oldPath)
  }

  const target = join(dir, `${stem}${ext}`)

  writeFileSync(target, bytes)

  return `${family}/${stem}${ext}`
}

const printStats = (
  catalog: ReadonlyArray<Provider>,
  asJson: boolean,
  marks: {
    readonly hasBrandMark: typeof hasBrandMark
    readonly hasMark: typeof hasMark
  },
) => {
  const today = new Date().toISOString().slice(0, 10)
  const files = providerFiles()
  const families = new Set(files.entries.map((e) => e.split("/")[0] ?? ""))

  const signIn = {
    none: 0,
    "oauth:dcr": 0,
    "oauth:cimd": 0,
    "oauth:admin": 0,
    token: 0,
  }

  const kinds = { mcp: 0, openapi: 0, graphql: 0 }
  const staleness = { fresh7d: 0, within30d: 0, over30d: 0 }
  const missingIds: Array<string> = []
  const icons = { brandMarks: 0, bundledFiles: 0, missing: 0, missingIds }

  let oldest: string | undefined
  let newest: string | undefined

  for (const p of catalog) {
    if (p.signIn === "none") signIn.none += 1
    else if (p.signIn === "token") signIn.token += 1
    else if (p.registration.kind === "dcr") signIn["oauth:dcr"] += 1
    else if (p.registration.kind === "cimd") signIn["oauth:cimd"] += 1
    else signIn["oauth:admin"] += 1

    if (p.signIn === "token" || p.api === undefined) kinds.mcp += 1
    else if (p.api.kind === "openapi") kinds.openapi += 1
    else kinds.graphql += 1

    const view = { connection: p.id, provider: p.id }

    if (marks.hasBrandMark(view, p.name)) icons.brandMarks += 1
    else if (marks.hasMark(view, p.name)) icons.bundledFiles += 1
    else {
      icons.missing += 1
      icons.missingIds.push(p.id)
    }

    const age = ageDays(p.probed, today)

    if (age <= 7) staleness.fresh7d += 1
    else if (age <= 30) staleness.within30d += 1
    else staleness.over30d += 1

    if (oldest === undefined || p.probed < oldest) oldest = p.probed

    if (newest === undefined || p.probed > newest) newest = p.probed
  }

  const indexBytes = existsSync(INDEX) ? statSync(INDEX).size : 0
  const indexLines = existsSync(INDEX) ? readFileSync(INDEX, "utf8").split("\n").length : 0

  const report = {
    total: catalog.length,
    families: families.size,
    sharedFamilies: files.shared.length,
    signIn,
    kinds,
    icons,
    staleness: {
      ...staleness,
      oldest: oldest ?? null,
      newest: newest ?? null,
    },
    indexFile: {
      path: "packages/platform/providers/index.ts",
      bytes: indexBytes,
      lines: indexLines,
    },
  }

  if (asJson) {
    console.log(JSON.stringify(report, null, 2))

    return
  }

  const kb = (indexBytes / 1024).toFixed(1)

  console.log(
    `Catalog: ${report.total} providers across ${report.families} families (${report.sharedFamilies} with family.json)`,
  )
  console.log(
    `  signIn: none ${signIn.none} | oauth:dcr ${signIn["oauth:dcr"]} | oauth:cimd ${signIn["oauth:cimd"]} | oauth:admin ${signIn["oauth:admin"]} | token ${signIn.token}`,
  )
  console.log(`  kinds:  mcp ${kinds.mcp} | openapi ${kinds.openapi} | graphql ${kinds.graphql}`)
  console.log(
    `  icons:  ${catalog.length - icons.missing}/${catalog.length} (${icons.brandMarks} brand marks, ${icons.bundledFiles} bundled files, ${icons.missing} missing)`,
  )
  console.log(
    `  probed: fresh <=7d ${staleness.fresh7d} | 8-30d ${staleness.within30d} | >30d ${staleness.over30d} (oldest ${oldest ?? "-"}, newest ${newest ?? "-"})`,
  )
  console.log(
    `  index:  ${report.indexFile.path} (${indexBytes} bytes / ${kb} KB, ${indexLines} lines)`,
  )
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    options: {
      write: { type: "boolean" },
      all: { type: "boolean" },
      entry: { type: "boolean" },
      json: { type: "boolean" },
      concurrency: { type: "string" },
      shard: { type: "string" },
      stale: { type: "string" },
      docs: { type: "string" },
      name: { type: "string" },
      about: { type: "string" },
      kind: { type: "string" },
      spec: { type: "string" },
      issuer: { type: "string" },
      "check-dcr": { type: "boolean", default: true },
    },
    allowPositionals: true,
    allowNegative: true,
  })

  const [command = "", ...args] = positionals

  if (command === "index") {
    writeFileSync(INDEX, indexSource(providerFiles()))
    console.log(`wrote ${INDEX.replace(`${resolve(PROVIDERS, "../../..")}/`, "")}`)
    process.exit(0)
  }

  const { CATALOG, FILE_NAMES, nearIds, providerAt, signInLine } =
    await import("../packages/platform/src/providers.ts")

  const marks = await import("../packages/platform/src/marks.ts")

  if (command === "list") {
    for (const p of CATALOG)
      console.log(
        `${p.id.padEnd(16)} ${signInLine(p, []).padEnd(56)} ${p.signIn === "none" ? "none" : p.credential}, ${p.level}`,
      )
  } else if (command === "stats") {
    printStats(CATALOG, values.json === true, marks)
  } else if (command === "icons") {
    const { findIcon } = await import("../packages/platform/src/connection-icon.ts")
    const ids = args
    const unknown = ids.filter((id) => !CATALOG.some((p) => p.id === id))

    if (unknown.length > 0) {
      for (const id of unknown) {
        const close = nearIds(id.toLowerCase())

        console.error(
          `providers: there's no ${id} in the catalog${close.length === 0 ? "" : ` (did you mean ${close.slice(0, 3).join(" or ")}?)`}; bun run providers list lists them`,
        )
      }

      process.exit(2)
    }

    const concurrency =
      values.concurrency === undefined
        ? DEFAULT_CONCURRENCY
        : parsePositiveInt(values.concurrency, "concurrency")

    if (concurrency === undefined) process.exit(2)

    const fileById = new Map(CATALOG.map((p, i) => [p.id, FILE_NAMES[i] ?? p.id]))

    const chosen =
      ids.length > 0
        ? CATALOG.filter((p) => ids.includes(p.id))
        : values.all === true
          ? CATALOG.filter((p) => !marks.hasBrandMark({ connection: p.id, provider: p.id }, p.name))
          : CATALOG.filter((p) => !marks.hasMark({ connection: p.id, provider: p.id }, p.name))

    const results = await mapConcurrent(chosen, concurrency, async (p) => {
      const found = await fetchCatalogIcon(p, findIcon, marks.iconProblem)

      if (found === undefined) return { p, written: undefined, found: undefined }

      const entryPath = fileById.get(p.id) ?? `${p.id}/mcp`
      const written = writeProviderIcon(entryPath, values.entry === true, found.type, found.bytes)

      return { p, written, found }
    })

    let fetched = 0
    const missed: Array<Provider> = []

    for (const { p, written, found } of results) {
      if (written !== undefined && found !== undefined) {
        fetched += 1
        const size = `${(found.bytes.length / 1024).toFixed(1)} KB`
        const dim = Number.isFinite(found.width) ? `${found.width}px` : "svg"

        console.log(`✓ ${p.id} -> ${written} (${dim}, ${size}, from ${found.from})`)
      } else {
        missed.push(p)
        console.log(`✗ ${p.id}: no icon found (${p.url} | ${p.docs})`)
      }
    }

    if (fetched > 0) {
      writeFileSync(INDEX, indexSource(providerFiles()))
      console.log(`wrote packages/platform/providers/index.ts`)
    }

    console.log(
      `icons: fetched ${fetched} of ${results.length}${missed.length === 0 ? "" : ` (${missed.length} missing: ${missed.map((p) => p.id).join(", ")})`}`,
    )
    process.exit(missed.length === 0 ? 0 : 1)
  } else if (command === "intake") {
    const url = args[0]

    if (url === undefined || !URL.canParse(url) || new URL(url).protocol !== "https:") {
      console.error(
        "usage: bun run providers intake <https-url> [--docs <url>] [--name <name>] [--about <text>] [--kind mcp|openapi|graphql] [--spec <url>] [--issuer <url>] [--no-check-dcr] [--json]",
      )
      process.exit(2)
    }

    const rawKind = values.kind ?? "mcp"

    if (rawKind !== "mcp" && rawKind !== "openapi" && rawKind !== "graphql") {
      console.error(`providers: --kind must be mcp, openapi, or graphql, got "${rawKind}"`)
      process.exit(2)
    }

    const code = await runIntake({
      url,
      docs: values.docs,
      name: values.name,
      about: values.about,
      kind: rawKind,
      spec: values.spec,
      issuer: values.issuer,
      checkDcr: values["check-dcr"],
      json: values.json === true,
      existingId: providerAt({ url }),
    })

    process.exit(code)
  } else if (command === "probe") {
    const ids = args
    const unknown = ids.filter((id) => !CATALOG.some((p) => p.id === id))

    if (unknown.length > 0) {
      for (const id of unknown) {
        const close = nearIds(id.toLowerCase())

        console.error(
          `providers: there's no ${id} in the catalog${close.length === 0 ? "" : ` (did you mean ${close.slice(0, 3).join(" or ")}?)`}; bun run providers list lists them`,
        )
      }

      process.exit(2)
    }

    const concurrency =
      values.concurrency === undefined
        ? DEFAULT_CONCURRENCY
        : parsePositiveInt(values.concurrency, "concurrency")

    if (concurrency === undefined) process.exit(2)

    const shard = values.shard === undefined ? undefined : parseShard(values.shard)

    if (values.shard !== undefined && shard === undefined) process.exit(2)

    const staleDays =
      values.stale === undefined ? undefined : parseNonNegativeInt(values.stale, "stale")

    if (values.stale !== undefined && staleDays === undefined) process.exit(2)

    const today = new Date().toISOString().slice(0, 10)
    const fileById = new Map(CATALOG.map((p, i) => [p.id, FILE_NAMES[i] ?? p.id]))

    const base =
      ids.length === 0
        ? CATALOG.toSorted((a, b) => a.id.localeCompare(b.id))
        : CATALOG.filter((p) => ids.includes(p.id))

    const sharded = shard === undefined ? base : shardSlice(base, shard)

    const chosen =
      staleDays === undefined
        ? sharded
        : sharded.filter((p) => ageDays(p.probed, today) > staleDays)

    const startedAll = Date.now()

    const results = await mapConcurrent(chosen, concurrency, async (p) => {
      const started = Date.now()
      const drift = await probe(p)

      return { p, drift, elapsedMs: Date.now() - started }
    })

    const totalElapsedMs = Date.now() - startedAll
    let drifted = 0

    for (const { p, drift } of results) {
      if (drift.length === 0) {
        if (values.write === true) stampProbed(fileById.get(p.id) ?? p.id, today)

        if (values.json !== true)
          console.log(`✓ ${p.id}${values.write === true ? ` (probed ${today})` : ""}`)

        continue
      }

      drifted += 1

      if (values.json !== true)
        for (const line of drift.slice(0, 6)) console.log(`✗ ${p.id}: ${line}`)
    }

    if (values.json === true) {
      console.log(
        JSON.stringify(
          {
            total: results.length,
            ok: results.length - drifted,
            drifted,
            elapsedMs: totalElapsedMs,
            concurrency,
            shard: shard === undefined ? null : `${shard.index}/${shard.total}`,
            staleDays: staleDays ?? null,
            providers: results.map(({ p, drift, elapsedMs }) => ({
              id: p.id,
              status: drift.length === 0 ? "ok" : "drifted",
              elapsedMs,
              probed: drift.length === 0 && values.write === true ? today : p.probed,
              drift,
            })),
          },
          null,
          2,
        ),
      )
    } else {
      const scope = [
        ...(shard === undefined ? [] : [`shard ${shard.index}/${shard.total}`]),
        ...(staleDays === undefined ? [] : [`stale >${staleDays}d`]),
      ]

      const suffix = scope.length === 0 ? "" : ` [${scope.join(", ")}]`

      console.log(
        drifted === 0
          ? `${results.length} providers match their files${suffix}${values.write === true ? "" : " (--write sets their probed to today)"}`
          : `${drifted} of ${results.length} providers drifted${suffix}: fix each file (packages/platform/providers/README.md), then bun run check`,
      )
    }

    process.exit(drifted === 0 ? 0 : 1)
  } else {
    console.error(
      "usage: bun run providers list | stats | index | icons [id ...] [--all] [--entry] [--concurrency <n>] | probe [id ...] [--write] [--concurrency <n>] [--shard <i/n>] [--stale <days>] [--json] | intake <url> [--docs <url>] [--name <name>] [--about <text>] [--kind mcp|openapi|graphql] [--spec <url>] [--no-check-dcr] [--json]",
    )
    process.exit(2)
  }
}
