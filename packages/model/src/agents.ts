import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { Refused } from "./errors.ts"
import { AppName } from "./ids.ts"
import { PersonRef } from "./people.ts"

/**
 * The apps an agent's sign-in or API token may use, one of three: "every" is every app its person can use, now and later (what
 * a new one gets); "yours" is the apps its person owns, and each one they make later; a list is those apps alone. The agent
 * can't see, open, make or change any other.
 */
export const AgentApps = Schema.Union([
  Schema.Literals(["every", "yours"]),
  Schema.Array(AppName),
]).annotate({
  description:
    'Which apps it may use: "every" (every app you can use, and each one made later; the default), "yours" (the apps you own, and each one you make later), or a list of app names (those alone)',
})

export type AgentApps = typeof AgentApps.Type

/** An agent that may use only some apps: its own ones, or a list. */
type SomeApps = Exclude<AgentApps, "every">

/** Branches on the three kinds of AgentApps. */
export const onApps = <A>(
  apps: AgentApps,
  cases: {
    readonly every: () => A
    readonly yours: () => A
    readonly some: (names: ReadonlyArray<string>) => A
  },
): A => {
  if (apps === "every") return cases.every()

  if (apps === "yours") return cases.yours()

  return cases.some(apps)
}

/** What the person picking sees for each kind of AgentApps. */
export const appsName = (apps: AgentApps) =>
  onApps(apps, {
    every: () => "Every app",
    yours: () => "Your apps",
    some: (names) =>
      names.length === 1 ? "1 app" : `${names.length.toLocaleString("en-US")} apps`,
  })

/** How many apps the person can use, and how many of those they own. */
export type AppCounts = { readonly every: number; readonly yours: number }

/** The line an agent's row in Settings reads as: "2 apps · Write (drafts only)". */
export const dialsLine = (apps: AgentApps, level: AgentLevel) =>
  `${appsName(apps)} · ${LEVELS[level].name}`

/**
 * The apps a token made by an agent holding `within` gets: what it asked for, when that is no more than its own; asking for none,
 * or for every app, gets its own. Anything wider is refused.
 */
export const narrowApps = Effect.fnUntraced(function* (
  asked: AgentApps | undefined,
  within: AgentApps,
) {
  if (within === "every") return asked ?? "every"

  if (asked === undefined || asked === "every" || asked === within) return within

  if (within === "yours")
    return yield* new Refused({
      message:
        'this agent may use only its person\'s own apps, so a token it makes may too: leave apps out, or send "yours"',
    })

  if (asked === "yours") return yield* new Refused({ message: notInApps(within, "your apps") })

  const outside = asked.find((app) => !within.includes(app))

  if (outside !== undefined) return yield* new Refused({ message: notInApps(within, outside) })

  return asked
})

const decodeStoredApps = Schema.decodeUnknownSync(Schema.fromJsonString(AgentApps))

/** AgentApps as a column keeps it: JSON, "every" included. */
export const storedApps = (apps: AgentApps) => JSON.stringify(apps)

export const decodeAgentApps = (stored: string): AgentApps => decodeStoredApps(stored)

/** Which apps a sign-in or token on some apps may use, as a refusal says it. */
export const appsMay = (apps: SomeApps) =>
  apps === "yours"
    ? "may use only the apps its person owns"
    : apps.length === 0
      ? "may use no apps"
      : `may use only ${apps.join(", ")}`

/** What a sign-in or token on some apps is told when it reaches for another. */
export const notInApps = (apps: SomeApps, app: string) =>
  `this agent ${appsMay(apps)}, so not "${app}": the person it acts for changes its apps in Settings, Agents`

export const LIMITED_CANT_MANAGE =
  "an agent limited to some apps can't change any agent's or token's access: the person it acts for does that in Settings, Agents"

export const CONNECTIONS_LIMITED_CANT_MANAGE =
  "an agent with restricted connections can't manage agents, tokens, connections, AI credentials, or workspace settings: the person it acts for changes its connections in Settings, Agents"

/**
 * What an agent's sign-in or API token can do for its person, one step including the ones before it: "look" reads what they may
 * read; "draft" also changes preview environments (drafts); "live" also publishes, and changes live apps and their data; "all"
 * also sets secrets and changes the workspace's people and connections. A person in a browser is "all", and so is a new sign-in
 * or token unless its person picks less.
 */
export const AgentLevel = Schema.Literals(["look", "draft", "live", "all"]).annotate({
  description:
    'What it can do: "look" (Read only), "draft" (Write (drafts only): also change preview environments), "live" (Write: also publish, change live apps and data), "all" (Everything: also secrets, people and connections; the default)',
})

export type AgentLevel = typeof AgentLevel.Type

/** The level a new sign-in or token gets, and one made before levels has. */
export const DEFAULT_LEVEL: AgentLevel = "all"

const decodeLevel = Schema.decodeUnknownOption(AgentLevel)

/** A stored or sent level; anything else (none stored yet) is the default. */
export const levelOf = (stored: string | null | undefined): AgentLevel =>
  Option.getOrElse(decodeLevel(stored), () => DEFAULT_LEVEL)

const LEVEL_RANK: Readonly<Record<AgentLevel, number>> = { look: 0, draft: 1, live: 2, all: 3 }

/** Whether an agent at `level` goes as far as `needs`. */
export const goesTo = (level: AgentLevel, needs: AgentLevel) =>
  LEVEL_RANK[level] >= LEVEL_RANK[needs]

/** Each level as people see it: its name, and what it means. */
export const LEVELS: Readonly<
  Record<AgentLevel, { readonly name: string; readonly about: string }>
> = {
  look: {
    name: "Read only",
    about: "It sees apps, their code and their data. It changes nothing.",
  },
  draft: {
    name: "Write (drafts only)",
    about: "It builds and changes drafts. People who use the app see no change until you publish.",
  },
  live: {
    name: "Write",
    about:
      "It also publishes. It changes the apps people use, and adds, edits and deletes their records.",
  },
  all: { name: "Everything", about: "It also sets secrets, and changes people and connections." },
}

/**
 * The level a token made by an agent at `within` gets: what it asked for, never further than its own; asking for none gets its
 * own.
 */
export const narrowLevel = (asked: AgentLevel | undefined, within: AgentLevel) =>
  asked === undefined
    ? Effect.succeed(within)
    : goesTo(within, asked)
      ? Effect.succeed(asked)
      : Effect.fail(
          new Refused({
            message: `this agent can do "${LEVELS[within].name}", so it can't make a token that does "${LEVELS[asked].name}": the person it acts for does that in Settings, Agents`,
          }),
        )

/** What an agent that doesn't go far enough is told: what it can do, what it tried, and who changes that where. */
export const levelRefusal = (level: AgentLevel, needs: AgentLevel, doing: string, person: string) =>
  `this agent can do "${LEVELS[level].name}", so it can't ${doing}: that needs "${LEVELS[needs].name}". ${person} does it themselves, or changes what this agent can do in Settings, Agents.`

/**
 * What a sign-in or token holds for its person: the apps it may use and how far it goes. A person in a browser (a settings
 * page, an app's panel) holds everything.
 */
export type Held = {
  readonly apps: AgentApps
  readonly level: AgentLevel
  readonly connections?: AgentConnections | undefined
}

export const HOLDS_ALL: Held = { apps: "every", level: "all", connections: "level" }

export const holdsEveryConnection = (held: Held): boolean =>
  held.connections === undefined || held.connections === "level"

export const holdsEverything = (held: Held): boolean =>
  held.apps === "every" && held.level === "all" && holdsEveryConnection(held)

/**
 * What a person chose on a page (dials.ts): level, apps ("every", "yours" or "some") and picked (the names, a line each), as
 * a form sends them.
 */
export const heldFromForm = Effect.fnUntraced(function* (sent: {
  readonly level: string
  readonly apps: string
  readonly picked: string
}) {
  const level = yield* Schema.decodeUnknownEffect(AgentLevel)(sent.level).pipe(
    Effect.mapError(() => new Refused({ message: "pick what the agent can do, then save again" })),
  )

  if (sent.apps === "every" || sent.apps === "yours")
    return { level, apps: sent.apps } satisfies Held

  if (sent.apps !== "some")
    return yield* new Refused({ message: "pick which apps the agent may use, then save again" })

  const picked = yield* Schema.decodeUnknownEffect(Schema.Array(AppName))(
    [
      ...new Set(
        sent.picked
          .split("\n")
          .map((name) => name.trim())
          .filter((name) => name !== ""),
      ),
    ].toSorted(),
  ).pipe(
    Effect.mapError(
      () =>
        new Refused({ message: "those aren't the apps' names: reload the page and pick again" }),
    ),
  )

  return { level, apps: picked } satisfies Held
})

/**
 * What a sign-in may do with one connection: its tools that only read, all its tools, or the tools picked (their names, without
 * the connection's). Never more than its person may: the connection's own levels still apply.
 */
const ConnectionGrant = Schema.Union([
  Schema.Literals(["read", "all"]),
  Schema.Array(Schema.String.check(Schema.isMaxLength(200))),
])

export type ConnectionGrant = typeof ConnectionGrant.Type

/**
 * The connections a sign-in may use: "level" (what one made before this choice has: every connection when its level goes as far
 * as Write, none below it) or each connection it may use, by name; one not named is off.
 */
const AgentConnections = Schema.Union([
  Schema.Literal("level"),
  Schema.Record(Schema.String, ConnectionGrant),
])

export type AgentConnections = typeof AgentConnections.Type

const decodeStoredConnections = Schema.decodeUnknownOption(Schema.fromJsonString(AgentConnections))

/** A sign-in's stored connections; nothing stored (or anything else) is "level". */
export const connectionsOf = (stored: string | null | undefined): AgentConnections =>
  stored === null || stored === undefined || stored === ""
    ? "level"
    : Option.getOrElse(decodeStoredConnections(stored), () => "level" as const)

export const storedConnections = (connections: AgentConnections) =>
  connections === "level" ? null : JSON.stringify(connections)

/** What an agent with `connections` at `level` may do with connection `name`. */
export const grantFor = (
  connections: AgentConnections,
  level: AgentLevel,
  name: string,
): ConnectionGrant | "off" =>
  connections === "level" ? (goesTo(level, "live") ? "all" : "off") : (connections[name] ?? "off")

/** Whether `grant` lets an agent call `tool`, which only reads when `readOnly`. */
export const grantAllows = (grant: ConnectionGrant | "off", tool: string, readOnly: boolean) =>
  grant === "all" ||
  (grant === "read" && readOnly) ||
  (Array.isArray(grant) && grant.includes(tool))

/** What an agent whose grant doesn't take `tool` of connection `label` is told. */
export const grantRefusal = (
  grant: ConnectionGrant | "off",
  label: string,
  tool: string,
  person: string,
) => {
  const why = () => {
    if (grant === "off") return `can't use ${label}`

    if (grant === "read") return `can only read with ${label}, and ${tool} edits`

    return `can use only some of ${label}'s tools, and ${tool} isn't one`
  }

  return `this agent ${why()}: ${person} changes what it can use in Settings, Agents.`
}

export const ApiToken = Schema.Struct({
  id: Schema.String.annotate({ description: 'The id to revoke it by, like "t_1a2b3c4d5e6f"' }),
  person: PersonRef,
  label: Schema.String,
  created: Schema.String,
  expires: Schema.NullOr(Schema.String),
  used: Schema.NullOr(Schema.String),
  apps: AgentApps,
  level: AgentLevel,
  connections: AgentConnections,
})

export type ApiToken = typeof ApiToken.Type
