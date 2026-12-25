import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { type Json, Refused } from "@openbelt/model"
import type {
  ConnectionProtocolAdapter,
  ProtocolRead,
  ProtocolTool,
} from "../../../contracts/catalog.ts"
import { type Node, pick, short } from "./shared.ts"

// Two queries, each at most 7 deep (a CDN in front of Countries refuses 8): every type with its
// fields (whose arguments only say whether they're required), then the root types' fields with
// their arguments in full, through __type.
const TYPE_REF =
  "fragment T on __Type { kind name ofType { kind name ofType { kind name ofType { kind name } } } }"

const INTROSPECTION = `query OpenBelt {
  __schema {
    queryType { name } mutationType { name }
    types { kind name description
      fields(includeDeprecated: false) { name description args { name type { kind } } type { ...T } }
      inputFields { name description type { ...T } }
      enumValues(includeDeprecated: false) { name }
    }
  }
}
${TYPE_REF}`

const ROOT_ARGS = `query OpenBeltRoot($name: String!) {
  __type(name: $name) { fields(includeDeprecated: false) { name args { name description type { ...T } } } }
}
${TYPE_REF}`

type TypeRef = {
  readonly kind: string
  readonly name: string | null
  readonly ofType?: TypeRef | null
}

const TypeRef: Schema.Codec<TypeRef> = Schema.Struct({
  kind: Schema.String,
  name: Schema.NullOr(Schema.String),
  ofType: Schema.optionalKey(Schema.NullOr(Schema.suspend((): Schema.Codec<TypeRef> => TypeRef))),
})

const GqlArg = Schema.Struct({
  name: Schema.String,
  description: Schema.NullOr(Schema.String),
  type: TypeRef,
})

type GqlArg = typeof GqlArg.Type

const GqlField = Schema.Struct({
  name: Schema.String,
  description: Schema.NullOr(Schema.String),
  args: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        type: Schema.Struct({ kind: Schema.String }),
      }),
    ),
  ),
  type: TypeRef,
})

const RootArgs = Schema.Struct({
  data: Schema.Struct({
    __type: Schema.Struct({
      fields: Schema.Array(Schema.Struct({ name: Schema.String, args: Schema.Array(GqlArg) })),
    }),
  }),
})

const decodeRootArgs = Schema.decodeUnknownOption(Schema.fromJsonString(RootArgs))

const GqlType = Schema.Struct({
  kind: Schema.String,
  name: Schema.String,
  description: Schema.NullOr(Schema.String),
  fields: Schema.NullOr(Schema.Array(GqlField)),
  inputFields: Schema.NullOr(Schema.Array(GqlField)),
  enumValues: Schema.NullOr(Schema.Array(Schema.Struct({ name: Schema.String }))),
})

type GqlType = typeof GqlType.Type

const Introspected = Schema.Struct({
  data: Schema.Struct({
    __schema: Schema.Struct({
      queryType: Schema.NullOr(Schema.Struct({ name: Schema.String })),
      mutationType: Schema.NullOr(Schema.Struct({ name: Schema.String })),
      types: Schema.Array(GqlType),
    }),
  }),
})

const decodeIntrospected = Schema.decodeUnknownOption(Schema.fromJsonString(Introspected))

const written = (t: TypeRef): string =>
  t.kind === "NON_NULL" && t.ofType
    ? `${written(t.ofType)}!`
    : t.kind === "LIST" && t.ofType
      ? `[${written(t.ofType)}]`
      : (t.name ?? "?")

const named = (t: TypeRef): TypeRef => (t.ofType ? named(t.ofType) : t)

const SCALARS = {
  Int: "integer",
  Float: "number",
  Boolean: "boolean",
  String: "string",
  ID: "string",
} satisfies Readonly<Record<string, string>>

const described = (schema: Node, about: string | null, n: number): Node => {
  if (about === null || about === "") return schema

  return Object.fromEntries([...Object.entries(schema), ["description", short(about, n)]])
}

const inputSchema = (t: TypeRef, types: ReadonlyMap<string, GqlType>, depth = 0): Node => {
  if (t.kind === "NON_NULL" && t.ofType) return inputSchema(t.ofType, types, depth)

  if (t.kind === "LIST" && t.ofType)
    return { type: "array", items: inputSchema(t.ofType, types, depth) }

  const type = t.name === null ? undefined : types.get(t.name)

  if (type?.kind === "ENUM")
    return { type: "string", enum: (type.enumValues ?? []).map((v) => v.name) }

  if (type?.kind === "INPUT_OBJECT" && depth < 3)
    return {
      type: "object",
      properties: Object.fromEntries(
        (type.inputFields ?? []).map((f) => [
          f.name,
          described(inputSchema(f.type, types, depth + 1), f.description, 200),
        ]),
      ),
    }

  const scalar = Object.entries(SCALARS).find(([name]) => name === t.name)?.[1]

  return { type: scalar ?? "string", description: t.name ?? "" }
}

const SELECT_MAX = 40

const selectionOf = (t: TypeRef, types: ReadonlyMap<string, GqlType>, depth = 0): string => {
  const type = named(t).name === null ? undefined : types.get(named(t).name ?? "")

  if (type === undefined || (type.kind !== "OBJECT" && type.kind !== "INTERFACE")) return ""

  const fields = (type.fields ?? []).filter(
    (f) => !(f.args ?? []).some((a) => a.type.kind === "NON_NULL"),
  )

  const parts: Array<string> = []

  for (const f of fields) {
    if (parts.length >= SELECT_MAX) break

    const inner = types.get(named(f.type).name ?? "")

    if (inner === undefined || inner.kind === "SCALAR" || inner.kind === "ENUM") parts.push(f.name)
    else if (depth < 1 && (inner.kind === "OBJECT" || inner.kind === "INTERFACE")) {
      const sub = selectionOf(f.type, types, depth + 1)

      if (sub !== "") parts.push(`${f.name} ${sub}`)
    }
  }

  return parts.length === 0 ? "{ __typename }" : `{ ${parts.join(" ")} }`
}

const readGraphql = Effect.fnUntraced(function* (
  answer: string,
  endpoint: string,
  connection: string,
  tags: ReadonlyArray<string> | null,
  query: ((body: Json) => Effect.Effect<string, Refused>) | undefined,
) {
  if (query === undefined)
    return yield* new Refused({
      message: `${endpoint}: GraphQL introspection requires a query callback`,
    })

  const got = decodeIntrospected(answer)

  if (Option.isNone(got))
    return yield* new Refused({
      message: `${endpoint} didn't answer GraphQL introspection with a schema (${answer.replace(/\s+/g, " ").slice(0, 200)}): is it a GraphQL endpoint, with introspection on?`,
    })

  // oxlint-disable-next-line no-underscore-dangle -- GraphQL's own name for it
  const schema = got.value.data.__schema
  const types = new Map(schema.types.map((t) => [t.name, t]))
  const tools: Array<ProtocolTool> = []
  const taken = new Set<string>()

  const rootArgs = (
    root: string,
  ): Effect.Effect<ReadonlyMap<string, ReadonlyArray<GqlArg>>, Refused> =>
    Effect.flatMap(query({ query: ROOT_ARGS, variables: { name: root } }), (said) =>
      Option.match(decodeRootArgs(said), {
        onNone: () =>
          Effect.fail(
            new Refused({
              message: `${endpoint} didn't answer for ${root}'s fields' arguments (${said.replace(/\s+/g, " ").slice(0, 200)})`,
            }),
          ),
        onSome: (r) =>
          // oxlint-disable-next-line no-underscore-dangle -- GraphQL's own name for it
          Effect.succeed(new Map(r.data.__type.fields.map((f) => [f.name, f.args]))),
      }),
    )

  for (const [operation, root] of [
    ["query", schema.queryType?.name],
    ["mutation", schema.mutationType?.name],
  ] as const) {
    if (root === undefined) continue

    const full = yield* rootArgs(root)

    for (const field of types.get(root)?.fields ?? []) {
      const name = taken.has(field.name) ? `${operation}_${field.name}` : field.name

      taken.add(name)

      const args = full.get(field.name) ?? []
      const select = selectionOf(field.type, types)

      const properties: Record<string, Json> = {}

      for (const a of args)
        properties[a.name] = described(inputSchema(a.type, types), a.description, 300)

      if (select !== "")
        properties["select"] = {
          type: "string",
          description: `The fields to return, as a GraphQL selection set; left out: ${select.slice(0, 600)}`,
        }

      const readOnly = operation === "query"

      tools.push({
        name,
        description: `${field.description ? short(field.description, 200) : `The ${operation} field ${field.name}`} (GraphQL ${operation} ${field.name}: ${written(field.type)})${field.description && field.description.length > 200 ? `\n${field.description.slice(0, 1500)}` : ""}`,
        inputSchema: {
          type: "object",
          properties,
          required: args.filter((a) => a.type.kind === "NON_NULL").map((a) => a.name),
          additionalProperties: false,
        },
        annotations: { readOnlyHint: readOnly, tags: [operation] },
        readOnly,
        tags: [operation],
        binding: {
          kind: "graphql",
          operation,
          field: field.name,
          args: args.map((a) => ({ name: a.name, type: written(a.type) })),
          select,
        },
      })
    }
  }

  const pickedTools = yield* pick(connection, tools, tags)

  const read: ProtocolRead = {
    tools: pickedTools,
    base: endpoint,
    auth: undefined,
    title: endpoint,
  }

  return read
})

export const graphqlProtocolAdapter: ConnectionProtocolAdapter = {
  id: "conn-graphql",
  kind: "graphql",
  introspectionQuery: INTROSPECTION,
  read: (specText, specUrl, baseOverride, options) =>
    readGraphql(
      specText,
      baseOverride !== undefined && baseOverride !== "" ? baseOverride : (specUrl ?? ""),
      options?.connection ?? "connection",
      options?.tags === undefined ? null : options.tags,
      options?.query,
    ),
}
