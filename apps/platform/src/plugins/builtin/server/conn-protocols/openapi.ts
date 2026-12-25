import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as YAML from "yaml"
import { type Json, Refused } from "@openbelt/model"
import type {
  ConnectionProtocolAdapter,
  ProtocolAuth,
  ProtocolParam,
  ProtocolRead,
  ProtocolTool,
} from "../../../contracts/catalog.ts"
import { isNode, list, MAX_INPUT_CHARS, type Node, node, pick, short, text } from "./shared.ts"

const parse = (body: string) =>
  Effect.try({
    try: (): Json => (body.trimStart().startsWith("{") ? JSON.parse(body) : YAML.parse(body)),
    catch: (cause) =>
      new Refused({
        message: `the spec isn't JSON or YAML (${cause instanceof Error ? cause.message.slice(0, 200) : "unreadable"}): send an OpenAPI 3 or Swagger 2 document`,
      }),
  })

const METHODS = ["get", "put", "post", "delete", "patch", "head", "options"] as const

const READ_METHODS = new Set(["get", "head", "options"])

const NOISE = new Set(["example", "examples", "xml", "externalDocs", "discriminator"])

const REF_DEPTHS = [5, 3, 2, 1]

const pointer = (root: Json, ref: string): Json | undefined => {
  let at: Json | undefined = root

  for (const raw of ref.slice(2).split("/")) {
    const part = decodeURIComponent(raw.replaceAll("~1", "/").replaceAll("~0", "~"))

    at = isNode(at) ? at[part] : Array.isArray(at) ? at[Number(part)] : undefined
  }

  return at
}

const resolve = (
  value: Json,
  root: Json,
  depth: number,
  seen: ReadonlyArray<string> = [],
): Json => {
  if (Array.isArray(value)) return value.map((v) => resolve(v, root, depth, seen))

  if (!isNode(value)) return value

  const ref = text(value["$ref"])

  if (ref !== undefined) {
    const name = ref.split("/").at(-1) ?? ref

    if (!ref.startsWith("#/")) return { description: `${name} (an outside $ref, not read)` }

    if (seen.includes(ref)) return { type: "object", description: `${name} (recursive: as above)` }

    if (seen.length >= depth) return { type: "object", description: `${name} (not expanded)` }

    return resolve(pointer(root, ref) ?? {}, root, depth, [...seen, ref])
  }

  return Object.fromEntries(
    Object.entries(value).flatMap(([k, v]) =>
      NOISE.has(k) || k.startsWith("x-") ? [] : [[k, resolve(v, root, depth, seen)] as const],
    ),
  )
}

const toolName = (raw: string) =>
  raw
    .replace(/[^A-Za-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/_+/g, "_")
    .slice(0, 64) || "operation"

const authOf = (spec: Node): ProtocolAuth | undefined => {
  const schemes = Object.values(
    node(node(spec["components"])["securitySchemes"] ?? spec["securityDefinitions"]),
  ).map(node)

  const ranked = [
    ...schemes.filter((s) => s["type"] === "apiKey"),
    ...schemes.filter((s) => s["type"] !== "apiKey"),
  ]

  for (const s of ranked) {
    const name = text(s["name"])

    if (
      s["type"] === "apiKey" &&
      name !== undefined &&
      (s["in"] === "header" || s["in"] === "query")
    )
      return s["in"] === "header" ? { in: "header", name, prefix: "" } : { in: "query", name }

    if (s["type"] === "http" && text(s["scheme"])?.toLowerCase() === "basic")
      return { in: "header", name: "authorization", prefix: "Basic " }

    if (s["type"] === "http" || s["type"] === "oauth2" || s["type"] === "openIdConnect")
      return { in: "header", name: "authorization", prefix: "Bearer " }
  }

  return undefined
}

const baseOf = (spec: Node, from: string | undefined): string | undefined => {
  const server = node(list(spec["servers"])[0])
  const url = text(server["url"])

  if (url !== undefined) {
    const vars = node(server["variables"])

    const filled = url.replace(
      /\{([^}]+)\}/g,
      (_, v: string) => text(node(vars[v])["default"]) ?? v,
    )

    if (URL.canParse(filled)) return filled

    return from !== undefined && URL.canParse(filled, from) ? new URL(filled, from).href : undefined
  }

  const host = text(spec["host"])

  if (host === undefined) return undefined

  const scheme = list(spec["schemes"]).includes("https")
    ? "https"
    : (text(list(spec["schemes"])[0]) ?? "https")

  return `${scheme}://${host}${text(spec["basePath"]) ?? ""}`
}

const paramSchema = (p: Node): Node => {
  const schema = p["schema"]

  const own = isNode(schema)
    ? schema
    : Object.fromEntries(
        Object.entries(p).filter(([k]) => !["name", "in", "required", "description"].includes(k)),
      )

  const about = text(p["description"])

  if (about === undefined) return own

  return Object.fromEntries([...Object.entries(own), ["description", short(about, 300)]])
}

const bodyOf = (op: Node, params: ReadonlyArray<Node>) => {
  const swagger = params.find((p) => p["in"] === "body")

  if (swagger !== undefined)
    return {
      type: "json" as const,
      schema: node(swagger["schema"]),
      required: swagger["required"] === true,
    }

  const form = params.filter((p) => p["in"] === "formData")

  if (form.length > 0)
    return {
      type: "form" as const,
      schema: {
        type: "object",
        properties: Object.fromEntries(form.map((p) => [text(p["name"]) ?? "", paramSchema(p)])),
      },
      required: form.some((p) => p["required"] === true),
    }

  const request = node(op["requestBody"])
  const content = node(request["content"])
  const types = Object.keys(content)
  const required = request["required"] === true
  const jsonType = types.find((t) => t.includes("json"))

  if (jsonType !== undefined)
    return { type: "json" as const, schema: node(node(content[jsonType])["schema"]), required }

  const formType = types.find((t) => t === "application/x-www-form-urlencoded")

  if (formType !== undefined)
    return { type: "form" as const, schema: node(node(content[formType])["schema"]), required }

  if (types.length > 0)
    return {
      type: "text" as const,
      schema: { type: "string", description: `the body, sent as ${types[0]}` },
      required,
    }

  return undefined
}

const OWN_HEADERS = new Set([
  "accept",
  "content-type",
  "authorization",
  "user-agent",
  "content-length",
])

const operationTool = (
  spec: Node,
  auth: ProtocolAuth | undefined,
  path: string,
  method: (typeof METHODS)[number],
  raw: Node,
  shared: ReadonlyArray<Json>,
  name: string,
  tags: ReadonlyArray<string>,
  depth: number,
): ProtocolTool => {
  const op = node(resolve(raw, spec, depth))
  const params = [...list(resolve(shared, spec, depth)), ...list(op["parameters"])].map(node)

  const unique = params.filter(
    (p, i) => params.findLastIndex((q) => q["name"] === p["name"] && q["in"] === p["in"]) === i,
  )

  const sent = unique.flatMap((p) => {
    const named = text(p["name"])
    const where = p["in"]

    if (named === undefined) return []

    const header =
      where === "header" &&
      !OWN_HEADERS.has(named.toLowerCase()) &&
      !(auth?.in === "header" && auth.name.toLowerCase() === named.toLowerCase())

    const place: ProtocolParam["in"] | undefined =
      where === "path" ? "path" : where === "query" ? "query" : header ? "header" : undefined

    return place === undefined ? [] : [{ p, name: named, in: place }]
  })

  const names = sent.map((p) => p.name)
  const properties: Record<string, Json> = {}
  const required: Array<string> = []
  const bound: Array<ProtocolParam> = []

  for (const p of sent) {
    const key =
      names.filter((n) => n === p.name).length > 1 && p.in !== "path" ? `${p.in}_${p.name}` : p.name

    properties[key] = paramSchema(p.p)
    bound.push({ key, name: p.name, in: p.in })

    if (p.p["required"] === true || p.in === "path") required.push(key)
  }

  const body = bodyOf(op, unique)

  if (body !== undefined) {
    properties["body"] = body.schema

    if (body.required) required.push("body")
  }

  const summary = text(op["summary"]) ?? short(text(op["description"]) ?? "", 160)
  const readOnly = READ_METHODS.has(method)
  const verb = `${method.toUpperCase()} ${path}`
  const about = text(op["description"])

  return {
    name,
    description: `${summary === "" ? verb : `${summary} (${verb})`}${about === undefined || about === summary ? "" : `\n${about.slice(0, 1500)}`}`,
    inputSchema: { type: "object", properties, required, additionalProperties: false },
    annotations: { readOnlyHint: readOnly, title: summary, tags },
    readOnly,
    tags,
    binding: {
      kind: "http",
      method: method.toUpperCase(),
      path,
      params: bound,
      body: body?.type ?? null,
      required,
    },
  }
}

const operationsOf = (spec: Node) => {
  const found: Array<{
    readonly path: string
    readonly method: (typeof METHODS)[number]
    readonly raw: Node
    readonly shared: ReadonlyArray<Json>
    readonly name: string
    readonly tags: ReadonlyArray<string>
  }> = []

  const taken = new Set<string>()

  for (const [path, item] of Object.entries(node(spec["paths"]))) {
    const shared = list(node(item)["parameters"])

    for (const method of METHODS) {
      const raw = node(item)[method]

      if (!isNode(raw)) continue

      const base = toolName(text(raw["operationId"]) ?? `${method}_${path}`)
      let name = base

      for (let n = 2; taken.has(name); n++) name = `${base}_${n}`

      taken.add(name)

      const tags = list(raw["tags"]).flatMap((t) => Option.toArray(Option.fromUndefinedOr(text(t))))

      found.push({ path, method, raw, shared, name, tags })
    }
  }

  return found
}

const GOOGLE_SCOPE = "https://www.googleapis.com/auth/"

/** A scope as a tag: Google's without its prefix (`gmail.send`), any other as it is. */
const scopeTag = (scope: string) =>
  scope.startsWith(GOOGLE_SCOPE) ? scope.slice(GOOGLE_SCOPE.length) : scope

/** Discovery's `$ref: "Event"` names a schema of its own: OpenAPI's is a pointer to it. */
const discoverySchema = (value: Json): Json => {
  if (Array.isArray(value)) return value.map(discoverySchema)

  if (!isNode(value)) return value

  return Object.fromEntries(
    Object.entries(value).flatMap(([k, v]) => {
      if (k === "$ref" && Predicate.isString(v)) return [[k, `#/components/schemas/${v}`] as const]

      // Draft 3's per-property `required: true` isn't OpenAPI's list; annotations say which
      // methods need a field, which the description says too.
      if (k === "id" || k === "annotations" || (k === "required" && !Array.isArray(v))) return []

      return [[k, discoverySchema(v)] as const]
    }),
  )
}

const discoveryParam = (name: string, p: Node): Node => {
  const own: Record<string, Json> = {}

  for (const k of ["type", "format", "enum", "default", "pattern", "minimum", "maximum"])
    if (p[k] !== undefined) own[k] = p[k] ?? null

  const about = text(p["description"])

  return Object.fromEntries([
    ["name", name],
    ["in", p["location"] === "path" ? "path" : "query"],
    ["required", p["required"] === true || p["location"] === "path"],
    ["schema", p["repeated"] === true ? { type: "array", items: own } : own],
    ...(about === undefined ? [] : [["description", about] as const]),
  ])
}

/**
 * A Google Discovery document (googleapis.com/discovery/v1/apis/<api>/<version>/rest) as the
 * OpenAPI document it describes: each method an operation named by its id
 * (`calendar.events.list`), tagged with the scopes that allow it (`calendar.readonly`), so an
 * entry's groups take what its sign-in can do. Google publishes no OpenAPI for its APIs.
 *
 * Methods of different resources can share one path (Gemini's `models.generateContent` and
 * `tunedModels.generateContent` are both `POST {+model}:generateContent`): they become one
 * operation, named by the shortest id, whose path parameters take any of their patterns.
 */
const fromDiscovery = (doc: Node): Node => {
  const paths: Record<string, Record<string, Json>> = {}
  const alike = new Map<string, Array<Node>>()

  const visit = (resource: Node) => {
    for (const method of Object.values(node(resource["methods"])).map(node)) {
      const key = `${text(method["httpMethod"])} ${text(method["path"])}`

      alike.set(key, [...(alike.get(key) ?? []), method])
    }

    for (const child of Object.values(node(resource["resources"])).map(node)) visit(child)
  }

  visit(doc)

  for (const group of alike.values()) {
    const [method = {}] = group.toSorted(
      (a, b) => (text(a["id"]) ?? "").length - (text(b["id"]) ?? "").length,
    )

    const path = text(method["path"])
    const verb = text(method["httpMethod"])?.toLowerCase()

    if (path === undefined || verb === undefined) continue

    const parameters = Object.entries(node(method["parameters"])).map(([name, raw]) => {
      const p = node(raw)
      const patterns = group.map((m) => text(node(node(m["parameters"])[name])["pattern"]))
      const distinct = [...new Set(patterns)]

      if (distinct.length === 1) return discoveryParam(name, p)

      // One method takes any value: so does the operation.
      const pattern = patterns.includes(undefined) ? [] : [["pattern", distinct.join("|")]]
      const rest = Object.entries(p).filter(([k]) => k !== "pattern")

      return discoveryParam(name, Object.fromEntries([...rest, ...pattern]))
    })

    const request = text(node(method["request"])["$ref"])
    const about = text(method["description"])

    const scopes = group.flatMap((m) =>
      list(m["scopes"]).flatMap((s) => (Predicate.isString(s) ? [scopeTag(s)] : [])),
    )

    const body = {
      required: true,
      content: { "application/json": { schema: { $ref: `#/components/schemas/${request}` } } },
    }

    const operation = Object.fromEntries([
      ["operationId", text(method["id"]) ?? `${verb} ${path}`],
      ["tags", [...new Set(scopes)]],
      ["parameters", parameters],
      ["responses", {}],
      ...(about === undefined ? [] : [["description", about] as const]),
      ...(request === undefined ? [] : [["requestBody", body] as const]),
    ])

    // `{+name}` (RFC 6570 reserved expansion) keeps the value's slashes: callApi reads the `+`.
    paths[`/${path}`] = { ...paths[`/${path}`], [verb]: operation }
  }

  return {
    openapi: "3.0.3",
    info: {
      title: text(doc["title"]) ?? text(doc["name"]) ?? "",
      version: text(doc["version"]) ?? "",
    },
    servers: [{ url: `${text(doc["rootUrl"]) ?? ""}${text(doc["servicePath"]) ?? ""}` }],
    components: {
      securitySchemes: { oauth2: { type: "oauth2" } },
      schemas: node(discoverySchema(doc["schemas"] ?? {})),
    },
    paths,
  }
}

const RESERVED_SPEC_HEADERS = new Set(["authorization", "host", "content-type", "content-length"])

const specHeadersOf = (spec: Node): Readonly<Record<string, string>> | undefined => {
  const raw = spec["x-openbelt-headers"]

  if (!isNode(raw)) return undefined

  const out: Record<string, string> = {}
  let count = 0

  for (const [k, v] of Object.entries(raw)) {
    const val = text(v)

    if (val === undefined || RESERVED_SPEC_HEADERS.has(k.toLowerCase())) continue

    out[k] = val
    count += 1
  }

  return count === 0 ? undefined : out
}

const readOpenApi = Effect.fnUntraced(function* (
  body: string,
  from: string | undefined,
  baseOverride: string | undefined,
  connection: string,
  tags: ReadonlyArray<string> | null,
) {
  const parsed = yield* parse(body)

  const spec =
    isNode(parsed) && text(parsed["discoveryVersion"]) !== undefined
      ? fromDiscovery(parsed)
      : parsed

  if (!isNode(spec) || (text(spec["openapi"]) === undefined && text(spec["swagger"]) === undefined))
    return yield* new Refused({
      message:
        `that isn't an OpenAPI document or a Google Discovery document: it has no "openapi" (3.x), "swagger" (2.0) or "discoveryVersion" field. ${isNode(spec) && "data" in spec ? "A GraphQL endpoint is added with kind graphql." : ""}`.trim(),
    })

  if (!isNode(spec["paths"]) || Object.keys(spec["paths"]).length === 0)
    return yield* new Refused({ message: "the spec has no paths, so no operations to call" })

  const auth = authOf(spec)
  const found = yield* pick(connection, operationsOf(spec), tags)

  const tools = found.map((o) => {
    const at = (depth: number) =>
      operationTool(spec, auth, o.path, o.method, o.raw, o.shared, o.name, o.tags, depth)

    for (const depth of REF_DEPTHS) {
      const tool = at(depth)

      if (JSON.stringify(tool.inputSchema).length <= MAX_INPUT_CHARS) return tool
    }

    return at(0)
  })

  const headers = specHeadersOf(spec)

  const read: ProtocolRead = {
    tools,
    base: baseOverride !== undefined && baseOverride !== "" ? baseOverride : baseOf(spec, from),
    auth,
    headers,
    title: text(node(spec["info"])["title"]) ?? "",
  }

  return read
})

export const openApiProtocolAdapter: ConnectionProtocolAdapter = {
  id: "conn-openapi",
  kind: "openapi",
  read: (specText, specUrl, baseOverride, options) =>
    readOpenApi(
      specText,
      specUrl,
      baseOverride,
      options?.connection ?? "connection",
      options?.tags === undefined ? null : options.tags,
    ),
}
