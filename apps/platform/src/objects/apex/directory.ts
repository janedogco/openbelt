// Workspace naming helpers, membership index, workspace directory (renames), and workspace claiming
// for ApexDO (tables are created by ApexDO in apex/index.ts).
import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { isWorkspaceName, type Viewer, WorkspaceId, WorkspaceName } from "@openbelt/model"
import { Plan, PLANS } from "../../billing/index.ts"
import { idOfNewWorkspace } from "./workspace-names.ts"

const DIRECTORY_VERSION = "workspace-directory:version"

const IN_FLIGHT_CLAIM_MS = 60_000

/** How many names a workspace may hold (its id, its old names, its current one): each is reserved for good, so they're few. */
export const MAX_WORKSPACE_NAMES = 10

/** Mail services anyone can sign up to: an address there says nothing about who someone works with. */
const PERSONAL_MAIL = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "yahoo.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "proton.me",
  "protonmail.com",
  "aol.com",
  "fastmail.com",
  "hey.com",
  "gmx.com",
  "mail.com",
])

/** The company an email is at (its domain), or null for personal mail: colleagues are people at the same work domain. */
export const workDomainOf = (email: string) => {
  const domain = (email.split("@")[1] ?? "").toLowerCase()

  return domain === "" || PERSONAL_MAIL.has(domain) ? null : domain
}

/** Text as a workspace name: lowercase letters, digits and single dashes, at most 40 characters. */
export const slugOf = (text: string) =>
  text
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "")

/** A workspace name for someone's first workspace: their company's (acme.com: acme), or with personal mail, their own (ada.lovelace@gmail.com: ada-lovelace). */
export const workspaceNameFor = (email: string) => {
  const domain = workDomainOf(email)
  const local = (email.split("@")[0] ?? "").split("+")[0] ?? ""
  const company = domain === null ? "" : (domain.split(".").slice(0, -1).at(-1) ?? "")

  return slugOf(company === "" ? local : company) || "my-workspace"
}

/** Why `typed` can't name a new workspace (as `name`, its slug), or undefined when it can. */
export const workspaceNameProblem = (typed: string, name: string) =>
  isWorkspaceName(name)
    ? undefined
    : `"${typed}" can't be a workspace name: use lowercase letters, digits and single dashes, like acme or acme-labs.`

export const openApexDirectory = (
  storage: Runtime.DurableObjectStorage,
  defaultWorkspace: string,
  billingEnabled: boolean,
) => {
  const { sql, kv } = storage

  const rows = <T extends Record<string, Runtime.SqlValue>>(
    query: string,
    ...bindings: Array<Runtime.SqlValue>
  ) => Effect.flatMap(sql.exec<T>(query, ...bindings), (cursor) => cursor.toArray())

  /** How many times the directory changed: a process's copy (workspace-names.ts) is re-read when it is behind. */
  const version = () => kv.get<number>(DIRECTORY_VERSION) ?? 0

  const inDirectory = Effect.fnUntraced(function* (name: string) {
    return (yield* rows("SELECT 1 FROM workspace_names WHERE name = ?", name)).length > 0
  })

  /** Whether some workspace was made under `name` (it is that workspace's id): the default workspace, made here, by a first visit, or a file. */
  const madeAs = Effect.fnUntraced(function* (name: string) {
    return (
      name === defaultWorkspace ||
      (yield* rows("SELECT 1 FROM apex_workspaces WHERE workspace = ?", name)).length > 0 ||
      (yield* rows("SELECT 1 FROM workspace_ids WHERE workspace = ?", name)).length > 0 ||
      Runtime.hasFile("WorkspaceDO", name)
    )
  })

  const workspaces = Runtime.namespaceOf<
    {
      readonly standing: (email: string) => Effect.Effect<{
        readonly status: "active" | "invited" | "removed" | "none"
        readonly invitedBy: string | null
        readonly admin: boolean
        readonly admins: ReadonlyArray<string>
        readonly plan: Plan
      }>
    },
    WorkspaceId
  >("WorkspaceDO")

  /** All workspaces `email` may belong to (from apex_members and apex_workspaces), with current names. */
  const candidateWorkspacesOf = Effect.fnUntraced(function* (email: string, extra?: WorkspaceId) {
    const lower = email.toLowerCase()

    const listed = yield* rows<{ workspace: string; name: string; createdAt: string }>(
      `SELECT u.workspace AS workspace, COALESCE(c.name, u.workspace) AS name,
              MAX(u.created_at) AS createdAt
       FROM (
         SELECT workspace, '' AS created_at FROM apex_members WHERE email = ?
         UNION ALL
         SELECT workspace, created AS created_at FROM apex_workspaces WHERE lower(creator) = ?
       ) u
       LEFT JOIN workspace_current c ON c.workspace = u.workspace
       GROUP BY u.workspace
       ORDER BY name`,
      lower,
      lower,
    )

    const decoded = listed.map((r) => ({
      id: Schema.decodeUnknownSync(WorkspaceId)(r.workspace),
      name: Schema.decodeUnknownSync(WorkspaceName)(r.name),
      createdAt: r.createdAt,
    }))

    if (extra !== undefined && !decoded.some((w) => w.id === extra)) {
      const [cur] = yield* rows<{ name: string }>(
        "SELECT name FROM workspace_current WHERE workspace = ?",
        extra,
      )

      decoded.push({
        id: extra,
        name: Schema.decodeUnknownSync(WorkspaceName)(cur?.name ?? extra),
        createdAt: "",
      })
    }

    return decoded
  })

  /**
   * An existing free (Personal) workspace that puts `email` at the free workspace limit, or null when they may create another.
   * Always null when billing is disabled (self-hosted mode).
   */
  const blockingFreeWorkspace = Effect.fnUntraced(function* (
    email: string,
    exclude?: WorkspaceId,
    extra?: WorkspaceId,
  ) {
    if (!billingEnabled) return null

    const maxFree = PLANS.personal.maxWorkspaces

    if (maxFree === null) return null

    const candidates = (yield* candidateWorkspacesOf(email, extra)).filter((w) => w.id !== exclude)

    if (candidates.length === 0) return null

    const now = Date.now()

    const isRecent = (createdAt: string) =>
      createdAt !== "" && now - Date.parse(createdAt) < IN_FLIGHT_CLAIM_MS

    const inFlight: Array<{ readonly id: WorkspaceId; readonly name: WorkspaceName }> = []

    const toCheck: Array<{
      readonly id: WorkspaceId
      readonly name: WorkspaceName
      readonly recent: boolean
    }> = []

    for (const w of candidates) {
      const recent = isRecent(w.createdAt)

      if (Runtime.hasFile("WorkspaceDO", w.id)) toCheck.push({ id: w.id, name: w.name, recent })
      else if (recent) inFlight.push({ id: w.id, name: w.name })
    }

    if (inFlight.length >= maxFree) return inFlight[0] ?? null

    const checked =
      toCheck.length === 0
        ? []
        : yield* Runtime.away(
            Effect.forEach(
              toCheck,
              (w) =>
                Effect.map(workspaces.getByName(w.id).standing(email), (standing) => ({
                  workspace: w,
                  standing,
                })),
              { concurrency: 8 },
            ),
          )

    const blocking: Array<{ readonly id: WorkspaceId; readonly name: WorkspaceName }> = [
      ...inFlight,
    ]

    for (const { workspace: w, standing } of checked) {
      if (standing.plan !== "personal") continue

      if (
        (standing.status === "active" && standing.admin) ||
        (w.recent && standing.status === "none" && standing.admins.length === 0)
      )
        blocking.push({ id: w.id, name: w.name })
    }

    if (blocking.length >= maxFree) return blocking[0] ?? null

    // Re-read after returning from away: a concurrent claim for the same email creates a new free workspace.
    if (toCheck.length > 0) {
      const seen = new Set(candidates.map((w) => w.id))

      const after = (yield* candidateWorkspacesOf(email, extra)).filter(
        (w) => w.id !== exclude && !seen.has(w.id),
      )

      for (const added of after) blocking.push({ id: added.id, name: added.name })

      if (blocking.length >= maxFree) return blocking[0] ?? null
    }

    return null
  })

  return {
    /** People a workspace has (sent by the workspace as they're added): an email is looked up here, not by asking every workspace. */
    listed: Effect.fn("ApexDO.listed")(function* (
      workspace: string,
      emails: ReadonlyArray<string>,
    ) {
      yield* storage.transaction(
        Effect.forEach(
          emails,
          (email) =>
            sql.exec(
              "INSERT INTO apex_members (email, workspace) VALUES (?, ?) ON CONFLICT DO NOTHING",
              email.toLowerCase(),
              workspace,
            ),
          { discard: true },
        ),
      )
    }),

    /** Cache a workspace's billing plan and active member count here so switcher menus don't wake sleeping workspaces. */
    setWorkspaceSummary: Effect.fn("ApexDO.setWorkspaceSummary")(
      (workspace: string, plan: Plan, people: number) =>
        Effect.sync(() => {
          kv.put(`summary:${workspace}`, { plan, people })
        }),
    ),

    /** The workspaces `email` has been in (each workspace says whether they still are): ids, current names, and cached summaries. */
    workspacesOf: Effect.fn("ApexDO.workspacesOf")(function* (email: string) {
      const found = yield* rows<{ workspace: string; name: string }>(
        `SELECT m.workspace AS workspace, COALESCE(c.name, m.workspace) AS name FROM apex_members m
         LEFT JOIN workspace_current c ON c.workspace = m.workspace WHERE m.email = ? ORDER BY name`,
        email.toLowerCase(),
      )

      return found.map((row) => {
        const summary = Option.getOrUndefined(
          Schema.decodeUnknownOption(Schema.Struct({ plan: Plan, people: Schema.Number }))(
            kv.get(`summary:${row.workspace}`),
          ),
        )

        return {
          workspace: row.workspace,
          name: row.name,
          plan: summary?.plan ?? null,
          people: summary?.people ?? null,
        }
      })
    }),

    /** The workspace directory, for a process to hold (workspace-names.ts): unchanged since `known` (its version), or all of it. */
    workspaceDirectory: Effect.fn("ApexDO.workspaceDirectory")(function* (known: number) {
      const now = version()

      if (known === now) return { kind: "same" as const }

      return {
        kind: "changed" as const,
        version: now,
        names: yield* rows<{ name: string; workspace: string }>(
          "SELECT name, workspace FROM workspace_names",
        ),
        current: yield* rows<{ workspace: string; name: string }>(
          "SELECT workspace, name FROM workspace_current",
        ),
      }
    }),

    /**
     * Rename workspace `workspace` (its id) to `to`, in one transaction: `to` becomes its current name, and every name it had stays its
     * own, reaching it, for nobody else to take. Run again once done, it is done the same (nothing changes); a crash leaves
     * all of it or none. Refused when `to` is another workspace's name, now or ever: in the directory, made here, or a workspace's file
     * (a workspace never renamed, whose name is its id).
     */
    renameWorkspace: Effect.fn("ApexDO.renameWorkspace")(function* (
      workspace: WorkspaceId,
      to: WorkspaceName,
    ) {
      return yield* storage.transaction(
        Effect.gen(function* () {
          const [holder] = yield* rows<{ workspace: string }>(
            "SELECT workspace FROM workspace_names WHERE name = ?",
            to,
          )

          const named: string = to

          const theirs =
            holder === undefined
              ? named !== workspace && (yield* madeAs(to))
              : holder.workspace !== workspace

          if (theirs) return { kind: "taken" as const }

          const [current] = yield* rows<{ name: string }>(
            "SELECT name FROM workspace_current WHERE workspace = ?",
            workspace,
          )

          const from = current?.name ?? workspace

          if (from === to) return { kind: "renamed" as const, from, changed: false }

          const held = new Set([
            workspace,
            from,
            ...(yield* rows<{ name: string }>(
              "SELECT name FROM workspace_names WHERE workspace = ?",
              workspace,
            )).map((r) => r.name),
          ])

          if (!held.has(to) && held.size >= MAX_WORKSPACE_NAMES)
            return { kind: "full" as const, names: held.size }

          yield* sql.exec(
            "INSERT INTO workspace_names (name, workspace) VALUES (?, ?), (?, ?), (?, ?) ON CONFLICT (name) DO NOTHING",
            workspace,
            workspace,
            from,
            workspace,
            to,
            workspace,
          )
          yield* sql.exec(
            "INSERT INTO workspace_current (workspace, name) VALUES (?, ?) ON CONFLICT (workspace) DO UPDATE SET name = excluded.name",
            workspace,
            to,
          )
          kv.put(DIRECTORY_VERSION, version() + 1)

          return { kind: "renamed" as const, from, changed: true }
        }),
      )
    }),

    /**
     * A first visit to `name` under tailscale sign-in, which makes a workspace there: the workspace it is for. A name in the directory is
     * the renamed workspace's; any other is claimed as a new workspace's id in the same event a rename checks it in, so the two can't race.
     */
    firstUse: Effect.fn("ApexDO.firstUse")(function* (name: WorkspaceName) {
      const [holder] = yield* rows<{ workspace: string; name: string }>(
        `SELECT n.workspace AS workspace, COALESCE(c.name, n.workspace) AS name FROM workspace_names n
         LEFT JOIN workspace_current c ON c.workspace = n.workspace WHERE n.name = ?`,
        name,
      )

      if (holder !== undefined) return holder

      if (!(yield* madeAs(name)))
        yield* sql.exec(
          "INSERT INTO workspace_ids (workspace) VALUES (?) ON CONFLICT DO NOTHING",
          name,
        )

      return { workspace: name, name }
    }),

    /** Workspaces made here for a work domain: where a colleague at it can ask to join. */
    madeFor: Effect.fn("ApexDO.madeFor")(function* (domain: string) {
      return yield* rows<{ workspace: string; name: string; creator: string }>(
        `SELECT o.workspace AS workspace, COALESCE(c.name, o.workspace) AS name, o.creator AS creator FROM apex_workspaces o
         LEFT JOIN workspace_current c ON c.workspace = o.workspace WHERE o.domain = ? ORDER BY o.created LIMIT 20`,
        domain,
      )
    }),

    /**
     * `workspace` for `viewer`, made here: "claimed" when the name was free or is an unfinished retry of theirs, "taken" when
     * another workspace has it (or it's already founded), or "limit" when billing is enabled and `viewer` already has a free Personal
     * workspace.
     */
    claim: Effect.fn("ApexDO.claim")(function* (
      workspace: WorkspaceName,
      viewer: Viewer,
      current?: WorkspaceId,
    ) {
      const lower = viewer.email.toLowerCase()
      const id = idOfNewWorkspace(workspace)

      const [existing] = yield* rows<{ creator: string }>(
        "SELECT creator FROM apex_workspaces WHERE workspace = ?",
        workspace,
      )

      if (existing !== undefined) {
        if (existing.creator.toLowerCase() === lower && !Runtime.hasFile("WorkspaceDO", id))
          return { kind: "claimed" as const }

        if (billingEnabled) {
          const blocking = yield* blockingFreeWorkspace(viewer.email, undefined, current)

          if (blocking !== null) return { kind: "limit" as const, workspace: blocking }
        }

        return { kind: "taken" as const }
      }

      const blocking = yield* blockingFreeWorkspace(viewer.email, id, current)

      if (blocking !== null) return { kind: "limit" as const, workspace: blocking }

      if (
        workspace === defaultWorkspace ||
        (yield* inDirectory(workspace)) ||
        (yield* rows("SELECT 1 FROM workspace_ids WHERE workspace = ?", workspace)).length > 0 ||
        Runtime.hasFile("WorkspaceDO", id)
      )
        return { kind: "taken" as const }

      yield* storage.transaction(
        Effect.gen(function* () {
          yield* sql.exec(
            "INSERT INTO apex_workspaces (workspace, creator, domain, created) VALUES (?, ?, ?, ?) ON CONFLICT (workspace) DO NOTHING",
            workspace,
            viewer.email,
            workDomainOf(viewer.email),
            new Date().toISOString(),
          )

          const [row] = yield* rows<{ creator: string }>(
            "SELECT creator FROM apex_workspaces WHERE workspace = ?",
            workspace,
          )

          if (row?.creator.toLowerCase() === lower)
            yield* sql.exec(
              "INSERT INTO apex_members (email, workspace) VALUES (?, ?) ON CONFLICT DO NOTHING",
              lower,
              workspace,
            )
        }),
      )

      const [row] = yield* rows<{ creator: string }>(
        "SELECT creator FROM apex_workspaces WHERE workspace = ?",
        workspace,
      )

      return row?.creator.toLowerCase() === lower
        ? { kind: "claimed" as const }
        : { kind: "taken" as const }
    }),

    /** Whether `workspace` is currently free to claim (not reserved, renamed, or founded). */
    isNameAvailable: Effect.fn("ApexDO.isNameAvailable")(function* (workspace: WorkspaceName) {
      const id = idOfNewWorkspace(workspace)

      return !(
        workspace === defaultWorkspace ||
        (yield* inDirectory(workspace)) ||
        (yield* rows("SELECT 1 FROM apex_workspaces WHERE workspace = ?", workspace)).length > 0 ||
        (yield* rows("SELECT 1 FROM workspace_ids WHERE workspace = ?", workspace)).length > 0 ||
        Runtime.hasFile("WorkspaceDO", id)
      )
    }),

    /**
     * Claim `workspace` for a paid Pro checkout (skipping the free-workspace cap). Idempotent for the same founder;
     * returns "taken" only if another founder or an unrelated existing workspace already holds the name.
     */
    claimPaid: Effect.fn("ApexDO.claimPaid")(function* (workspace: WorkspaceName, viewer: Viewer) {
      const lower = viewer.email.toLowerCase()
      const id = idOfNewWorkspace(workspace)

      const [existing] = yield* rows<{ creator: string }>(
        "SELECT creator FROM apex_workspaces WHERE workspace = ?",
        workspace,
      )

      if (existing !== undefined)
        return existing.creator.toLowerCase() === lower
          ? { kind: "claimed" as const }
          : { kind: "taken" as const }

      if (
        workspace === defaultWorkspace ||
        (yield* inDirectory(workspace)) ||
        (yield* rows("SELECT 1 FROM workspace_ids WHERE workspace = ?", workspace)).length > 0 ||
        Runtime.hasFile("WorkspaceDO", id)
      )
        return { kind: "taken" as const }

      yield* storage.transaction(
        Effect.gen(function* () {
          yield* sql.exec(
            "INSERT INTO apex_workspaces (workspace, creator, domain, created) VALUES (?, ?, ?, ?) ON CONFLICT (workspace) DO NOTHING",
            workspace,
            viewer.email,
            workDomainOf(viewer.email),
            new Date().toISOString(),
          )

          const [row] = yield* rows<{ creator: string }>(
            "SELECT creator FROM apex_workspaces WHERE workspace = ?",
            workspace,
          )

          if (row?.creator.toLowerCase() === lower)
            yield* sql.exec(
              "INSERT INTO apex_members (email, workspace) VALUES (?, ?) ON CONFLICT DO NOTHING",
              lower,
              workspace,
            )
        }),
      )

      const [row] = yield* rows<{ creator: string }>(
        "SELECT creator FROM apex_workspaces WHERE workspace = ?",
        workspace,
      )

      return row?.creator.toLowerCase() === lower
        ? { kind: "claimed" as const }
        : { kind: "taken" as const }
    }),

    /** Whether `email` already has a free (Personal) workspace (excluding `exclude`), when billing is enabled. */
    freeWorkspaceOf: Effect.fn("ApexDO.freeWorkspaceOf")(function* (
      email: string,
      exclude?: WorkspaceId,
    ) {
      return yield* blockingFreeWorkspace(email, exclude)
    }),

    /** Checks the free workspace limit before claiming a trial workspace (trials.ts). */
    claimTrial: Effect.fn("ApexDO.claimTrial")(function* (workspace: WorkspaceId, viewer: Viewer) {
      const blocking = yield* blockingFreeWorkspace(viewer.email, workspace)

      if (blocking !== null) return { kind: "limit" as const, workspace: blocking }

      return { kind: "allowed" as const }
    }),

    /** How many workspaces `email` made here in the last hour (workspace_create allows a few). */
    madeLately: Effect.fn("ApexDO.madeLately")(function* (email: string) {
      const [row] = yield* rows<{ n: number }>(
        "SELECT COUNT(*) AS n FROM apex_workspaces WHERE creator = ? AND created > ?",
        email,
        new Date(Date.now() - 3_600_000).toISOString(),
      )

      return row?.n ?? 0
    }),
  }
}
