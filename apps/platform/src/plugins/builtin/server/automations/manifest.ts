import { defineOperation, AutomationProvider } from "@openbelt/model"
import * as Schema from "effect/Schema"

export const Sources = Schema.Array(Schema.NonEmptyString.check(Schema.isMaxLength(1024))).check(
  Schema.isMaxLength(5),
)

const change = { id: Schema.NonEmptyString, paused: Schema.Boolean }

const run = { id: Schema.NonEmptyString }

const entry = { id: Schema.NonEmptyString, updated: Schema.Int }

const list = { transcript: Schema.optionalKey(Schema.Struct(entry)) }

const ask = {
  message: Schema.NonEmptyString.check(Schema.isMaxLength(2500)),
  id: Schema.optionalKey(Schema.String),
  draft: Schema.optionalKey(Schema.String),
  timeZone: Schema.optionalKey(Schema.String),
}

const short = Schema.NonEmptyString.check(Schema.isMaxLength(80))

const params = {
  id: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9]{0,20}$/)),
  name: short,
  instructions: Schema.NonEmptyString.check(Schema.isMaxLength(2500)),
  at: Schema.String.check(Schema.isPattern(/^([01]\d|2[0-3]):[0-5]\d$/)),
  timeZone: short,
  days: Schema.Literals(["daily", "weekdays", "mon", "tue", "wed", "thu", "fri", "sat", "sun"]),
  provider: AutomationProvider,
  model: Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9.:_/-]{1,100}$/)),
  collection: Schema.String.check(Schema.isMaxLength(80)),
  sources: Schema.optionalKey(Sources),
  output: Schema.Literals(["text", "app"]),
}

const Plan = Schema.Struct({ ...params, account: Schema.optionalKey(Schema.String) })

export type Plan = typeof Plan.Type

const decode = <S extends Schema.Top>(s: S) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(s), { onExcessProperty: "error" })

export const decodeChange = decode(Schema.Struct(change))

export const decodePlan = decode(Plan)

export const decodeRun = decode(Schema.Struct(run))

export const decodeEntry = decode(Schema.Struct(entry))

export const decodeList = decode(Schema.Struct(list))

export const decodeAsk = decode(Schema.Struct(ask))

const operations = [
  defineOperation({
    name: "automation_save",
    method: "POST",
    route: "me/automations/save",
    usage: "automations save",
    description:
      "Save a schedule by ID (lowercase alphanumeric, letter first, 21 max). Use HH:MM local time, IANA timeZone, a personal provider (opencode is OpenCode Go) and model. Connect that provider before running. Pick a specific account in Automations. Saving works offline. Runs once on each matching day, including today if due. Output text to history (empty collection) or publish to a named app collection (created if missing, returns collection ID and collectionName). Output app generates a complete sandboxed offline HTML page and requires a collection. Optional sources: up to five public HTTPS URLs read on each run. No credentials, redirects or other tools. Requires full access.",
    parameters: params,
  }),
  defineOperation({
    name: "automation_ask",
    method: "POST",
    route: "me/automations/ask",
    usage: "automations ask <message>",
    description:
      "Ask your personal model to draft an automation from a message. Give the id to change an existing one. Reply with draft and message yes to confirm, or refine it. Requires full access.",
    parameters: ask,
  }),
  defineOperation({
    name: "automation_run",
    method: "POST",
    route: "me/automations/run",
    usage: "automations run <id>",
    description:
      "Queue one extra run of an active scheduled agent without changing its schedule. Requires full access.",
    parameters: run,
  }),
  defineOperation({
    name: "automation_retry",
    method: "POST",
    route: "me/automations/retry",
    usage: "automations retry <id> <updated>",
    description:
      "Retry the latest failed run using its updated timestamp from automations_list. Requires full access.",
    parameters: entry,
  }),
  defineOperation({
    name: "automations_list",
    description:
      "List your automations, instructions, pause state and recent runs. Pass transcript with id and updated to read one run's model prompt and response with full access. Listing requires access to all your apps.",
    usage: "automations list",
    route: "me/automations",
    method: "GET",
    parameters: list,
    body: ({ transcript }) => ({ transcript }),
    readonly: true,
  }),
  defineOperation({
    name: "automation_set_paused",
    description:
      "Pause or resume an automation by ID. Resuming checks for due work immediately. Requires full access.",
    usage: "automations set-paused <id> <paused>",
    route: "me/automations/paused",
    method: "POST",
    parameters: change,
  }),
]

export const automationsManifest = {
  id: "automations",
  operations,
  settingsActionParity: {
    "automations/paused": { via: "mcp", tool: "automation_set_paused" },
    "automations/run": { via: "mcp", tool: "automation_run" },
    "automations/retry": { via: "mcp", tool: "automation_retry" },
    "automations/ask": { via: "mcp", tool: "automation_ask" },
  },
} as const
