import {
  isAutomationProvider,
  PersonId,
  Refused,
  WorkspaceId,
  type WorkspaceName,
} from "@openbelt/model"
import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { platformPlugins } from "../../../kernel/index.ts"
import type { WorkspacePorts } from "../../../contracts/index.ts"
import { type Config, Id } from "./config.ts"
import { type Plan, decodePlan } from "./manifest.ts"
import { generator } from "./model.ts"

export type Saved = {
  workspace: WorkspaceName
  plan: Plan
  destination: string
  origin?: string
}

export type Draft = { token: string; message: string; plan: Plan; at: number }

export type Personal = { saved: readonly Saved[]; draft: Draft | null }

export const personal = Runtime.namespaceOf<
  {
    personalAutomations: (
      owner: typeof PersonId.Type,
    ) => Effect.Effect<Personal, never, Runtime.HoldingTurn>
  },
  typeof WorkspaceId.Type
>("WorkspaceDO")

export function configuration(
  workspace: WorkspaceName,
  workspaceId: typeof WorkspaceId.Type,
  owner: typeof PersonId.Type,
  { plan, destination, origin }: Saved,
): Config {
  const { output, provider, account, collection: _collection, timeZone, ...rest } = plan

  const built: Config = {
    workspace,
    workspaceId,
    owner,
    timeZone,
    managed: true,
    connections: { [provider]: { provider, source: "personal", account } },
    routines: [
      {
        ...rest,
        connection: provider,
        kind: "agent",
        output,
        collection: destination,
      },
    ],
  }

  return origin === undefined ? built : { ...built, origin }
}

export const managedKey = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Tuple([WorkspaceId, PersonId, Id, Schema.Literal("personal")])),
)

export const loadManaged = Effect.fnUntraced(function* (
  key: readonly [typeof WorkspaceId.Type, typeof PersonId.Type, string, "personal"],
) {
  const [workspaceId, owner, id] = key
  const { saved } = yield* personal.getByName(workspaceId).personalAutomations(owner)
  const item = saved.find((s) => s.plan.id === id)

  return item ? configuration(item.workspace, workspaceId, owner, item) : undefined
})

export const invalid = () =>
  new Refused({
    message:
      "Provide a valid schedule, IANA time zone, provider and instructions. Apps need a collection. Use up to five public HTTPS sources.",
  })

export const validate = (plan: Plan) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: plan.timeZone }).format()

    for (const source of plan.sources ?? []) {
      const url = new URL(source)

      if (url.protocol !== "https:" || url.username || url.password) return false
    }
  } catch {
    return false
  }

  return (
    !!plan.name.trim() &&
    !!plan.instructions.trim() &&
    (plan.output === "text" || !!plan.collection.trim())
  )
}

export const propose = Effect.fn("automations.propose")(function* (
  ports: WorkspacePorts,
  email: string,
  origin: string,
  previous: Plan | undefined,
  message: string,
  timeZone: string,
) {
  if (!ports.resolveAgent || !platformPlugins.ai().enabled)
    return yield* new Refused({ message: "Connect a personal AI provider first." })
  const result = yield* ports.resolveAgent(email, origin, "/settings/automations")
  const auth = result.ok ? result.auth : null

  const provider =
    auth?.kind === "siwc"
      ? "chatgpt"
      : auth?.kind === "provider" &&
          auth.scope === "personal" &&
          isAutomationProvider(auth.provider)
        ? auth.provider
        : null

  if (!provider)
    return yield* new Refused({
      message: "Choose a supported personal provider in Connections → AI.",
    })

  const defaults = {
    opencode: "glm-5.3-flash",
    chatgpt: "gpt-6-luna",
    openai: "gpt-6-luna",
    openrouter: "openai/gpt-6-luna",
    anthropic: "claude-sonnet-5-5",
    gemini: "gemini-pro-latest",
  }

  const model =
    (auth?.kind === "provider" || auth?.kind === "siwc" ? auth.model : null) ?? defaults[provider]

  const scheduledModel = previous?.provider === provider ? previous.model : model

  const generate = generator({
    connection: { provider, source: "personal" },
    model,
    session: crypto.randomUUID(),
    secret: () => "",
    personal: () => Promise.resolve(result),
    usage: () => {},
  })

  const schema = {
    name: "short display name",
    instructions: "task for each run",
    at: "09:00",
    days: "daily",
    timeZone,
    collection: "",
    output: "text",
    sources: [],
    model: scheduledModel,
  }

  const prompt = [
    "Draft one personal automation. Return ONLY one JSON object with exactly these fields:",
    JSON.stringify(schema),
    "Use 24-hour HH:MM, an IANA time zone and days daily, weekdays, mon, tue, wed, thu, fri, sat or sun. No arbitrary cron. Preserve the existing schedule unless asked to change it.",
    "Output text to history (empty collection) or a named collection. Output app generates a complete offline HTML page with inline JS and CSS in a named collection. Include up to five public HTTPS URLs in sources to read each run. No credentials, other tools or browsing. If impossible return {}. Use model " +
      scheduledModel +
      " on " +
      provider +
      " unless another model on this provider is requested.",
    "Previous draft: " + JSON.stringify(previous ?? null),
    "User request: " + message,
  ].join("\n")

  const answer = yield* Runtime.away(
    Effect.tryPromise({
      try: () => generate(prompt),
      catch: () =>
        new Refused({
          message: "The personal model did not respond. Check your connection and try again.",
        }),
    }),
  )

  const data = yield* Schema.decodeUnknownEffect(
    Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
  )(answer.trim().replace(/^```(?:json)?\s*|\s*```$/gi, "")).pipe(Effect.mapError(invalid))

  const plan = yield* decodePlan(
    JSON.stringify({
      ...data,
      account: previous?.provider === provider ? previous.account : undefined,
      id: previous?.id ?? "a" + crypto.randomUUID().replaceAll("-", "").slice(0, 14),
      provider,
    }),
  ).pipe(
    Effect.mapError(
      () =>
        new Refused({
          message:
            "Try a daily or weekly prompt for text or a self-contained app, optionally with public source URLs.",
        }),
    ),
  )

  if (!validate(plan)) return yield* invalid()

  return plan
})
