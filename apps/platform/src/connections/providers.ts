import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { FILES, ICONS, type ProviderIconMeta } from "../../providers/index.ts"
import { hasBrandMark } from "../lib/icons.ts"
import { CredentialOwner, Fix, Level, Refused } from "@openbelt/model"
import { normalized } from "./signins/oauth-wire.ts"
import { queryWords, wordsIn } from "../lib/words.ts"

const PROVIDERS_DIR = fileURLToPath(new URL("../../providers/", import.meta.url))

const ProviderId = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9-]{0,29}$/, {
    description: 'lowercase letters, digits and dashes, starting with a letter, like "linear"',
  }),
)

const Https = Schema.String.check(
  Schema.isPattern(/^https:\/\/[^\s/]+(?:\/\S*)?$/, { description: "an https URL" }),
)

const Day = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/, { description: 'a day, like "2026-10-28"' }),
)

const ToolName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_.-]{1,128}$/, { description: 'a tool name, like "list_issues"' }),
)

const Registration = Schema.Union([
  Schema.Struct({ kind: Schema.Literals(["dcr", "cimd"]) }),
  Schema.Struct({ kind: Schema.Literal("admin"), registerAt: Https }),
])

const FileQuirks = Schema.Struct({
  authorize: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  /** Whether it takes RFC 8707's resource parameter (default true; Google doesn't). */
  sendResource: Schema.optionalKey(Schema.Boolean),
  /** Whether to send PKCE code_challenge / code_verifier (default true; LinkedIn web apps don't). */
  pkce: Schema.optionalKey(Schema.Boolean),
  scopeOnRefresh: Schema.optionalKey(Schema.Boolean),
  clientAuth: Schema.optionalKey(Schema.Literals(["client_secret_basic", "client_secret_post"])),
  revokeEndsAllGrants: Schema.optionalKey(Schema.Boolean),
  /** Static OAuth endpoints for providers that publish no RFC 8414 or OpenID metadata (X, Meta). */
  authorizationEndpoint: Schema.optionalKey(Https),
  tokenEndpoint: Schema.optionalKey(Https),
  revocationEndpoint: Schema.optionalKey(Https),
})

const Measured = Schema.Struct({
  on: Day,
  accessTokenSeconds: Schema.optionalKey(Schema.Number),
  refreshRotates: Schema.optionalKey(Schema.Boolean),
  refreshTokenSeconds: Schema.optionalKey(Schema.Number),
  replay: Schema.optionalKey(Schema.Literals(["refused-grant-kept", "refused-grant-ended"])),
  note: Schema.optionalKey(Schema.String),
})

const common = {
  id: ProviderId,
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(40)),
  maker: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(40))),
  about: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(60)),
  url: Https,
  docs: Https,
  level: Schema.Literals(["read", "all"]),
  readOnlyTools: Schema.optionalKey(Schema.Array(ToolName)),
  probed: Day,
  note: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(240))),
}

const apiFields = {
  kind: Schema.Literals(["openapi", "graphql"]),
  spec: Schema.optionalKey(Https),
  groups: Schema.optionalKey(Schema.Array(Schema.String.check(Schema.isMinLength(1)))),
  headers: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  fixes: Schema.optionalKey(Schema.Array(Fix)),
}

const ApiEntry = Schema.Struct({
  ...apiFields,
  test: Schema.Struct({
    tool: ToolName,
    input: Schema.Record(Schema.String, Schema.Json),
    expect: Schema.String.check(Schema.isMinLength(1)),
  }),
})

/** An API people sign in to: no test call, which would need an account. */
const SignedInApiEntry = Schema.Struct(apiFields)

export const ProviderSchema = Schema.Union([
  Schema.Struct({ ...common, signIn: Schema.Literal("none"), api: Schema.optionalKey(ApiEntry) }),
  Schema.Struct({
    ...common,
    signIn: Schema.Literal("token"),
    credential: Schema.Literals(["workspace", "person", "both"]),
    tokenAt: Https,
    api: Schema.optionalKey(SignedInApiEntry),
  }),
  Schema.Struct({
    ...common,
    signIn: Schema.Literal("oauth"),
    credential: Schema.Literals(["workspace", "person", "both"]),
    issuer: Https,
    registration: Registration,
    scopes: Schema.Array(Schema.String.check(Schema.isMinLength(1))),
    quirks: Schema.optionalKey(FileQuirks),
    measured: Schema.optionalKey(Measured),
    api: Schema.optionalKey(SignedInApiEntry),
  }),
])

export type Provider = typeof ProviderSchema.Type

const decodeProvider = Schema.decodeUnknownResult(ProviderSchema)

export const CATALOG: ReadonlyArray<Provider> = Object.entries(FILES).map(([file, data]) =>
  Result.getOrThrowWith(
    decodeProvider(data, { onExcessProperty: "error" }),
    (e) =>
      new Error(
        `apps/platform/providers/${file}.json doesn't match the format (apps/platform/providers/README.md): ${e.message}`,
      ),
  ),
)

export const FILE_NAMES: ReadonlyArray<string> = Object.keys(FILES)

export type CatalogIconMeta = {
  readonly id: string
  readonly file: string
  readonly type: string
  readonly hash: string
}

const ICON_FILES = new Map<string, ProviderIconMeta>(Object.entries(ICONS))

const ICON_BY_ID = new Map<string, CatalogIconMeta>(
  CATALOG.flatMap((p, i) => {
    const file = FILE_NAMES[i]
    const meta = file === undefined ? undefined : ICON_FILES.get(file)

    return meta === undefined ? [] : [[p.id, { id: p.id, ...meta }]]
  }),
)

export const catalogIconMeta = (id: string) => ICON_BY_ID.get(id)

export const catalogIcon = (id: string) => {
  const meta = ICON_BY_ID.get(id)

  if (meta === undefined) return undefined

  return {
    type: meta.type,
    body: new Uint8Array(readFileSync(join(PROVIDERS_DIR, meta.file))),
    hash: meta.hash,
  }
}

export const providerById = (id: string) => snapshot().byId.get(id)

/** `platform`: the issuers the deploy has OpenBelt's own app at (platform-apps.ts), where nobody registers one. */
export const signInLine = (p: Provider, platform: ReadonlyArray<string>) => {
  const maker = p.maker ?? p.name

  if (p.signIn === "none") return "No sign-in needed"

  if (p.signIn === "token") return `Paste a ${maker} token`

  return p.registration.kind === "admin" && !platform.includes(p.issuer.replace(/\/+$/, ""))
    ? `Sign in with ${maker}, once you register an app there`
    : `Sign in with ${maker}`
}

export type Quirks = {
  readonly authorize: Readonly<Record<string, string>>
  readonly sendResource: boolean
  readonly pkce: boolean
  readonly scopeOnRefresh: boolean
  readonly clientAuth?: "client_secret_basic" | "client_secret_post"
  readonly revokeEndsAllGrants: boolean
  readonly refreshRotates?: boolean
  readonly authorizationEndpoint?: string
  readonly tokenEndpoint?: string
  readonly revocationEndpoint?: string
}

const STANDARD: Quirks = {
  authorize: {},
  sendResource: true,
  pkce: true,
  scopeOnRefresh: true,
  revokeEndsAllGrants: false,
}

const fileQuirks = (p: Extract<Provider, { readonly signIn: "oauth" }>): Quirks => {
  const q = p.quirks ?? {}
  const rotates = p.measured?.refreshRotates

  const base: Quirks = {
    authorize: q.authorize ?? STANDARD.authorize,
    sendResource: q.sendResource ?? STANDARD.sendResource,
    pkce: q.pkce ?? STANDARD.pkce,
    scopeOnRefresh: q.scopeOnRefresh ?? STANDARD.scopeOnRefresh,
    revokeEndsAllGrants: q.revokeEndsAllGrants ?? STANDARD.revokeEndsAllGrants,
  }

  const authed: Quirks = q.clientAuth === undefined ? base : { ...base, clientAuth: q.clientAuth }

  const rotating: Quirks = rotates === undefined ? authed : { ...authed, refreshRotates: rotates }

  const withAuth: Quirks =
    q.authorizationEndpoint === undefined
      ? rotating
      : { ...rotating, authorizationEndpoint: q.authorizationEndpoint }

  const withToken: Quirks =
    q.tokenEndpoint === undefined ? withAuth : { ...withAuth, tokenEndpoint: q.tokenEndpoint }

  return q.revocationEndpoint === undefined
    ? withToken
    : { ...withToken, revocationEndpoint: q.revocationEndpoint }
}

export type ExternalCatalogEntry = {
  readonly family: string
  readonly icon?: string
  readonly provider: Provider
}

type CatalogSnapshot = {
  readonly version: number
  readonly providers: ReadonlyArray<Provider>
  readonly byId: ReadonlyMap<string, Provider>
  readonly quirks: ReadonlyMap<string, Quirks>
  readonly byUrl: ReadonlyMap<string, string>
  readonly byIssuer: ReadonlyMap<string, string>
  readonly families: ReadonlyMap<string, string>
  readonly iconUrls: ReadonlyMap<string, string>
  readonly index: CatalogIndex
}

const BUILT_IN_FAMILIES: ReadonlyArray<readonly [string, Provider]> = CATALOG.map((p, i) => {
  const file = FILE_NAMES[i] ?? p.id

  return [file.split("/")[0] ?? file, p] as const
})

const buildSnapshot = (
  version: number,
  overlay: ReadonlyArray<ExternalCatalogEntry>,
): CatalogSnapshot => {
  const merged = new Map<string, { readonly family: string; readonly provider: Provider }>()

  for (const [family, provider] of BUILT_IN_FAMILIES) merged.set(provider.id, { family, provider })

  const iconUrls = new Map<string, string>()

  for (const entry of overlay) {
    merged.set(entry.provider.id, { family: entry.family, provider: entry.provider })

    if (entry.icon !== undefined) iconUrls.set(entry.provider.id, entry.icon)
  }

  const providers = [...merged.values()].map((e) => e.provider)
  const byId = new Map(providers.map((p) => [p.id, p]))
  const oauth = providers.flatMap((p) => (p.signIn === "oauth" ? [p] : []))
  const quirks = new Map(oauth.map((p) => [p.id, fileQuirks(p)]))
  const byUrl = new Map(providers.map((p) => [normalized(p.url), p.id]))
  const byIssuer = new Map<string, string>()

  for (const p of oauth) {
    const key = normalized(p.issuer)

    if (!byIssuer.has(key)) byIssuer.set(key, p.id)
  }

  const families = new Map<string, string>()

  for (const { family, provider: p } of merged.values())
    if (p.signIn === "oauth" && p.registration.kind === "admin") families.set(family, p.issuer)

  return {
    version,
    providers,
    byId,
    quirks,
    byUrl,
    byIssuer,
    families,
    iconUrls,
    index: indexCatalog(providers),
  }
}

let currentSnapshot: CatalogSnapshot | undefined

const snapshot = (): CatalogSnapshot => {
  if (currentSnapshot === undefined) currentSnapshot = buildSnapshot(0, [])

  return currentSnapshot
}

export const applyCatalogOverlay = (overlay: ReadonlyArray<ExternalCatalogEntry>) => {
  const nextVersion = snapshot().version + 1

  currentSnapshot = buildSnapshot(nextVersion, overlay)

  return currentSnapshot.providers.length
}

export const catalogEntries = (): ReadonlyArray<Provider> => snapshot().providers

export const catalogVersion = (): number => snapshot().version

export const catalogFamilies = (): ReadonlyMap<string, string> => snapshot().families

export const catalogIconUrl = (id: string): string | undefined => snapshot().iconUrls.get(id)

export const quirksOf = (id: string | null | undefined): Quirks =>
  (id === null || id === undefined ? undefined : snapshot().quirks.get(id)) ?? STANDARD

export const providerAt = (at: { readonly url?: string; readonly issuer?: string }) => {
  const { url, issuer } = at
  const s = snapshot()

  return (
    (url === undefined ? undefined : s.byUrl.get(normalized(url))) ??
    (issuer === undefined ? undefined : s.byIssuer.get(normalized(issuer)))
  )
}

export const CatalogAdd = Schema.Struct({
  provider: Schema.String,
  name: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
  spec: Schema.optionalKey(Schema.String),
  credential: Schema.optionalKey(CredentialOwner),
  everyone: Schema.optionalKey(Level),
  signIn: Schema.optionalKey(Schema.Literals(["oauth", "token"])),
  scopes: Schema.optionalKey(Schema.String),
  authorizeParams: Schema.optionalKey(Schema.String),
})

type CatalogHit = {
  readonly provider: string
  readonly name: string
  readonly about: string
  readonly signIn: string
}

type CatalogIndex = {
  readonly size: number
  readonly rareCap: number
  readonly providers: ReadonlyArray<Provider>
  readonly terms: ReadonlyArray<ReadonlySet<string>>
  readonly postings: ReadonlyMap<string, ReadonlyArray<number>>
}

const indexCatalog = (providers: ReadonlyArray<Provider>): CatalogIndex => {
  const terms: Array<ReadonlySet<string>> = []
  const postings = new Map<string, Array<number>>()

  for (const [i, p] of providers.entries()) {
    const own = new Set(wordsIn(`${p.id} ${p.name} ${p.about}`))

    terms.push(own)

    for (const w of own) {
      const docs = postings.get(w)

      if (docs === undefined) postings.set(w, [i])
      else docs.push(i)
    }
  }

  const size = providers.length

  return {
    size,
    rareCap: Math.max(3, Math.ceil(size * 0.05)),
    providers,
    terms,
    postings,
  }
}

const searchCatalog = (
  index: CatalogIndex,
  query: string,
  have: ReadonlySet<string>,
  limit: number,
  platform: ReadonlyArray<string>,
): Array<CatalogHit> => {
  if (limit <= 0) return []

  const words = queryWords(query)

  if (words.length === 0) return []

  const rare: Array<{ readonly docs: ReadonlyArray<number>; readonly idf: number }> = []

  const frequent: Array<{
    readonly word: string
    readonly docs: ReadonlyArray<number>
    readonly idf: number
  }> = []

  for (const word of words) {
    const docs = index.postings.get(word)

    if (docs === undefined || docs.length === 0) continue

    const idf = Math.log((index.size + 1) / (docs.length + 1))

    if (docs.length <= index.rareCap) rare.push({ docs, idf })
    else frequent.push({ word, docs, idf })
  }

  if (rare.length === 0) return []

  const scores = new Map<number, number>()

  for (const { docs, idf } of rare) {
    for (const i of docs) {
      const provider = index.providers[i]

      if (provider === undefined || have.has(provider.id)) continue

      scores.set(i, (scores.get(i) ?? 0) + idf)
    }
  }

  if (scores.size === 0) return []

  for (const { word, docs, idf } of frequent) {
    if (scores.size <= docs.length) {
      for (const [i, current] of scores) {
        if (index.terms[i]?.has(word) === true) scores.set(i, current + idf)
      }
    } else {
      for (const i of docs) {
        const current = scores.get(i)

        if (current !== undefined) scores.set(i, current + idf)
      }
    }
  }

  const ranked: Array<{ readonly provider: Provider; readonly score: number }> = []

  for (const [i, score] of scores) {
    const provider = index.providers[i]

    if (provider !== undefined) ranked.push({ provider, score })
  }

  ranked.sort((a, b) => b.score - a.score || a.provider.id.localeCompare(b.provider.id))

  return ranked.slice(0, limit).map(({ provider: p }) => ({
    provider: p.id,
    name: p.name,
    about: p.about,
    signIn: signInLine(p, platform),
  }))
}

export const catalogFor = (
  query: string,
  have: ReadonlySet<string>,
  limit: number,
  platform: ReadonlyArray<string>,
) => searchCatalog(snapshot().index, query, have, limit, platform)

export const nearIds = (asked: string) =>
  snapshot().providers.flatMap((p) =>
    p.id.startsWith(asked.slice(0, 3)) ||
    p.id.includes(asked) ||
    p.name.toLowerCase().includes(asked)
      ? [p.id]
      : [],
  )

export const apiFromCatalog = (asked: typeof CatalogAdd.Type) => {
  const p = providerById(asked.provider)

  if (p === undefined || p.api === undefined) return undefined

  const added = {
    name: asked.name ?? p.id,
    kind: p.api.kind,
    url: asked.url ?? p.url,
    everyone: asked.everyone ?? p.level,
    provider: p.id,
    spec: asked.spec ?? p.api.spec,
    tags: p.api.groups,
    headers: p.api.headers,
  }

  if (p.signIn === "none") return { ...added, credential: "none" as const }

  if (p.signIn === "token") return { ...added, credential: asked.credential ?? p.credential }

  return {
    ...added,
    credential: asked.credential ?? p.credential,
    signIn: {
      issuer: p.issuer,
      scopes: asked.scopes ?? p.scopes.join(" "),
      params: asked.authorizeParams,
    },
  }
}

export const fixesOf = (id: string | null) => {
  const p = id === null ? undefined : providerById(id)

  return p?.api?.fixes ?? []
}

export const testOf = (id: string | null) => {
  const p = id === null ? undefined : providerById(id)

  return p?.signIn === "none" ? p.api?.test : undefined
}

type FromCatalog = {
  provider: string
  name: string
  url: string
  credential: CredentialOwner
  everyone: Level
  signIn?: "oauth" | "token"
  scopes?: string
  authorizeParams?: string
  readOnlyTools: ReadonlyArray<string>
}

export const fromCatalog = Effect.fn("providers.fromCatalog")(function* (
  asked: typeof CatalogAdd.Type,
) {
  const p = providerById(asked.provider)

  if (p === undefined) {
    const close = nearIds(asked.provider.toLowerCase())

    return yield* new Refused({
      message: `there's no "${asked.provider.slice(0, 40)}" in OpenBelt's catalog${close.length === 0 ? " (Settings > Connections > Add a connection lists it)" : ` (did you mean ${close.slice(0, 3).join(" or ")}?)`}. A server that isn't listed is added by its URL: bun run workspace connections add <name> <url> --credential none|workspace|person|both (over HTTP, {"name", "url", "credential"}).`,
    })
  }

  const added: FromCatalog = {
    provider: p.id,
    name: asked.name ?? p.id,
    url: asked.url ?? p.url,
    credential: asked.credential ?? (p.signIn === "none" ? "none" : p.credential),
    everyone: asked.everyone ?? p.level,
    readOnlyTools: p.readOnlyTools ?? [],
  }

  const signIn = asked.signIn ?? (p.signIn === "none" ? undefined : p.signIn)

  if (signIn !== undefined) added.signIn = signIn

  const scopes =
    asked.scopes ?? (p.signIn === "oauth" && p.scopes.length > 0 ? p.scopes.join(" ") : undefined)

  if (scopes !== undefined) added.scopes = scopes

  if (asked.authorizeParams !== undefined) added.authorizeParams = asked.authorizeParams

  return added
})

/** Whether a connection gets a logo of ours, so there's no icon to look for. */
export const hasMark = (
  view: { readonly connection: string; readonly provider?: string },
  label: string,
) =>
  hasBrandMark(view, label) ||
  (view.provider !== undefined &&
    (catalogIconMeta(view.provider) !== undefined ||
      catalogIconUrl(view.provider) !== undefined)) ||
  catalogIconMeta(view.connection) !== undefined ||
  catalogIconUrl(view.connection) !== undefined
