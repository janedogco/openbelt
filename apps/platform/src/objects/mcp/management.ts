import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { McpSchema } from "effect/ai"
import {
  OPERATIONS,
  type Json,
  type ManagementAnswer,
  type OperationMethod,
  type Refused,
} from "@openbelt/model"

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

export const openManagement = (call: Call) =>
  OPERATIONS.map((spec) => {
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
      handle: (payload: Json | undefined) =>
        spec.decodeAndRequest(payload).pipe(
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
        ),
    }
  })

export const READONLY_MANAGEMENT_TOOLS: ReadonlySet<string> = new Set(
  OPERATIONS.filter((spec) => spec.readonly).map((spec) => spec.name),
)
