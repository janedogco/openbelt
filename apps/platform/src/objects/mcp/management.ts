import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { McpSchema } from "effect/ai"
import {
  OPERATIONS,
  type AnyOperationSpec,
  type Json,
  type ManagementAnswer,
  type OperationMethod,
  type Refused,
} from "@openbelt/model"
import { platformPlugins } from "../../plugins/kernel/index.ts"

type CliCommand = {
  readonly usage: string
  readonly summary: string
  workspace?: boolean
  secretEndpoint?: string
}

type Call = (
  route: string,
  method: OperationMethod,
  text: string,
) => Effect.Effect<ManagementAnswer, Refused>

const object = Schema.Record(Schema.String, Schema.Json)

const inputJson = Schema.decodeUnknownSync(McpSchema.ToolJson)

const outputJson = Schema.decodeUnknownSync(McpSchema.ToolOutputJson)(
  Schema.toJsonSchemaDocument(object).schema,
)

export const disabledManagementOperationReason = (name: string): string | undefined => {
  if (name.startsWith("scim_") && !platformPlugins.scim().enabled) {
    return "SCIM directory sync is disabled on this server."
  }

  if (name.startsWith("ai_") && !platformPlugins.ai().enabled) {
    return "AI runtime is disabled on this server."
  }

  if (name.startsWith("owner_schedule_") && !platformPlugins.ownerSchedules().enabled) {
    return "Owner-authorized schedules are disabled on this server."
  }

  if (
    (name.startsWith("connection_") ||
      name.startsWith("agent_connection_") ||
      name.startsWith("agent_tool")) &&
    !platformPlugins.connections().enabled
  ) {
    return "External connections are disabled on this server."
  }

  return undefined
}

const allOperations = (): ReadonlyArray<AnyOperationSpec> => [
  ...OPERATIONS,
  ...platformPlugins.operations(),
]

export const openManagement = (call: Call) =>
  allOperations().map((spec) => {
    const command: CliCommand = {
      usage: spec.usage,
      summary: spec.description.split(". ")[0] ?? spec.description,
    }

    if (spec.workspace) command.workspace = true

    if (spec.secretEndpoint !== undefined) command.secretEndpoint = spec.secretEndpoint

    const tool = new McpSchema.Tool({
      name: spec.name,
      description: spec.description,
      inputSchema: inputJson({
        type: "object",
        ...Schema.toJsonSchemaDocument(spec.schema).schema,
        additionalProperties: false,
      }),
      outputSchema: outputJson,
      annotations: { readOnlyHint: spec.readonly },
      _meta: {
        "openbelt/cli": [command],
      },
    })

    return {
      tool,
      admin: spec.admin,
      emailSignIn: spec.emailSignIn,
      handle: (payload: Json | undefined) => {
        const disabled = disabledManagementOperationReason(spec.name)

        if (disabled !== undefined) {
          return Effect.succeed(
            new McpSchema.CallToolResult({
              isError: true,
              structuredContent: { error: disabled, code: "refused" },
              content: [
                { type: "text", text: JSON.stringify({ error: disabled, code: "refused" }) },
              ],
            }),
          )
        }

        return spec.decodeAndRequest(payload).pipe(
          Effect.flatMap((request) => call(request.route, request.method, request.text)),
          Effect.map(
            (answer) =>
              new McpSchema.CallToolResult({
                isError: answer.status >= 400,
                structuredContent: answer.body,
                content: [{ type: "text", text: JSON.stringify(answer.body) }],
              }),
          ),
          Effect.catchTag("Refused", (cause) =>
            Effect.succeed(
              new McpSchema.CallToolResult({
                isError: true,
                structuredContent: { error: cause.message, code: "refused" },
                content: [
                  { type: "text", text: JSON.stringify({ error: cause.message, code: "refused" }) },
                ],
              }),
            ),
          ),
        )
      },
    }
  })

let cachedReadonlyManagementTools: ReadonlySet<string> | undefined

export const readonlyManagementTools = (): ReadonlySet<string> => {
  if (cachedReadonlyManagementTools === undefined) {
    const names = new Set<string>()

    for (const spec of allOperations()) {
      if (spec.readonly) names.add(spec.name)
    }

    cachedReadonlyManagementTools = names
  }

  return cachedReadonlyManagementTools
}
