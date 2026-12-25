import { type Json, newTrace, Refused } from "@openbelt/model"
import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import { fromWeb } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { callerSaid, mcpNameOf } from "../../../../auth/door.ts"
import McpDO from "../../../../objects/mcp/index.ts"
import WorkspaceDO from "../../../../objects/workspace/index.ts"
import { Called, replyOf } from "../studio/agent/agent-protocol.ts"
import type { Config } from "./config.ts"

const apex = Runtime.namespaceOf<{
  workspaceDirectory: (
    known: number,
  ) => Effect.Effect<
    | { kind: "same" }
    | { kind: "changed"; current: ReadonlyArray<{ workspace: string; name: string }> }
  >
}>("ApexDO").getByName("openbelt")

export const identity = Effect.fn("automations.identity")(function* (config: Config) {
  const { workspace, workspaceId, owner } = config
  const directory = yield* apex.workspaceDirectory(-1)

  if (
    directory.kind !== "changed" ||
    (directory.current.find((row) => row.workspace === workspaceId)?.name ??
      String(workspaceId)) !== workspace
  )
    return yield* new Refused({ message: "Check the automation workspace name and ID." })

  const holder = (yield* WorkspaceDO).getByName(workspaceId)
  const { person } = yield* holder.whoami(workspace, owner)

  if (person.id !== owner || person.status !== "active")
    return yield* new Refused({
      message: "Choose an active workspace member to own this automation.",
    })

  return person
})

const Saved = Schema.Struct({ app_id: Schema.String, version: Schema.String })

const Files = Schema.Struct({
  ...Saved.fields,
  files: Schema.Array(Schema.Struct({ path: Schema.String, content: Schema.String })),
})

const readJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))

const mismatch = () =>
  new Refused({ message: "The app changed or the name is occupied. Nothing was overwritten." })

const workspaceOriginOf = (workspace: string, saved?: string): string => {
  const host = Runtime.text("OPENBELT_HOST", "localhost").trim().toLowerCase() || "localhost"
  const httpsPort = Runtime.text("OPENBELT_HTTPS_PORT", "").trim()
  const port = Runtime.port("OPENBELT_PORT", 1337)
  const expectedHost = host === "localhost" ? `${workspace}.localhost` : `${workspace}.${host}`

  if (saved !== undefined && URL.canParse(saved)) {
    const parsed = new URL(saved)

    if (
      parsed.hostname.toLowerCase() === expectedHost &&
      (parsed.protocol === "http:" || parsed.protocol === "https:")
    )
      return parsed.origin
  }

  if (host === "localhost") return `http://${workspace}.localhost:${port}`

  return `https://${workspace}.${host}${httpsPort === "" ? "" : `:${httpsPort}`}`
}

export const openWorkspace = Effect.fn("automations.openWorkspace")(function* (
  config: Config,
  app: string,
) {
  const person = yield* identity(config)
  const workspace = { id: config.workspaceId, name: config.workspace }
  const origin = workspaceOriginOf(workspace.name, config.origin)
  const holder = (yield* WorkspaceDO).getByName(workspace.id)

  const check = {
    person,
    client: "openbelt-automations",
    credential: `automations-${app}`,
    apps: [app],
    level: "live" as const,
    connections: {},
    scopes: ["mcp"],
  }

  const stub = (yield* McpDO).getByName(mcpNameOf(workspace.id, check))

  const recheck = Effect.gen(function* () {
    if ((yield* identity(config)).email !== person.email)
      yield* new Refused({
        message: "The automation owner changed. Check the configuration.",
      })
  })

  const collection = Effect.fnUntraced(function* (id: string) {
    const { list } = yield* holder.appCollections(person.email, { id }, check.apps)
    const target = list[0]

    if (!target)
      return yield* new Refused({
        message: "Destination collection is missing. Restore access or select a new destination.",
      })

    return target
  })

  const publish = Effect.fnUntraced(function* (
    name: string,
    files: Array<{ path: string; content: string }>,
    previous: typeof Saved.Type | null,
  ) {
    if (name !== app) return yield* mismatch()

    let session: string | undefined
    let id = 0

    const send = Effect.fnUntraced(function* (method: string, params: Json) {
      const headers = new Headers({
        ...callerSaid(workspace, check, origin, newTrace()),
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "OpenBelt-Agent": "automations",
      })

      if (session !== undefined) headers.set("mcp-session-id", session)

      const request = new Request(origin + "/mcp", {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
      })

      const response = HttpServerResponse.toWeb(yield* stub.fetch(fromWeb(request)))
      session = response.headers.get("mcp-session-id") ?? session

      const text = yield* Effect.tryPromise(() => response.text()).pipe(
        Effect.mapError(() => new Refused({ message: "Could not read the internal MCP reply." })),
      )

      return Option.getOrUndefined(replyOf(text))?.result
    })

    yield* send("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: check.client, version: "1" },
    })

    if (!session)
      return yield* new Refused({
        message: "Unable to start the automation's internal MCP session.",
      })

    const call = Effect.fnUntraced(function* (tool: "deploy_app" | "app_files", args: Json) {
      const raw = yield* send("tools/call", { name: "call", arguments: { tool, args } })
      const result = Option.getOrUndefined(Schema.decodeUnknownOption(Called)(raw))

      if (!result || result.isError) return undefined

      return result.structuredContent ?? Option.getOrUndefined(readJson(result.content[0]?.text))
    })

    yield* recheck

    const saved =
      previous ??
      Option.getOrUndefined(
        Schema.decodeUnknownOption(Saved)(
          yield* call("deploy_app", { app, files, create_only: true }),
        ),
      )

    const found = yield* holder.appStanding(app, person.id, "yours")

    if (!found?.reached || found.standing !== "manage" || found.record.owner !== person.email)
      return yield* mismatch()

    const current = Option.getOrUndefined(
      Schema.decodeUnknownOption(Files)(yield* call("app_files", { app })),
    )

    if (
      !current ||
      current.app_id !== found.record.id ||
      (saved && (current.app_id !== saved.app_id || current.version !== saved.version)) ||
      current.files.length !== files.length ||
      files.some(
        (file) => !current.files.some((f) => f.path === file.path && f.content === file.content),
      )
    )
      return yield* mismatch()

    return { app_id: current.app_id, version: current.version }
  })

  const assign = Effect.fnUntraced(function* (key: string, name: string, expectedAppId: string) {
    if (name !== app) yield* mismatch()
    yield* recheck
    yield* holder.changeCollection(
      person.email,
      { type: "assign", apps: check.apps, add: [key], remove: [] },
      check.apps,
      expectedAppId,
    )

    if (!(yield* collection(key)).apps.includes(app))
      yield* new Refused({ message: "Unable to verify collection membership." })
  })

  return { identity: { workspace_id: workspace.id, person }, origin, collection, publish, assign }
})
