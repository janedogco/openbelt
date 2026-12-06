import {
  type Actor,
  type AgentApps,
  type AgentConnections,
  type AgentLevel,
  DEFAULT_LEVEL,
  goesTo,
  onApps,
  storedApps,
  storedConnections,
} from "@openbelt/model"

/**
 * The door: the one place that answers "may this caller do this to this app?", for every way in (a page, an agent over MCP, code
 * mode, the built-in agent). A caller is three things: who (a person, as they stand to the app), how far (the level of the
 * sign-in or token they came in with), and where (the apps it may use, checked before the app is even looked up). The door
 * answers from what the workspace already keeps (who owns the app, who administers the workspace, who can view the app, the
 * credential's level), so nothing is stored for it and no two ways in can disagree.
 */

/**
 * How a person stands to an app: they manage it (its owner, a workspace admin), it's shared with them (a member, and the app
 * isn't private), or it isn't theirs to see (private, or they aren't in the workspace).
 */
export type Standing = "manage" | "view" | "none"

type Someone = { readonly id: string; readonly email: string; readonly role: string }

type Owned = {
  readonly owner: string
  readonly ownedBy: string | null
  /** True while the app has an active owner-schedule grant: only its owner manages it (admins keep delete and revoke). */
  readonly sealed?: boolean | undefined
}

/** Whether `person` owns the app. An app deployed before people had ids is its owner's by email. */
export const owns = (person: Pick<Someone, "id" | "email">, app: Owned) =>
  app.ownedBy === null ? person.email === app.owner : person.id === app.ownedBy

/** Whether `person` owns the app or administers the workspace (sealed apps allow only their owner). */
const manages = (person: Someone, app: Owned) =>
  app.sealed === true ? owns(person, app) : person.role === "admin" || owns(person, app)

/**
 * Whether an agent holding `apps` for `person` may use the app: every app, the ones its person owns, or the ones listed. `app` is
 * null for a name no app has yet: making it makes it its person's, so "yours" may.
 */
export const reaches = (
  apps: AgentApps,
  person: Pick<Someone, "id" | "email">,
  name: string,
  app: Owned | null,
) =>
  onApps(apps, {
    every: () => true,
    yours: () => app === null || owns(person, app),
    some: (names) => names.includes(name),
  })

/** `reaches` in SQL over the `apps` table as `a`, for the lists an agent reads (app_list, search, skills). */
export const reachedBy = (
  apps: AgentApps,
  person: Pick<Someone, "id" | "email">,
): { readonly where: string; readonly bindings: ReadonlyArray<string> } =>
  onApps(apps, {
    every: () => ({ where: "1", bindings: [] }),
    yours: () => ({
      where: "CASE WHEN a.owner_person IS NULL THEN a.owner = ? ELSE a.owner_person = ? END",
      bindings: [person.email, person.id],
    }),
    some: (names) => ({
      where: "a.name IN (SELECT value FROM json_each(?))",
      bindings: [JSON.stringify(names)],
    }),
  })

/** How `person` stands to an app; null is someone the workspace doesn't know, or who was removed. */
export const standingOf = (
  person: Someone | null,
  app: Owned & { readonly view: string },
): Standing =>
  person === null
    ? "none"
    : manages(person, app)
      ? "manage"
      : app.view === "private"
        ? "none"
        : "view"

/**
 * In SQL over the `apps` table as `a`: the apps `person` can see (the ones they stand to as "manage" or "view"). The lists of apps
 * (the home page, app_list, search) read through it, so a private app isn't named to anyone it's private from.
 */
export const seenBy = (person: Someone | null) =>
  person === null
    ? { where: "a.view != 'private'", bindings: [] }
    : person.role === "admin"
      ? {
          where:
            "(NOT EXISTS (SELECT 1 FROM owner_schedule_grants g WHERE g.app_id = a.id) OR CASE WHEN a.owner_person IS NULL THEN a.owner = ? ELSE a.owner_person = ? END)",
          bindings: [person.email, person.id],
        }
      : {
          where:
            "(a.view != 'private' OR CASE WHEN a.owner_person IS NULL THEN a.owner = ? ELSE a.owner_person = ? END)",
          bindings: [person.email, person.id],
        }

export type Caller = {
  readonly user: string
  readonly standing: Standing
  readonly level: AgentLevel
  /** The person's workspace groups, for the rules of an app they read or write as their page would. */
  readonly groups: ReadonlyArray<string>
  /** The agent acting for `user` on this call (model.ts Writer), if it named one or its client is one OpenBelt knows. */
  readonly agent?: string | undefined
}

/**
 * What a call does to an app:
 * - open: reach it at all (its files, what app_info says);
 * - read: read its documents;
 * - inspect: read what only its owner's panel shows (its logs, its functions' runs);
 * - write: change its documents or files it holds;
 * - run: run its functions;
 * - change: deploy a version of it, make one live, reset its preview, delete it;
 * - reach: change what leaves OpenBelt through it or who gets in (a secret, a webhook's secret).
 */
export type Action = "open" | "read" | "inspect" | "write" | "run" | "change" | "reach"

/** Where: the live app, or one of its preview environments. */
export type Where = "live" | "preview"

/** How far a sign-in or token must go to do `action` there. */
const needs = (action: Action, where: Where): AgentLevel =>
  action === "open" || action === "read" || action === "inspect"
    ? "look"
    : action === "reach"
      ? "all"
      : where === "preview"
        ? "draft"
        : "live"

/** What only an app's owner or a workspace admin does. */
const OWNERS: ReadonlySet<Action> = new Set(["inspect", "change", "reach"])

/**
 * How an allowed call is judged. "owner" skips the collection's rules: the owner or an admin seeding and fixing data. "page" is
 * what the person's own page gets: the rules, with them as the reader and writer.
 */
export type Verdict =
  | { readonly allow: true; readonly as: "owner" | "page" }
  | { readonly allow: false; readonly why: "private" | "owner-only" }
  | { readonly allow: false; readonly why: "level"; readonly needs: AgentLevel }

export const can = (caller: Caller, action: Action, where: Where): Verdict => {
  if (caller.standing === "none") return { allow: false, why: "private" }

  const far = needs(action, where)

  if (!goesTo(caller.level, far)) return { allow: false, why: "level", needs: far }

  if (caller.standing === "manage") return { allow: true, as: "owner" }

  return OWNERS.has(action) ? { allow: false, why: "owner-only" } : { allow: true, as: "page" }
}

type Allowed = Verdict & { readonly allow: true }

/** Who an allowed write is made as. */
export const actorFor = (caller: Caller, verdict: Allowed): Actor => ({
  writer: { author: caller.user, name: caller.user, agent: caller.agent },
  rules: verdict.as === "owner" ? "bypass" : "apply",
  groups: caller.groups,
  testFor: null,
})

/** Who an allowed read is made as: null reads everything, else the collection's read rule filters it for this person. */
export const readerFor = (caller: Caller, verdict: Allowed) =>
  verdict.as === "owner"
    ? null
    : ({ audience: "workspace", me: caller.user, groups: caller.groups } as const)

/**
 * The way in to McpDO for a credential the workspace checked (a token, an OAuth sign-in, the built-in agent's own): which object
 * answers it, and what the gateway says of its caller. An object keeps what each request says of its caller, so the agents
 * that share one must hold the same: one person's agents at one level with every app and connections that follow it do; an
 * agent limited to some apps, or with connections of its own, gets an object of its own. (A level change moves an agent to
 * another object, so its MCP session starts again.)
 */
type Checked = {
  readonly person: { readonly id: string; readonly email: string }
  readonly client: string | null
  readonly credential: string
  readonly apps: AgentApps
  readonly level: AgentLevel
  readonly connections: AgentConnections
  readonly scopes?: ReadonlyArray<string>
}

const hasNarrowScopes = (scopes: ReadonlyArray<string> | undefined) =>
  scopes !== undefined && (!scopes.includes("workspace:read") || !scopes.includes("studio"))

export const mcpNameOf = (workspace: string, check: Checked) =>
  check.apps !== "every" || check.connections !== "level" || hasNarrowScopes(check.scopes)
    ? `${workspace}/${check.person.id}/${check.credential}`
    : check.level === DEFAULT_LEVEL
      ? `${workspace}/${check.person.id}`
      : `${workspace}/${check.person.id}/${check.level}`

export const callerSaid = (
  workspace: { readonly id: string; readonly name: string },
  check: Checked,
  origin: string,
  trace: string,
) => ({
  "x-openbelt-workspace": workspace.id,
  "x-openbelt-workspace-name": workspace.name,
  "x-openbelt-user": check.person.email,
  "x-openbelt-person": check.person.id,
  "x-openbelt-origin": origin,
  "x-openbelt-trace": trace,
  "x-openbelt-oauth-client": encodeURIComponent(check.client ?? ""),
  "x-openbelt-credential": check.credential,
  "x-openbelt-apps": encodeURIComponent(storedApps(check.apps)),
  "x-openbelt-level": check.level,
  "x-openbelt-connections": encodeURIComponent(storedConnections(check.connections) ?? ""),
  "x-openbelt-scopes": (check.scopes ?? ["mcp", "workspace:read", "studio"]).join(" "),
})
