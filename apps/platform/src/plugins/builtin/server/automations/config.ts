import * as Runtime from "@openbelt/runtime"
import { AppName, PersonId, Refused, WorkspaceId, WorkspaceName } from "@openbelt/model"
import * as Schema from "effect/Schema"
import { readFileSync } from "node:fs"
import { Sources } from "./manifest.ts"
import { Connection } from "./model.ts"

export const Id = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9]{0,20}$/))

const Daily = Schema.Struct({
  id: Id,
  kind: Schema.Literal("agent"),
  output: Schema.optionalKey(Schema.Literals(["text", "app"])),
  sources: Schema.optionalKey(Sources),
  name: Schema.optionalKey(Schema.NonEmptyString),
  instructions: Schema.NonEmptyString,
  days: Schema.optionalKey(
    Schema.Literals(["daily", "weekdays", "mon", "tue", "wed", "thu", "fri", "sat", "sun"]),
  ),
  at: Schema.String.check(Schema.isPattern(/^([01]\d|2[0-3]):[0-5]\d$/)),
  collection: Schema.String,
  connection: Id,
  model: Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9._/-]{1,100}$/)),
})

const Threshold = Schema.Struct({
  id: Id,
  kind: Schema.Literal("threshold"),
  source: AppName,
  sourceId: Schema.NonEmptyString,
  collection: Schema.NonEmptyString,
  document: Schema.NonEmptyString,
  field: Schema.NonEmptyString,
  below: Schema.Finite,
  resetAt: Schema.Finite,
  maxAgeSeconds: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 86400 })),
  target: AppName,
  targetId: Schema.NonEmptyString,
  fn: Schema.NonEmptyString,
  channel: Schema.NonEmptyString,
})

const Config = Schema.Struct({
  workspace: WorkspaceName,
  workspaceId: WorkspaceId,
  owner: PersonId,
  timeZone: Schema.NonEmptyString,
  connections: Schema.Record(Id, Connection),
  routines: Schema.Array(Schema.Union([Daily, Threshold])),
})

export type Config = typeof Config.Type & {
  readonly managed?: boolean
  readonly origin?: string
}

export type Daily = typeof Daily.Type

export type Threshold = typeof Threshold.Type

export type Rule = Config["routines"][number]

export function secret(name: string) {
  const value = Runtime.text(name, "")

  if (!value) throw new Refused({ message: "Missing model credential." })

  return value
}

export function readConfig(path: string) {
  const config = Schema.decodeUnknownSync(Schema.fromJsonString(Config))(
    readFileSync(path, "utf8"),
    { onExcessProperty: "error" },
  )

  new Intl.DateTimeFormat("en-US", { timeZone: config.timeZone }).format()
  const ids = new Set<string>()

  for (const rule of config.routines) {
    if (ids.has(rule.id)) throw new Refused({ message: "Duplicate automation ID." })
    ids.add(rule.id)

    if (rule.kind === "threshold") {
      if (rule.below >= rule.resetAt || rule.sourceId === rule.targetId)
        throw new Refused({ message: "Choose separate apps and a higher reset point." })
    } else {
      if (rule.output === "app" && !rule.collection.trim())
        throw new Refused({ message: "Missing destination collection." })

      if (!rule.instructions.trim()) throw new Refused({ message: "Missing agent instructions." })
      const connection = config.connections[rule.connection]

      if (!Object.hasOwn(config.connections, rule.connection) || !connection)
        throw new Refused({ message: "Missing model connection." })
    }
  }

  return config
}

export const actorKey = (config: Config, rule: Rule) =>
  JSON.stringify([
    config.workspaceId,
    config.owner,
    rule.id,
    ...(config.managed ? ["personal"] : []),
  ])
