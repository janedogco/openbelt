import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import { type Fix, type Json, Refused } from "@openbelt/model"
import { decodeRootArgs, INTROSPECTION, readGraphql, ROOT_ARGS } from "./apis-graphql.ts"
import { readOpenApi } from "./apis-openapi.ts"
import {
  type ApiAuth,
  type ApiTool,
  fetchText,
  isNode,
  list,
  type Node,
  node,
  pick,
  type Read,
  withToken,
} from "./apis-shared.ts"
import { type Reach, redact, withoutToken } from "./upstream-egress.ts"

export { callApi, inputProblem } from "./apis-call.ts"

export {
  type ApiAuth,
  type ApiTool,
  baseProblem,
  BEARER,
  decodeApiSource,
  decodeBinding,
  type Read,
  tagCounts,
} from "./apis-shared.ts"

const withKey = (at: Node, k: string, v: Json): Json =>
  Object.fromEntries([...Object.entries(at).filter(([kk]) => kk !== k), [k, v]])

const requiring = (schema: Json, path: ReadonlyArray<string>): Json => {
  const [key, ...rest] = path

  if (key === undefined || !isNode(schema)) return schema

  const properties = node(schema["properties"])
  const required = list(schema["required"]).flatMap((r) => (Predicate.isString(r) ? [r] : []))

  return rest.length === 0
    ? withKey(schema, "required", required.includes(key) ? required : [...required, key])
    : withKey(
        schema,
        "properties",
        withKey(properties, key, requiring(properties[key] ?? {}, rest)),
      )
}

const fixed = (tool: ApiTool, fix: Fix): ApiTool | undefined => {
  if ("hide" in fix) return undefined

  if ("rename" in fix) return { ...tool, name: fix.rename }

  if ("readOnly" in fix)
    return {
      ...tool,
      readOnly: fix.readOnly,
      annotations: Object.fromEntries([
        ...Object.entries(node(tool.annotations)).filter(([k]) => k !== "readOnlyHint"),
        ["readOnlyHint", fix.readOnly],
      ]),
    }

  const top = fix.require.filter((r) => !r.includes("."))

  return {
    ...tool,
    inputSchema: fix.require.reduce(
      (schema, r) => requiring(schema, r.split(".")),
      tool.inputSchema,
    ),
    binding:
      tool.binding.kind === "http"
        ? {
            ...tool.binding,
            required: [...new Set([...tool.binding.required, ...top])],
          }
        : tool.binding,
  }
}

export const applyFixes = (tools: ReadonlyArray<ApiTool>, fixes: ReadonlyArray<Fix>) => {
  let out = [...tools]
  const unused: Array<Fix> = []

  for (const fix of fixes) {
    if (!out.some((t) => t.name === fix.tool)) {
      unused.push(fix)
      continue
    }

    out = out.flatMap((t) => {
      if (t.name !== fix.tool) return [t]

      const after = fixed(t, fix)

      return after === undefined ? [] : [after]
    })
  }

  return { tools: out, unused }
}

const readPicked = Effect.fnUntraced(function* (
  connection: string,
  kind: "openapi" | "graphql",
  spec: string | null,
  endpoint: string,
  auth: ApiAuth,
  token: string | undefined,
  reach: Reach,
  tags: ReadonlyArray<string> | null,
) {
  if (kind === "graphql") {
    const url = new URL(endpoint)
    const headers = new Headers({ "content-type": "application/json", accept: "application/json" })

    withToken(url, headers, auth, token)

    const ask = (body: Json) =>
      fetchText(
        url.href,
        reach,
        { method: "POST", headers, body: JSON.stringify(body) },
        "the GraphQL schema",
      ).pipe(
        Effect.map((t) => redact(t, token)),
        Effect.mapError(withoutToken(token)),
      )

    const answer = yield* ask({ query: INTROSPECTION })

    const read = yield* readGraphql(answer, endpoint, (root) =>
      Effect.flatMap(ask({ query: ROOT_ARGS, variables: { name: root } }), (said) =>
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
      ),
    )

    const picked: Read = { ...read, tools: yield* pick(connection, read.tools, tags) }

    return picked
  }

  if (spec === null)
    return yield* new Refused({
      message: `${connection} has no spec URL: add it again with spec, the OpenAPI spec's URL`,
    })

  return yield* readOpenApi(
    yield* fetchText(
      spec,
      reach,
      { method: "GET", headers: { accept: "application/json, application/yaml, */*" } },
      "the spec",
    ),
    spec,
    connection,
    tags,
  )
})

export const readSource = Effect.fn("apis.read")(function* (
  connection: string,
  kind: "openapi" | "graphql",
  spec: string | null,
  endpoint: string,
  auth: ApiAuth,
  token: string | undefined,
  reach: Reach,
  tags: ReadonlyArray<string> | null,
  fixes: ReadonlyArray<Fix> = [],
) {
  const read = yield* readPicked(connection, kind, spec, endpoint, auth, token, reach, tags)
  const done: Read = { ...read, tools: applyFixes(read.tools, fixes).tools }

  return done
})
