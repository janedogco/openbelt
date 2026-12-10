// Dynamic platform-plugin MCP overlay (tools/list, tools/call, prompts/list, prompts/get,
// initialize prompts capability) wired into McpDO's session handler so plugin reloads update
// live without dropping active MCP sessions or allowing built-in tool hijacking.
import { goesTo, type Json, levelRefusal } from "@openbelt/model"
import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import { callsIn } from "../../activity/tool-calls.ts"
import { platformPlugins } from "../../plugins/kernel/index.ts"
import type { McpContext } from "./context.ts"
import { validateJsonSchema } from "./json-schema.ts"
import { disabledManagementOperationReason } from "./management.ts"
import { remote, SESSION } from "./remote.ts"

const decodePromptRpc = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.Union([Schema.String, Schema.Number]),
      method: Schema.Literals(["prompts/list", "prompts/get"]),
      params: Schema.optionalKey(
        Schema.Struct({
          name: Schema.optionalKey(Schema.String),
          arguments: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
        }),
      ),
    }),
  ),
)

const decodeJsonRecord = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Json))

const decodeRpcId = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.Union([Schema.String, Schema.Number]),
    }),
  ),
)

const decodePromptMessages = Schema.decodeUnknownOption(
  Schema.Array(
    Schema.Struct({
      role: Schema.Literals(["user", "assistant"]),
      text: Schema.String,
    }),
  ),
)

const withGuideInstructions = (reply: Json, instructions: string): Json => {
  const top = Option.getOrUndefined(decodeJsonRecord(reply))

  if (top === undefined) return reply

  const res = Option.getOrUndefined(decodeJsonRecord(top["result"]))

  if (res === undefined) return reply

  return {
    ...top,
    result: {
      ...res,
      instructions,
    },
  }
}

const withPromptsCapability = (reply: Json): Json => {
  const top = Option.getOrUndefined(decodeJsonRecord(reply))

  if (top === undefined) return reply

  const res = Option.getOrUndefined(decodeJsonRecord(top["result"]))

  if (res === undefined) return reply

  const caps = Option.getOrUndefined(decodeJsonRecord(res["capabilities"]))

  if (caps === undefined) return reply

  return {
    ...top,
    result: {
      ...res,
      capabilities: {
        ...caps,
        prompts: { listChanged: false },
      },
    },
  }
}

export const openMcpPluginOverlay = (ctx: McpContext, toolNames: ReadonlySet<string>) => {
  const { caller, workspace, isWorkspaceAdmin } = ctx

  const isReservedMcpTool = (name: string) =>
    name === "search" || name === "call" || toolNames.has(name)

  const appendPluginTools = (reply: Json, admin: boolean): Json => {
    const extras = platformPlugins
      .mcpTools()
      .filter((t) => !isReservedMcpTool(t.name) && (!t.adminOnly || admin))
      .map((t) =>
        t.readonly === true
          ? {
              name: t.name,
              description: t.description,
              inputSchema: t.inputSchema,
              annotations: { readOnlyHint: true },
            }
          : {
              name: t.name,
              description: t.description,
              inputSchema: t.inputSchema,
            },
      )

    const top = Option.getOrUndefined(decodeJsonRecord(reply))

    if (top === undefined) return reply

    const res = Option.getOrUndefined(decodeJsonRecord(top["result"]))

    if (res === undefined || !Array.isArray(res["tools"])) return reply

    const visibleTools = res["tools"].filter((entry) => {
      const rec = Option.getOrUndefined(decodeJsonRecord(entry))
      const name = rec?.["name"]

      return !Predicate.isString(name) || disabledManagementOperationReason(name) === undefined
    })

    if (extras.length === 0 && visibleTools.length === res["tools"].length) return reply

    return {
      ...top,
      result: {
        ...res,
        tools: [...visibleTools, ...extras],
      },
    }
  }

  const pluginStorageFor = (pluginId: string) => ({
    get: (key: string) => remote(workspace().pluginKvGet(pluginId, key)).pipe(Effect.orDie),
    set: (key: string, value: Json) =>
      remote(workspace().pluginKvSet(pluginId, key, value)).pipe(Effect.orDie),
    remove: (key: string) => remote(workspace().pluginKvDelete(pluginId, key)).pipe(Effect.orDie),
    list: (prefix?: string, limit?: number) =>
      remote(workspace().pluginKvList(pluginId, prefix, limit)).pipe(Effect.orDie),
  })

  const answerPluginPromptRpc = Effect.fnUntraced(function* (
    body: string,
    claimed: string | undefined,
    trace: string,
  ) {
    const parsed = decodePromptRpc(body)

    if (Option.isNone(parsed)) return undefined

    const rpc = parsed.value
    const headers = claimed === undefined ? undefined : { [SESSION]: claimed }

    if (rpc.method === "prompts/list") {
      const prompts = platformPlugins
        .mcpPrompts()
        .filter((p) => !p.adminOnly || isWorkspaceAdmin())
        .map((p) =>
          p.arguments === undefined
            ? { name: p.name, description: p.description }
            : { name: p.name, description: p.description, arguments: p.arguments },
        )

      return HttpServerResponse.jsonUnsafe(
        { jsonrpc: "2.0", id: rpc.id, result: { prompts } },
        headers === undefined ? undefined : { headers },
      )
    }

    const name = rpc.params?.name ?? ""
    const prompt = platformPlugins.getMcpPrompt(name)

    if (prompt === undefined) {
      return HttpServerResponse.jsonUnsafe(
        { jsonrpc: "2.0", id: rpc.id, error: { code: -32602, message: `Unknown prompt: ${name}` } },
        headers === undefined ? undefined : { headers },
      )
    }

    if (prompt.adminOnly && !isWorkspaceAdmin()) {
      return HttpServerResponse.jsonUnsafe(
        {
          jsonrpc: "2.0",
          id: rpc.id,
          error: { code: -32000, message: `Prompt ${name} requires a workspace admin.` },
        },
        headers === undefined ? undefined : { headers },
      )
    }

    const me = caller()

    if (prompt.level !== undefined && !goesTo(me.level, prompt.level)) {
      return HttpServerResponse.jsonUnsafe(
        {
          jsonrpc: "2.0",
          id: rpc.id,
          error: {
            code: -32000,
            message: levelRefusal(me.level, prompt.level, `use prompt ${name}`, me.user),
          },
        },
        headers === undefined ? undefined : { headers },
      )
    }

    const outcome = yield* Runtime.away(
      Effect.suspend(() =>
        prompt.render(rpc.params?.arguments ?? {}, {
          workspaceId: me.workspace,
          workspaceName: me.workspaceName,
          user: me.user,
          isAdmin: isWorkspaceAdmin(),
          level: me.level,
          apps: me.apps,
          trace,
          storage: pluginStorageFor(prompt.pluginId),
        }),
      ).pipe(
        Effect.flatMap((raw) => {
          const decoded = decodePromptMessages(raw)

          if (Option.isNone(decoded)) {
            return Effect.die(
              new Error(
                `plugin prompt ${name} render() must return an array of { role: "user" | "assistant", text: string }`,
              ),
            )
          }

          return Effect.succeed({ ok: true as const, messages: decoded.value })
        }),
        Effect.catchCause((cause) =>
          Effect.logWarning(`plugin prompt ${name} failed`, cause).pipe(
            Effect.as({
              ok: false as const,
              message: `plugin prompt ${name} failed (trace ${trace})`,
            }),
          ),
        ),
      ),
    )

    if (!outcome.ok) {
      return HttpServerResponse.jsonUnsafe(
        { jsonrpc: "2.0", id: rpc.id, error: { code: -32603, message: outcome.message } },
        headers === undefined ? undefined : { headers },
      )
    }

    return HttpServerResponse.jsonUnsafe(
      {
        jsonrpc: "2.0",
        id: rpc.id,
        result: {
          description: prompt.description,
          messages: outcome.messages.map((m) => ({
            role: m.role,
            content: { type: "text", text: m.text },
          })),
        },
      },
      headers === undefined ? undefined : { headers },
    )
  })

  const answerPluginToolCall = Effect.fnUntraced(function* (
    body: string,
    claimed: string | undefined,
    trace: string,
  ) {
    const calls = callsIn(body)

    if (calls.length !== 1) return undefined

    const call = calls[0]

    if (call === undefined || isReservedMcpTool(call.tool)) return undefined

    const pluginTool = platformPlugins.getMcpTool(call.tool)

    if (pluginTool === undefined) return undefined

    const rpcId = Option.match(decodeRpcId(body), {
      onNone: () => call.id,
      onSome: (parsed) => parsed.id,
    })

    const headers = claimed === undefined ? undefined : { [SESSION]: claimed }

    if (pluginTool.adminOnly && !isWorkspaceAdmin()) {
      return HttpServerResponse.jsonUnsafe(
        {
          jsonrpc: "2.0",
          id: rpcId,
          result: {
            isError: true,
            content: [{ type: "text", text: `${call.tool} requires a workspace admin.` }],
          },
        },
        headers === undefined ? undefined : { headers },
      )
    }

    const me = caller()
    const neededLevel = pluginTool.level ?? "live"

    if (!goesTo(me.level, neededLevel)) {
      return HttpServerResponse.jsonUnsafe(
        {
          jsonrpc: "2.0",
          id: rpcId,
          result: {
            isError: true,
            content: [
              {
                type: "text",
                text: levelRefusal(me.level, neededLevel, `call ${call.tool}`, me.user),
              },
            ],
          },
        },
        headers === undefined ? undefined : { headers },
      )
    }

    const rawArgs = Option.getOrElse(decodeJsonRecord(call.args), () => ({}))
    const argError = validateJsonSchema(pluginTool.inputSchema, rawArgs)

    if (argError !== undefined) {
      return HttpServerResponse.jsonUnsafe(
        {
          jsonrpc: "2.0",
          id: rpcId,
          result: {
            isError: true,
            content: [{ type: "text", text: `${call.tool}: ${argError}` }],
          },
        },
        headers === undefined ? undefined : { headers },
      )
    }

    const outcome = yield* Runtime.away(
      Effect.suspend(() =>
        pluginTool.handle(rawArgs, {
          workspaceId: me.workspace,
          workspaceName: me.workspaceName,
          user: me.user,
          isAdmin: isWorkspaceAdmin(),
          level: me.level,
          apps: me.apps,
          trace,
          storage: pluginStorageFor(pluginTool.pluginId),
        }),
      ).pipe(
        Effect.map((result) => ({ ok: true as const, result })),
        Effect.catchCause((cause) =>
          Effect.logWarning(`plugin tool ${call.tool} failed`, cause).pipe(
            Effect.as({
              ok: false as const,
              detail: `plugin tool ${call.tool} failed (trace ${trace})`,
            }),
          ),
        ),
      ),
    )

    if (!outcome.ok) {
      return HttpServerResponse.jsonUnsafe(
        {
          jsonrpc: "2.0",
          id: rpcId,
          result: {
            isError: true,
            content: [{ type: "text", text: outcome.detail }],
          },
        },
        headers === undefined ? undefined : { headers },
      )
    }

    const structured =
      Predicate.isObject(outcome.result) && !Array.isArray(outcome.result)
        ? outcome.result
        : { value: outcome.result }

    return HttpServerResponse.jsonUnsafe(
      {
        jsonrpc: "2.0",
        id: rpcId,
        result: {
          content: [{ type: "text", text: JSON.stringify(outcome.result) }],
          structuredContent: structured,
        },
      },
      headers === undefined ? undefined : { headers },
    )
  })

  return {
    withGuideInstructions,
    withPromptsCapability,
    appendPluginTools,
    answerPluginPromptRpc,
    answerPluginToolCall,
  }
}
