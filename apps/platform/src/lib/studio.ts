// Shared Studio config, deterministic actor/preview IDs, prompt slugging, and AgentDO RPC types.
// Lives in Layer 1 (`platform-lib`) so McpDO, AgentDO, and Gateway share them with zero import cycles.
import { createHash } from "node:crypto"
import { appNameProblem, isSlug, type Refused, WorkspaceId, WorkspaceName } from "@openbelt/model"
import * as Runtime from "@openbelt/runtime"
import * as Config from "effect/Config"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

export type StudioConfig =
  | { readonly mode: "off" }
  | { readonly mode: "on" }
  | { readonly mode: "allowlist"; readonly workspaces: ReadonlySet<string> }

export const STUDIO_CONFIG: Config.Config<StudioConfig> = Config.String("OPENBELT_STUDIO").pipe(
  Config.withDefault("off"),
  Config.map((raw): StudioConfig => {
    const trimmed = raw.trim().toLowerCase()

    if (trimmed === "" || trimmed === "off" || trimmed === "false" || trimmed === "0")
      return { mode: "off" }

    if (trimmed === "on" || trimmed === "true" || trimmed === "1") return { mode: "on" }

    const workspaces = new Set(
      trimmed
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0),
    )

    return workspaces.size === 0 ? { mode: "off" } : { mode: "allowlist", workspaces }
  }),
)

/** Whether Studio is enabled for a given workspace name. */
export const studioEnabledFor = (config: StudioConfig, workspaceName: string): boolean => {
  if (config.mode === "on") return true

  if (config.mode === "off") return false

  return config.workspaces.has(workspaceName.toLowerCase())
}

/** Whether Studio is enabled for at least one workspace on this server. */
export const studioAnyEnabled = (config: StudioConfig): boolean => config.mode !== "off"

export const agentActorId = (workspaceId: string, personId: string, app: string) =>
  `${workspaceId}/${personId}/${app}`

export const studioPreviewOf = (personId: string, app: string) => {
  const hash = createHash("sha256").update(`${personId}/${app}`).digest("hex").slice(0, 10)

  return `agent-${hash}`
}

const STOP_WORDS = new Set([
  "a",
  "an",
  "the",
  "for",
  "my",
  "our",
  "to",
  "of",
  "and",
  "with",
  "that",
  "this",
  "site",
  "app",
  "web",
  "page",
  "build",
  "make",
  "create",
  "simple",
  "small",
  "new",
])

const slugFromPrompt = (prompt: string): string => {
  const words = prompt
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w))
    .slice(0, 3)

  const candidate = words.join("-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 28)

  if (candidate.length >= 2 && isSlug(candidate) && appNameProblem(candidate) === undefined)
    return candidate

  return `studio-${Math.random().toString(36).slice(2, 6)}`
}

export const slugCandidatesFor = (
  personId: string,
  prompt: string,
): Array<{ readonly app: string; readonly preview: string }> => {
  const base = slugFromPrompt(prompt).replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 28)

  const first =
    base.length >= 2 && isSlug(base) && appNameProblem(base) === undefined
      ? base
      : `studio-${Math.random().toString(36).slice(2, 6)}`

  const candidates: Array<{ readonly app: string; readonly preview: string }> = [
    { app: first, preview: studioPreviewOf(personId, first) },
  ]

  const stem = base.slice(0, 24).replace(/-+$/, "") || "studio"

  for (let n = 2; n <= 20; n += 1) {
    const name = `${stem}-${n}`

    candidates.push({ app: name, preview: studioPreviewOf(personId, name) })
  }

  for (let i = 0; i < 4; i += 1) {
    const name = `${stem.slice(0, 22).replace(/-+$/, "") || "studio"}-${Math.random().toString(36).slice(2, 6)}`

    candidates.push({ app: name, preview: studioPreviewOf(personId, name) })
  }

  return candidates
}

export const AgentAboutSchema = Schema.Struct({
  workspace: Schema.Struct({ id: WorkspaceId, name: WorkspaceName }),
  app: Schema.String,
  person: Schema.Struct({ id: Schema.String, email: Schema.String }),
  origin: Schema.String,
})

export type AgentAbout = typeof AgentAboutSchema.Type

const StudioItemSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("you"),
    id: Schema.String,
    text: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("thought"),
    id: Schema.String,
    text: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("agent"),
    id: Schema.String,
    text: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("step"),
    id: Schema.String,
    tool: Schema.String,
    label: Schema.String,
    failed: Schema.Boolean,
    version: Schema.optionalKey(Schema.String),
    files: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
])

export type StudioItem = typeof StudioItemSchema.Type

export const StudioViewSchema = Schema.Struct({
  app: Schema.String,
  preview: Schema.NullOr(Schema.String),
  state: Schema.Literals(["idle", "working"]),
  step: Schema.NullOr(Schema.String),
  runningTool: Schema.NullOr(Schema.String),
  startedAt: Schema.NullOr(Schema.Number),
  text: Schema.String,
  queued: Schema.Array(Schema.String),
  items: Schema.Array(StudioItemSchema),
  draftVersion: Schema.NullOr(Schema.String),
  ended: Schema.NullOr(Schema.String),
  needsConnect: Schema.Boolean,
  connectUrl: Schema.NullOr(Schema.String),
})

export type StudioView = typeof StudioViewSchema.Type

type StudioSayResult =
  | {
      readonly ok: true
      readonly submission: string
      readonly preview: string
      readonly view: StudioView
    }
  | {
      readonly ok: false
      readonly code: "needs_token" | "denied"
      readonly message: string
      readonly connectUrl: string | null
      readonly view: StudioView
    }

export type StudioAgentRpc<R = never> = {
  readonly view: () => Effect.Effect<StudioView, never, R>
  readonly meta: () => Effect.Effect<(AgentAbout & { readonly preview: string }) | null, never, R>
  readonly say: (
    about: AgentAbout,
    text: string,
    requestId: string,
    busy: "steer" | "queue",
  ) => Effect.Effect<StudioSayResult, Refused, R>
  readonly stop: () => Effect.Effect<StudioView, never, R>
  readonly archive: () => Effect.Effect<{ readonly ok: true }, never, R>
}

export const studioAgentNamespace = () => Runtime.namespaceOf<StudioAgentRpc>("AgentDO")
