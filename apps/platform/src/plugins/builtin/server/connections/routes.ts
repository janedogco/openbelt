import { Fields } from "../../../../connections/answers.ts"
import { crossOrigin, json } from "../../../../lib/http.ts"
import AppDO, { cappedBody, CUT_OFF } from "../../../../objects/app/index.ts"
import WorkspaceDO from "../../../../objects/workspace/index.ts"
import type { Json, Workspace } from "@openbelt/model"
import type {
  ConnectionsGatewayDeps,
  ConnectionsGatewayHandle,
} from "../../../contracts/connections.ts"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

const TOOLS_ROUTE = /^(?:_preview\/([^/]+)\/)?_tools(\/call)?$/

const ToolCallBody = Schema.fromJsonString(
  Schema.Struct({
    tool: Schema.String,
    input: Schema.optionalKey(Schema.Json),
    fields: Schema.optionalKey(Fields),
  }),
)

export const openConnectionsGateway = (deps: ConnectionsGatewayDeps): ConnectionsGatewayHandle => {
  const { viewerOf, refererEnv } = deps

  const routeAppTools = Effect.fn("gateway.tools")(function* (
    workspace: Workspace,
    name: string,
    path: string,
    origin: string,
    workspaceOrigin: string,
    trace: string,
  ) {
    const matched = TOOLS_ROUTE.exec(path)

    if (matched === null) return undefined

    const request = yield* HttpServerRequest
    const workspaces = yield* WorkspaceDO
    const apps = yield* AppDO
    const [, under, call] = matched
    const env = under
    const crossed = crossOrigin(request.headers, origin)

    if (crossed !== undefined) {
      const message = `a page of another origin (${crossed}) called "${name}"'s connection tools on ${origin}, so it was refused and nothing ran. Only "${name}"'s own pages call its tools, as whoever is viewing them.`
      const record = yield* workspaces.getByName(workspace.id).app(name)

      if (record !== null)
        yield* apps
          .getByName(record.id)
          .note("warn", trace, `refused ${request.method} /${path}: ${message}`)

      return json(
        {
          error: message,
          code: "cross_origin",
          fix: "Call tools.call from the app's own pages",
          trace,
        },
        403,
      )
    }

    const pathname = call === undefined ? "/_tools" : "/_tools/call"

    const methodAllowed =
      (pathname === "/_tools/call" && request.method === "POST") ||
      (pathname === "/_tools" && request.method === "GET")

    if (!methodAllowed) {
      return json(
        {
          error: `${call === undefined ? "/_tools lists the app's tools (GET)" : "/_tools/call calls one (POST)"}; this was a ${request.method}`,
          code: "method",
          fix: 'Use tools.call and tools.list from "/sdk.js"',
          trace,
        },
        405,
      )
    }

    let asked: {
      readonly tool: string
      readonly input: Json
      readonly fields: ReadonlyArray<string> | undefined
    } | null = null

    if (call !== undefined) {
      // A form can't send JSON, so a page of another origin can't post one here without a preflight.
      if (!(request.headers["content-type"] ?? "").startsWith("application/json")) {
        return json(
          {
            error: "tools.call sends JSON (content-type: application/json)",
            code: "invalid",
            fix: 'Use tools.call from "/sdk.js"',
            trace,
          },
          415,
        )
      }

      const read = yield* cappedBody(request, 256_000)

      if (read.kind === "cut") return json({ error: CUT_OFF, code: "invalid", trace }, 400)

      const body =
        read.kind === "read"
          ? Schema.decodeUnknownOption(ToolCallBody)(new TextDecoder().decode(read.bytes))
          : Option.none()

      if (Option.isNone(body)) {
        return json(
          {
            error: `send {"tool": "<connection>.<tool>", "input": {...}, "fields": ["name", ...] (optional)}${read.kind === "over" ? " under 256 KB" : ""}`,
            code: "invalid",
            fix: 'tools.call("deepwiki.ask_wiki_question", { repoName, question })',
            trace,
          },
          400,
        )
      }

      asked = { tool: body.value.tool, input: body.value.input ?? {}, fields: body.value.fields }
    }

    const who = yield* viewerOf(env !== undefined, new URL(origin).host)
    const test = env !== undefined && who.person !== null ? who.person.email : null
    const from = refererEnv(request.headers["referer"], origin) ?? who.env

    if (who.env !== undefined && env !== undefined && env !== who.env) {
      return json(
        {
          error: `this check session is scoped to preview "${who.env}", so it cannot call "${name}"'s tools in preview "${env}"`,
          code: "not_allowed",
          trace,
        },
        403,
      )
    }

    if (asked !== null && env === undefined && (from !== undefined || who.person !== null)) {
      return json(
        {
          error: `a preview page cannot call "${name}"'s live connection tools`,
          code: "live_from_preview",
          trace,
        },
        403,
      )
    }

    const answer = yield* workspaces
      .getByName(workspace.id)
      .pageTools(
        workspace.name,
        name,
        env,
        who.viewer,
        test,
        who.checkedBy,
        asked,
        trace,
        workspaceOrigin,
        who.readonly || request.headers["x-openbelt-readonly"] === "1",
      )

    return HttpServerResponse.jsonUnsafe(answer.body, {
      status: answer.status,
      headers: { "cache-control": "no-store" },
    })
  })

  return { routeAppTools }
}
