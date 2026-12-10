import type { HoldingTurn } from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Predicate from "effect/Predicate"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { connectionsNamedIn, hostsFetchedIn, secretsNamedIn } from "./capabilities.ts"
import { isAppCategory } from "@openbelt/model/categories"
import { member } from "@openbelt/model/contracts"
import { functionPath } from "./functions-protocol.ts"
import type { Json, VersionEntry } from "@openbelt/model"
import {
  aiEnabledOf,
  aiWebSearchOf,
  CONFIG_LIMITS,
  contractOf,
  AppConfig,
  isOwnerSchedule,
  ownerScheduleAiOf,
  ownerScheduleToolsOf,
  PublicBlock,
  secretsOf,
} from "@openbelt/model"
import { publicProblems } from "../../lib/public.ts"

export const CONFIG = "openbelt.json"

export type Entry = { readonly hash: string; readonly size: number }

export type Files = ReadonlyMap<string, Entry>

export type Version = {
  readonly version: string
  readonly kind: VersionEntry["kind"]
  readonly anchor: string | null
  readonly deployedAt: string
  readonly deployedBy: string
  readonly promotedAt: string | null
  readonly promotedBy: string | null
  readonly files: Files
}

export const anchorOf = (v: Version) => (v.promotedAt === null ? v.anchor : v.version)

export const differing = (a: Files, b: Files) => {
  const paths = new Set([...a.keys(), ...b.keys()])
  const out: Array<string> = []

  for (const path of paths) if (a.get(path)?.hash !== b.get(path)?.hash) out.push(path)

  return out.toSorted()
}

export const sha256 = (bytes: Uint8Array) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new Uint8Array(bytes))).pipe(
    Effect.map((digest) => new Uint8Array(digest).toHex()),
  )

export const versionOf = (files: Files) =>
  sha256(
    new TextEncoder().encode(
      JSON.stringify([...files.keys()].toSorted().map((path) => [path, files.get(path)?.hash])),
    ),
  ).pipe(Effect.map((hash) => hash.slice(0, 12)))

export const fromBase64 = (text: string) => {
  try {
    return Uint8Array.fromBase64(text)
  } catch {
    return undefined
  }
}

export const asText = (bytes: Uint8Array) => {
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)

    return text.includes("\u0000") ? undefined : text
  } catch {
    return undefined
  }
}

export const pathProblem = (path: string) => {
  const parts = path.split("/")

  if (path.startsWith("/") || parts.some((part) => part === "" || part === "." || part === "..")) {
    return `"${path}": use a relative path inside the app, like "index.html" or "css/app.css"`
  }

  if (parts.some((part) => part.startsWith("_"))) {
    return `"${path}": names starting with "_" are reserved by the platform (the app's /_db, /_ws, /_log, /_shot and /_preview routes)`
  }

  if (parts.length > 1 && parts[0] === "a") {
    return `"${path}": the folder "a" is reserved by the platform: /a/<app>/ on an app's host is another app's data (db.app); put these files in another folder`
  }

  return undefined
}

const decodeConfig = Schema.decodeUnknownResult(Schema.fromJsonString(AppConfig))

const decodeObject = Schema.decodeUnknownResult(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
)

const decodeKnown = Schema.decodeUnknownResult(AppConfig)

const CONFIG_EXAMPLE = `{"description": "one line about the app", "collections": {"expenses": "one doc per expense: {payer, cents, for: [names]}"}, "writable": ["expenses"]}`

const MAX_CONFIG_DEPTH = 32

const depthOf = (text: string) => {
  let depth = 0
  let deepest = 0
  let inString = false

  for (let i = 0; i < text.length; i++) {
    const c = text[i]

    if (inString) {
      if (c === "\\") i += 1
      else if (c === '"') inString = false
    } else if (c === '"') inString = true
    else if (c === "{" || c === "[") deepest = Math.max(deepest, ++depth)
    else if (c === "}" || c === "]") depth -= 1
  }

  return deepest
}

const decodePublic = Schema.decodeUnknownResult(PublicBlock)

const PUBLIC_EXAMPLE = `"public": {"collections": {"scores": ["read", "create"]}, "functions": {"play": {"secrets": [], "uses": []}}}`

type JsonObject = Readonly<Record<string, Json>>

const isJsonObject = (value: Json | undefined): value is JsonObject =>
  Predicate.isObject(value) && !Array.isArray(value)

const normalizeCategory = (object: JsonObject) => {
  const raw = object["category"]

  if (!Predicate.isString(raw) || isAppCategory(raw)) {
    return { normalized: object, invalidCategory: undefined }
  }

  const normalized: Record<string, Json> = Object.fromEntries(
    Object.entries(object).filter(([key]) => key !== "category"),
  )

  return { normalized, invalidCategory: raw }
}

const findUnsupportedSchemaKeyword = (
  node: Json | undefined,
  path: string,
  depth = 0,
): { readonly path: string; readonly key: "pattern" | "format" } | undefined => {
  if (depth > MAX_CONFIG_DEPTH || !isJsonObject(node)) return undefined

  for (const key of ["pattern", "format"] as const) {
    if (Object.hasOwn(node, key)) return { path: `${path}.${key}`, key }
  }

  const props = node["properties"]

  if (isJsonObject(props)) {
    for (const [prop, child] of Object.entries(props)) {
      const hit = findUnsupportedSchemaKeyword(child, `${path}.properties.${prop}`, depth + 1)

      if (hit !== undefined) return hit
    }
  }

  if (Object.hasOwn(node, "items")) {
    const hit = findUnsupportedSchemaKeyword(node["items"], `${path}.items`, depth + 1)

    if (hit !== undefined) return hit
  }

  const anyOf = node["anyOf"]

  if (Array.isArray(anyOf)) {
    for (let i = 0; i < anyOf.length; i++) {
      const hit = findUnsupportedSchemaKeyword(anyOf[i], `${path}.anyOf[${i}]`, depth + 1)

      if (hit !== undefined) return hit
    }
  }

  const additional = node["additionalProperties"]

  if (isJsonObject(additional)) {
    const hit = findUnsupportedSchemaKeyword(additional, `${path}.additionalProperties`, depth + 1)

    if (hit !== undefined) return hit
  }

  return undefined
}

const specificConfigHint = (object: JsonObject): string | undefined => {
  if (Object.hasOwn(object, "name")) {
    return 'unknown key "name": use "title" for the display name shown on cards and in the header (the app\'s URL slug is set by deploy_app\'s app parameter)'
  }

  const collections = object["collections"]

  if (isJsonObject(collections)) {
    for (const [col, entry] of Object.entries(collections)) {
      if (!isJsonObject(entry)) continue

      if (Object.hasOwn(entry, "about")) {
        return `unknown key "about" at collections.${col}: use "description"`
      }

      if (Object.hasOwn(entry, "schema")) {
        const hit = findUnsupportedSchemaKeyword(entry["schema"], `collections.${col}.schema`)

        if (hit !== undefined) {
          return `"${hit.key}" at ${hit.path} isn't supported in OpenBelt JSON Schemas: validate format in your code or describe it in "description"`
        }
      }
    }
  }

  const functions = object["functions"]

  if (isJsonObject(functions)) {
    for (const [fn, entry] of Object.entries(functions)) {
      if (!isJsonObject(entry)) continue

      for (const field of ["input", "output"] as const) {
        if (!Object.hasOwn(entry, field)) continue

        const hit = findUnsupportedSchemaKeyword(entry[field], `functions.${fn}.${field}`)

        if (hit !== undefined) {
          return `"${hit.key}" at ${hit.path} isn't supported in OpenBelt JSON Schemas: validate format in your code or describe it in "description"`
        }
      }
    }
  }

  return undefined
}

/** openbelt.json "public" alone, so a mistake there is told in its own words rather than as the whole file's shape. */
const publicBlockProblem = (object: JsonObject) => {
  if (!Object.hasOwn(object, "public")) return undefined

  return Result.match(decodePublic(object["public"], { onExcessProperty: "error" }), {
    onSuccess: () => undefined,
    onFailure: (e) =>
      `openbelt.json "public" isn't valid: ${e.message.replaceAll("Expected no excess property", "unknown key").replaceAll(/\s*\n\s*/g, " ")}. Its shape is ${PUBLIC_EXAMPLE}: each collection with the ops anyone may do there ("read", "create", "update", "delete"), each function with the secrets and connections ("uses") it may use when anyone calls it, [] for none. "public": {} makes only the app's files public (docs({ page: "apps", section: "Public apps" }))`,
  })
}

const configInvalidMessage = (detail: string) =>
  `openbelt.json isn't valid: ${detail}. All of it is optional; its shape is ${CONFIG_EXAMPLE} (collections: what a document in each holds, a line or {"description": "...", "schema": {JSON Schema}} that every write there must fit (a JSON Schema here or in a function takes type, properties, required, additionalProperties, items, enum, const, anyOf, minimum, maximum, minLength, maxLength, minItems, maxItems and description, not pattern or format); writable: collections other apps' pages may write to; rules: who may read, create, update and delete in each collection, all four when it has any, e.g. "rules": {"polls": {"read": "anyone", "create": "signedIn", "update": "doc.author == me", "delete": "doc.author == me"}}, see docs({ page: "rules" }); tools: the connection tools its pages call with tools.call, and whose credential each runs with, e.g. "tools": {"linear.list_issues": "viewer", "deepwiki.ask_wiki_question": "workspace"}; functions: each server function, functions/<name>.js, with a line on what it does, its input and result, e.g. "functions": {"vote": "records the caller's vote. input: {option}; returns {counts}"}; schedules: functions the live version runs on a cron, e.g. "schedules": {"digest": {"cron": "0 9 * * 1-5", "timezone": "America/Denver"}}; webhooks: functions outside systems POST to, e.g. "webhooks": {"build": {"verify": "hmac-sha256"}}; triggers: functions run after a change to a collection, e.g. "triggers": {"notify": {"on": "add:members"}}; secrets: API keys its functions send, set with set_secret, e.g. "secrets": {"MAPS_API_KEY": "the maps service's key"} or {"MAPS_API_KEY": {"for": "the maps service's key", "hosts": ["api.example.com"]}}; network: the hosts its functions may fetch, e.g. "network": ["api.example.com", "localhost:4599"]; uses: the workspace's connections its functions call, e.g. "uses": {"deepwiki": "answers questions about a repo"}; card: what a link preview shows to someone not signed in, "private" (the default: the workspace only) or "public" (the app's own card: its name, description and a look at its page); color: its colour, behind its icon and on its link preview card, e.g. "color": "#2563eb"; icon: a Lucide icon for its tile, e.g. "icon": "scissors"; title: its human-readable display name shown on cards and in the header, separate from its URL slug, e.g. "title": "STL Studio"; category: its category on the Apps page, one of "productivity", "business", "finance", "communication", "data", "creative", "websites", "developer", "personal", "games"; tags: up to ${CONFIG_LIMITS.tags} short lowercase search tags, e.g. "tags": ["video", "3d"]; desktop: optional OpenBelt Desktop capabilities (floating, tray, menuBar, startAtLogin, shortcuts, notify, capture, clipboard, width, height, titleBar), e.g. "desktop": {"floating": true, "tray": true, "shortcuts": ["Alt+Shift+J"], "notify": true, "capture": true, "clipboard": true}; public: the app for anyone on the public host, with what they may reach, e.g. ${PUBLIC_EXAMPLE}; a function's entry can also be {"description": "...", "kind": "query", "internal": true, "http": true, "input": {JSON Schema}, "output": {JSON Schema}}, where internal: true lets only the app's own code run it and http: true (or {"methods": ["GET", "POST"]}) serves it at /_http/<name> with a Web Request and Response). Limits: title up to ${CONFIG_LIMITS.title} characters, description up to ${CONFIG_LIMITS.description} characters, each collection's line up to ${CONFIG_LIMITS.collection}, each function's up to ${CONFIG_LIMITS.function}; collection names are 1-40 lowercase letters, digits, "_" and "-".`

const parseConfig = (text: string) => {
  if (depthOf(text) > MAX_CONFIG_DEPTH) {
    return Result.fail(
      `openbelt.json nests ${depthOf(text)} levels deep, more than the ${MAX_CONFIG_DEPTH} it may: a function's input or output schema rarely needs more than a few. Flatten it, or describe the deep part as {"type": "object"}`,
    )
  }

  const parsedObject = decodeObject(text)

  if (Result.isFailure(parsedObject)) {
    return Result.mapError(decodeConfig(text, { onExcessProperty: "error" }), (e) =>
      configInvalidMessage(
        e.message
          .replaceAll("Expected no excess property", "unknown key")
          .replaceAll(/\s*\n\s*/g, " "),
      ),
    )
  }

  const publicProblem = publicBlockProblem(parsedObject.success)

  if (publicProblem !== undefined) return Result.fail(publicProblem)

  const { normalized } = normalizeCategory(parsedObject.success)

  return Result.mapError(decodeKnown(normalized, { onExcessProperty: "error" }), (e) =>
    configInvalidMessage(
      specificConfigHint(normalized) ??
        e.message
          .replaceAll("Expected no excess property", "unknown key")
          .replaceAll(/\s*\n\s*/g, " "),
    ),
  )
}

const KNOWN_KEYS = new Set(Object.keys(AppConfig.fields))

export type StoredConfig =
  | {
      readonly kind: "read"
      readonly config: AppConfig
      readonly skipped: ReadonlyArray<string>
      readonly invalidCategory?: string | undefined
    }
  | { readonly kind: "unreadable"; readonly problem: string }

export const readConfig = (text: string, version: string): StoredConfig => {
  const unreadable = (why: string): StoredConfig => ({
    kind: "unreadable",
    problem: `the openbelt.json of version ${version} isn't one this OpenBelt can read (${why.replaceAll(/\s*\n\s*/g, " ")}), probably written by a later OpenBelt: until the app is deployed again, its rules refuse every page read and write, and its functions don't run. Deploy it again (deploy_app); this OpenBelt says what in openbelt.json it doesn't take`,
  })

  return Result.match(decodeObject(text), {
    onFailure: (e) => unreadable(e.message),
    onSuccess: (object) => {
      const known = Object.fromEntries(
        Object.entries(object).filter(([key]) => KNOWN_KEYS.has(key)),
      )

      const { normalized, invalidCategory } = normalizeCategory(known)

      return Result.match(decodeKnown(normalized, { onExcessProperty: "error" }), {
        onFailure: (e) => unreadable(e.message),
        onSuccess: (config): StoredConfig => {
          const skipped = Object.keys(object).filter((key) => !KNOWN_KEYS.has(key))

          if (invalidCategory === undefined) return { kind: "read", config, skipped }

          return { kind: "read", config, skipped, invalidCategory }
        },
      })
    },
  })
}

export const fromLaterOpenBelt = (stored: StoredConfig) =>
  stored.kind === "unreadable" || stored.skipped.length > 0

const desktopProblems = (
  config: AppConfig,
  files: ReadonlyMap<string, Entry>,
): ReadonlyArray<string> => {
  const menuPath = config.desktop?.menuBar?.path

  if (menuPath === undefined || menuPath === "/") return []

  const rel = menuPath.replace(/^\/+/, "")

  if (files.has(rel)) return []

  if (!rel.endsWith(".html") && files.has(`${rel}.html`)) {
    return [
      `openbelt.json desktop.menuBar.path "${menuPath}" does not match a file in this deploy: use "/${rel}.html"`,
    ]
  }

  return [
    `openbelt.json desktop.menuBar.path "${menuPath}" was not found in this deploy: add "${rel}" or point path at an existing HTML file`,
  ]
}

export const settingsOf = (stored: StoredConfig): AppConfig =>
  stored.kind === "read" ? stored.config : {}

export const configProblem = (bytes: Uint8Array) =>
  Result.match(parseConfig(asText(bytes) ?? ""), {
    onSuccess: () => undefined,
    onFailure: (problem) => problem,
  })

/**
 * What `next` adds, against the live version's openbelt.json, to what leaves OpenBelt or who gets in: a host its functions
 * fetch, a connection they call, a connection tool its pages call, a webhook anyone outside may call, what anyone on the public
 * host reads or runs. A secret's hosts aren't here: widening them
 * stops the secret until it's set again.
 */
export const reachAdded = (live: AppConfig, next: AppConfig): ReadonlyArray<string> => [
  ...(next.network ?? [])
    .filter((host) => !(live.network ?? []).includes(host))
    .map((host) => `"network" host ${host}`),
  ...Object.keys(next.uses ?? {})
    .filter((used) => !Object.keys(live.uses ?? {}).includes(used))
    .map((used) => `"uses" connection ${used}`),
  ...Object.entries(next.tools ?? {})
    .filter(([tool, binding]) => live.tools?.[tool] !== binding)
    .map(([tool]) =>
      Object.hasOwn(live.tools ?? {}, tool)
        ? `"tools" binding for ${tool}`
        : `"tools" tool ${tool}`,
    ),
  ...Object.entries(next.webhooks ?? {})
    .filter(
      ([hook, spec]) =>
        !Object.hasOwn(live.webhooks ?? {}, hook) ||
        JSON.stringify(live.webhooks?.[hook]) !== JSON.stringify(spec),
    )
    .map(([hook]) =>
      Object.hasOwn(live.webhooks ?? {}, hook)
        ? `"webhooks" verification for ${hook}`
        : `"webhooks" entry ${hook}`,
    ),
  ...(next.public !== undefined && JSON.stringify(next.public) !== JSON.stringify(live.public)
    ? [live.public === undefined ? 'a "public" block' : 'a changed "public" block']
    : []),
  ...(next.card === "public" && live.card !== "public" ? ['"card": "public"'] : []),
  ...(!aiEnabledOf(live) && aiEnabledOf(next) ? ['"ai"'] : []),
  ...(!aiWebSearchOf(live) && aiWebSearchOf(next) ? ['"ai" webSearch'] : []),
  ...Object.entries(next.schedules ?? {})
    .filter(([, spec]) => isOwnerSchedule(spec))
    .filter(([fn, spec]) => {
      const prev = live.schedules?.[fn]

      if (!isOwnerSchedule(prev)) return true

      return (
        JSON.stringify(ownerScheduleToolsOf(prev)) !== JSON.stringify(ownerScheduleToolsOf(spec)) ||
        JSON.stringify(ownerScheduleAiOf(prev)) !== JSON.stringify(ownerScheduleAiOf(spec))
      )
    })
    .map(([fn]) =>
      isOwnerSchedule(live.schedules?.[fn])
        ? `changed owner schedule "${fn}"`
        : `owner schedule "${fn}"`,
    ),
]

/** What an agent that may not add reach is told when the version it would make live does. */
export const reachRefusal = (added: ReadonlyArray<string>, by: string) =>
  `making this version live adds to what leaves OpenBelt or who gets in (${added.join(", ")}), and this agent's level stops short of that ("all"). Deploy it into a preview environment (preview: "<name>"), then ${by} makes it live on the app's panel (History), or raises this agent's level to "all" in Settings, Agents.`

export const functionProblems = Effect.fnUntraced(function* (
  files: Map<string, Entry>,
  readBytes: (path: string) => Effect.Effect<Uint8Array | undefined, never, HoldingTurn>,
  vet: (
    functions: ReadonlyArray<{
      readonly name: string
      readonly hash: string
      readonly code: string
    }>,
  ) => Effect.Effect<ReadonlyMap<string, string>, never, HoldingTurn>,
) {
  const configBytes = yield* readBytes(CONFIG)
  const parsed = configBytes === undefined ? undefined : parseConfig(asText(configBytes) ?? "")

  const config = parsed === undefined ? {} : Result.getOrElse(parsed, (): AppConfig => ({}))
  const listed = Object.keys(config.functions ?? {})
  const problems: Array<string> = [...publicProblems(config), ...desktopProblems(config, files)]
  const loadable: Array<{ name: string; hash: string; code: string }> = []

  for (const name of Object.keys(config.schedules ?? {})) {
    if (!listed.includes(name))
      problems.push(
        `openbelt.json schedules "${name}", which isn't one of its functions (${listed.length === 0 ? "it lists none" : listed.join(", ")}): a schedule runs a function, so list it under "functions" with its functions/${name}.js, or take it out of "schedules"`,
      )
  }

  for (const [key, what] of [
    ["webhooks", "a webhook"],
    ["triggers", "a trigger"],
  ] as const) {
    for (const name of Object.keys(config[key] ?? {})) {
      if (!listed.includes(name))
        problems.push(
          `openbelt.json ${key} has "${name}", which isn't one of its functions (${listed.length === 0 ? "it lists none" : listed.join(", ")}): ${what} runs a function of the same name, so list it under "functions" with its functions/${name}.js, or take it out of "${key}"`,
        )
    }
  }

  const network = config.network ?? []
  const declared = secretsOf(config)
  const uses = Object.keys(config.uses ?? {})

  for (const [fn, spec] of Object.entries(config.schedules ?? {})) {
    if (!isOwnerSchedule(spec)) continue

    for (const qualified of ownerScheduleToolsOf(spec)) {
      const conn = qualified.slice(0, qualified.indexOf("."))

      if (!uses.includes(conn))
        problems.push(
          `openbelt.json schedules.${fn} lists tool "${qualified}", whose connection "${conn}" isn't in "uses": add "${conn}" to "uses"`,
        )
    }

    const aiSpec = ownerScheduleAiOf(spec)

    if (aiSpec.enabled && !aiEnabledOf(config))
      problems.push(
        `openbelt.json schedules.${fn} enables "ai", which requires top-level "ai": true in openbelt.json`,
      )

    for (const aiFn of aiSpec.functions) {
      const c = contractOf(config, aiFn)

      if (c === undefined)
        problems.push(
          `openbelt.json schedules.${fn}.ai.functions lists "${aiFn}", which isn't declared in "functions"`,
        )
      else if (c.http !== undefined)
        problems.push(
          `openbelt.json schedules.${fn}.ai.functions lists "${aiFn}", which is an HTTP route and cannot be called by AI`,
        )
      else if (
        Object.hasOwn(config.webhooks ?? {}, aiFn) ||
        Object.hasOwn(config.triggers ?? {}, aiFn)
      )
        problems.push(
          `openbelt.json schedules.${fn}.ai.functions lists "${aiFn}", which is a webhook or trigger and cannot be called by AI`,
        )
    }
  }

  for (const [hook, spec] of Object.entries(config.webhooks ?? {}))
    if (spec.secret !== undefined && !declared.has(spec.secret))
      problems.push(
        `openbelt.json webhooks.${hook} is checked with the app secret ${spec.secret}, which "secrets" doesn't list: declare it, e.g. "secrets": {"${spec.secret}": {"for": "the signing secret the sender shows", "hosts": []}} (hosts [] keeps it from ever leaving in a fetch), then set it with set_secret`,
      )

  for (const [secret, d] of declared) {
    const outside = (d.hosts ?? []).filter((h) => !network.includes(h))

    if (outside.length > 0)
      problems.push(
        `openbelt.json secrets "${secret}" may go to ${outside.join(", ")}, which "network" doesn't list: a secret only goes where a function may fetch, so add ${outside.map((h) => `"${h}"`).join(", ")} to "network"`,
      )
  }

  for (const [key, what] of [
    ["schedules", "a schedule"],
    ["webhooks", "a webhook"],
    ["triggers", "a trigger"],
  ] as const) {
    for (const name of Object.keys(config[key] ?? {})) {
      const contract = contractOf(config, name)

      if (contract?.kind === "query")
        problems.push(
          `openbelt.json ${key} has "${name}", which is a query: a query only reads, so ${what} running it changes nothing. Make it a plain function (drop "kind": "query"), or have ${what} run one that writes`,
        )

      if (contract?.http !== undefined)
        problems.push(
          `openbelt.json ${key} has "${name}", which is an HTTP route ("http": true): ${what} passes JSON input, not a Web Request. Make a separate function for ${what}`,
        )
    }
  }

  for (const name of listed) {
    const path = functionPath(name)
    const entry = files.get(path)
    const bytes = yield* readBytes(path)
    const code = bytes === undefined ? undefined : asText(bytes)

    if (entry === undefined || code === undefined) {
      problems.push(
        `openbelt.json lists the function "${name}", but there's no ${path}: add it, a module like export default async (input, { db, caller }) => { ... }, or take "${name}" out of "functions"`,
      )
      continue
    }

    for (const secret of secretsNamedIn(code))
      if (!declared.has(secret))
        problems.push(
          `${path} uses the secret ${secret}, which openbelt.json doesn't list: add "secrets": {"${secret}": "what it's for"}, deploy, then give the person the link set_secret returns, where they set its value (docs({ page: "functions", section: "Secrets" }))`,
        )

    for (const connection of connectionsNamedIn(code))
      if (!uses.includes(connection))
        problems.push(
          `${path} calls ctx.connections${member(connection)}, which openbelt.json "uses" doesn't list: add "uses": {"${connection}": "why the app needs it"} (the connections tool lists the workspace's connections)`,
        )

    for (const host of hostsFetchedIn(code))
      if (!network.includes(host))
        problems.push(
          `${path} fetches ${host}, which openbelt.json "network" doesn't list, so the fetch would be refused: add "network": [${[...network, host].map((h) => `"${h}"`).join(", ")}]`,
        )

    const write = /collection\(\s*["'`][^"'`]*["'`]\s*\)\s*\.\s*(add|set|update|delete)\s*\(/.exec(
      code,
    )

    if (contractOf(config, name)?.kind === "query" && write !== null)
      problems.push(
        `${path} is a query but its code has ${write[0].replaceAll(/\s/g, "")}...: a query only reads this app's data. If "${name}" writes, sends or books, make it a plain function (drop "kind": "query" from its entry in openbelt.json "functions")`,
      )

    loadable.push({ name, hash: entry.hash, code })
  }

  for (const [name, problem] of yield* vet(loadable))
    problems.push(
      `${functionPath(name)} can't run: ${problem}. A function is a module whose default export is the function: export default async (input, { db, caller }) => { ... }`,
    )

  return problems
})
