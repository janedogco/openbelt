import type { SqlValue } from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  DEFAULT_LEVEL,
  emailOf,
  type Joining,
  newMemberEmail,
  newMemberOf,
  type Person,
  PersonId,
  Refused,
  type Role,
  type WhoAmI,
  type WorkspaceName,
} from "@openbelt/model"
import {
  decodeEmbed,
  decodeJoining,
  defaultName,
  hex,
  legacyEmail,
  newMemberId,
  newPersonId,
  PEOPLE,
  type PeopleDeps,
  type PersonRow,
  toPerson,
} from "./types.ts"

export const openStore = Effect.fnUntraced(function* (deps: PeopleDeps) {
  const { storage, disconnect, forget, listed } = deps
  const { sql, kv } = storage

  const rows = <T extends Record<string, SqlValue>>(
    query: string,
    ...bindings: Array<string | number | null>
  ) => Effect.flatMap(sql.exec<T>(query, ...bindings), (cursor) => cursor.toArray())

  const commit = <A, E, R>(effect: Effect.Effect<A, E, R>) => storage.transaction(effect)

  yield* sql.exec(`CREATE TABLE IF NOT EXISTS people (
    id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'member')), created TEXT NOT NULL,
    invited_by TEXT, joined TEXT, removed TEXT, removed_by TEXT)`)
  yield* sql.exec(`CREATE TABLE IF NOT EXISTS groups (
    name TEXT PRIMARY KEY, source TEXT NOT NULL CHECK (source IN ('openbelt', 'scim')),
    external_id TEXT, created TEXT NOT NULL,
    CHECK ((source = 'openbelt') = (external_id IS NULL)))`)
  yield* sql.exec(`CREATE TABLE IF NOT EXISTS group_members (
    grp TEXT NOT NULL, person TEXT NOT NULL, PRIMARY KEY (grp, person))`)
  yield* sql.exec("CREATE INDEX IF NOT EXISTS group_members_person ON group_members (person, grp)")
  yield* sql.exec(`CREATE TABLE IF NOT EXISTS scim_tokens (
    hash TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE, label TEXT NOT NULL, created TEXT NOT NULL,
    made_by TEXT NOT NULL, last_used TEXT, revoked TEXT)`)
  yield* sql.exec(`CREATE TABLE IF NOT EXISTS scim_log (
    n INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, method TEXT NOT NULL, path TEXT NOT NULL,
    status INTEGER NOT NULL, note TEXT NOT NULL, body TEXT NOT NULL, trace TEXT NOT NULL)`)

  // Which SCIM token made each request, so the Sync tab says which directory sent it; null on requests logged before.
  if (
    !(yield* rows<{ name: string }>("PRAGMA table_info(scim_log)")).some((c) => c.name === "token")
  )
    yield* sql.exec("ALTER TABLE scim_log ADD COLUMN token TEXT")
  yield* sql.exec(`CREATE TABLE IF NOT EXISTS api_tokens (
    hash TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE, person TEXT NOT NULL, label TEXT NOT NULL,
    created TEXT NOT NULL, expires TEXT, revoked TEXT, revoked_why TEXT)`)
  yield* sql.exec("CREATE INDEX IF NOT EXISTS api_tokens_person ON api_tokens (person)")

  if (
    !(yield* rows<{ name: string }>("PRAGMA table_info(api_tokens)")).some((c) => c.name === "apps")
  )
    yield* sql.exec("ALTER TABLE api_tokens ADD COLUMN apps TEXT")

  // Which apps each token may use (model.ts AgentApps), as JSON: "every" was once no value at all.
  yield* sql.exec(`UPDATE api_tokens SET apps = '"every"' WHERE apps IS NULL`)

  // What each token can do (model.ts AgentLevel). A token made before levels does everything, as it did.
  if (
    !(yield* rows<{ name: string }>("PRAGMA table_info(api_tokens)")).some(
      (c) => c.name === "level",
    )
  )
    yield* sql.exec(
      `ALTER TABLE api_tokens ADD COLUMN level TEXT NOT NULL DEFAULT '${DEFAULT_LEVEL}'`,
    )

  // OAuth scopes a minted API token is capped to; NULL means full default API scopes (mcp workspace:read studio).
  if (
    !(yield* rows<{ name: string }>("PRAGMA table_info(api_tokens)")).some(
      (c) => c.name === "scopes",
    )
  )
    yield* sql.exec("ALTER TABLE api_tokens ADD COLUMN scopes TEXT")

  // What each token may do with each connection (model.ts AgentConnections); NULL follows its level.
  if (
    !(yield* rows<{ name: string }>("PRAGMA table_info(api_tokens)")).some(
      (c) => c.name === "connections",
    )
  )
    yield* sql.exec("ALTER TABLE api_tokens ADD COLUMN connections TEXT")

  // When each token was last used; NULL until first use. Existing tokens backfill from retained tool_calls once.
  if (
    !(yield* rows<{ name: string }>("PRAGMA table_info(api_tokens)")).some((c) => c.name === "used")
  ) {
    yield* sql.exec("ALTER TABLE api_tokens ADD COLUMN used TEXT")

    const [hasCalls] = yield* rows<{ n: number }>(
      "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'tool_calls'",
    )

    if ((hasCalls?.n ?? 0) > 0) {
      yield* sql.exec(
        "UPDATE api_tokens SET used = (SELECT MAX(at) FROM tool_calls WHERE credential = api_tokens.id) WHERE used IS NULL",
      )
    }
  }

  // The icon an admin picked for a group (model.ts GroupIcon); NULL picks one from its name.
  if (!(yield* rows<{ name: string }>("PRAGMA table_info(groups)")).some((c) => c.name === "icon"))
    yield* sql.exec("ALTER TABLE groups ADD COLUMN icon TEXT")

  // When each person last opened anything in the workspace (People's Last seen), to the hour.
  if (!(yield* rows<{ name: string }>("PRAGMA table_info(people)")).some((c) => c.name === "seen"))
    yield* sql.exec("ALTER TABLE people ADD COLUMN seen TEXT")
  // Each person's picture: one they uploaded (source 'upload') or their Google account's (source, its address there).
  yield* sql.exec(`CREATE TABLE IF NOT EXISTS avatars (
    person TEXT PRIMARY KEY, type TEXT NOT NULL, body BLOB NOT NULL, hash TEXT NOT NULL, source TEXT NOT NULL,
    set_at TEXT NOT NULL)`)
  // The workspace's icon, an admin's upload (one row at most); none: its first letter stands in.
  yield* sql.exec(`CREATE TABLE IF NOT EXISTS workspace_icon (
    id INTEGER PRIMARY KEY CHECK (id = 1), type TEXT NOT NULL, body BLOB NOT NULL, hash TEXT NOT NULL,
    set_by TEXT NOT NULL, set_at TEXT NOT NULL)`)
  yield* sql.exec(`CREATE TABLE IF NOT EXISTS visits (
    person TEXT NOT NULL, app TEXT NOT NULL, PRIMARY KEY (person, app))`)
  yield* sql.exec("DROP TABLE IF EXISTS views")

  /** A new member of a group here (or of none), made up for View as and never stored: see model.ts newMemberOf. */
  const newMember = Effect.fnUntraced(function* (email: string) {
    const of = newMemberOf(email)

    if (of === undefined) return null

    if (
      of.group !== null &&
      (yield* rows("SELECT 1 FROM groups WHERE name = ?", of.group)).length === 0
    )
      return null

    return {
      id: newMemberId(of.group),
      email,
      name: "New member",
      role: "member",
      created: "",
      groups: of.group === null ? [] : [of.group],
      status: "active",
      joined: "",
    } satisfies Person
  })

  const byEmail = Effect.fnUntraced(function* (email: string) {
    const [row] = yield* rows<PersonRow>(`${PEOPLE} WHERE p.email = ?`, email)

    return row === undefined ? yield* newMember(email) : toPerson(row)
  })

  const byId = Effect.fnUntraced(function* (id: string) {
    const [row] = yield* rows<PersonRow>(`${PEOPLE} WHERE p.id = ?`, id)

    if (row !== undefined) return toPerson(row)

    if (id === newMemberId(null)) return yield* newMember(newMemberEmail(null))

    const groups = yield* rows<{ name: string }>("SELECT name FROM groups")
    const group = groups.find((g) => newMemberId(g.name) === id)

    return group === undefined ? null : yield* newMember(newMemberEmail(group.name))
  })

  const add = Effect.fnUntraced(function* (
    email: string,
    fields: { name: string; role: Role; invitedBy: string | null; joined: string | null },
  ) {
    yield* sql.exec(
      `INSERT INTO people (id, email, name, role, created, invited_by, joined)
       VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (email) DO NOTHING`,
      newPersonId(),
      email,
      fields.name,
      fields.role,
      new Date().toISOString(),
      fields.invitedBy,
      fields.joined,
    )

    const person = yield* byEmail(email)

    if (person === null) return yield* Effect.die(`people: ${email} wasn't saved`)

    yield* listed(email)

    return person
  })

  const [legacy] = yield* rows<{ n: number }>(
    "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'tokens'",
  )

  if (legacy !== undefined && legacy.n > 0) {
    yield* commit(
      Effect.gen(function* () {
        const old = yield* rows<{
          hash: string
          user: string
          created: string
          expires: string | null
        }>("SELECT hash, user, created, expires FROM tokens")

        for (const token of old) {
          const email = legacyEmail(token.user)

          const person = yield* add(email, {
            name: defaultName(email),
            role: "member",
            invitedBy: null,
            joined: token.created,
          })

          yield* sql.exec(
            `INSERT INTO api_tokens (hash, id, person, label, created, expires)
             VALUES (?, ?, ?, 'made before people', ?, ?) ON CONFLICT (hash) DO NOTHING`,
            token.hash,
            `t_${hex(6)}`,
            person.id,
            token.created,
            token.expires,
          )
          yield* sql.exec(
            "UPDATE apps SET owner = ?, owner_person = ? WHERE owner = ?",
            person.email,
            person.id,
            token.user,
          )
        }

        yield* sql.exec("DROP TABLE tokens")
        yield* Effect.logInfo(`people: moved ${old.length} tokens from before people`)
      }),
    )
  }

  const joining = (): Joining => decodeJoining(kv.get<string>("joining") ?? "open")

  /** Apps this workspace lets frame its other apps (Settings has none by default: no app frames another). */
  const embedding = (): ReadonlyArray<string> =>
    Option.getOrElse(decodeEmbed(kv.get<string>("embed") ?? "[]"), () => [])

  const admins = Effect.fnUntraced(function* () {
    return (yield* rows<{ email: string }>(
      "SELECT email FROM people WHERE role = 'admin' AND removed IS NULL ORDER BY email LIMIT 5",
    )).map((r) => r.email)
  })

  const activeCount = Effect.fnUntraced(function* () {
    const [row] = yield* rows<{ n: number }>(
      "SELECT COUNT(*) AS n FROM people WHERE removed IS NULL",
    )

    return row?.n ?? 0
  })

  const find = Effect.fnUntraced(function* (who: string) {
    const person = Schema.is(PersonId)(who) ? yield* byId(who) : yield* byEmail(emailOf(who) ?? who)

    if (person === null) {
      return yield* new Refused({
        message: `there's nobody "${who}" in this workspace: GET /_workspace/people (bun run workspace people list) shows who there is, and people/invite adds someone`,
        said: `There's nobody "${who}" in this workspace.`,
      })
    }

    return person
  })

  const keepAnAdmin = Effect.fnUntraced(function* (person: Person, doing: string) {
    const [row] = yield* rows<{ n: number }>(
      "SELECT COUNT(*) AS n FROM people WHERE role = 'admin' AND removed IS NULL",
    )

    if (person.role === "admin" && person.status !== "removed" && (row?.n ?? 0) <= 1) {
      yield* new Refused({
        message: `${person.email} is the workspace's only admin, so they can't be ${doing}: make someone else an admin first (people/role with role "admin")`,
        said: `${person.email} is the only admin. Make someone else an admin first.`,
      })
    }
  })

  const regrouped = Effect.fnUntraced(function* (ids: ReadonlyArray<PersonId>, why: string) {
    for (const id of ids) {
      const person = yield* find(id)

      const apps = (yield* rows<{ app: string }>(
        "SELECT app FROM visits WHERE person = ?",
        id,
      )).map((v) => v.app)

      yield* disconnect(person.email, apps, why, "regrouped")
    }
  })

  const remove = Effect.fnUntraced(function* (person: Person, by: string) {
    yield* keepAnAdmin(person, "removed")

    const why = `${person.email} was removed from the workspace by ${by}`

    const revoked = yield* commit(
      Effect.gen(function* () {
        const now = new Date().toISOString()

        if (person.status !== "removed") {
          yield* sql.exec(
            "UPDATE people SET removed = ?, removed_by = ? WHERE id = ?",
            now,
            by,
            person.id,
          )
          yield* listed("")
        }

        const cursor = yield* sql.exec(
          "UPDATE api_tokens SET revoked = ?, revoked_why = ? WHERE person = ? AND revoked IS NULL",
          now,
          why,
          person.id,
        )

        yield* sql.exec("DELETE FROM group_members WHERE person = ?", person.id)

        return { tokens: yield* cursor.rowsWritten, credentials: yield* forget(person.id, by) }
      }),
    )

    const apps = (yield* rows<{ app: string }>(
      "SELECT app FROM visits WHERE person = ?",
      person.id,
    )).map((v) => v.app)

    const closed = yield* disconnect(person.email, apps, why, "removed")

    return {
      person: yield* find(person.id),
      revoked: revoked.tokens,
      credentials: revoked.credentials,
      closed,
    }
  })

  const whoami = Effect.fnUntraced(function* (workspace: WorkspaceName, id: string) {
    const person = yield* find(id)

    const shown: WhoAmI = {
      workspace,
      person: {
        id: person.id,
        email: person.email,
        name: person.name,
        role: person.role,
        status: person.status,
      },
      groups: person.groups,
      joining: joining(),
      admins: yield* admins(),
    }

    return shown
  })

  const nameOf = Effect.fnUntraced(function* (email: string) {
    return (yield* byEmail(email))?.name ?? null
  })

  const isActive = Effect.fnUntraced(function* (id: PersonId) {
    const person = yield* byId(id)

    return person !== null && person.status !== "removed"
  })

  const makeAdmin = Effect.fnUntraced(function* (email: string) {
    const existing = yield* byEmail(email)

    if (existing === null) {
      return yield* add(email, {
        name: defaultName(email),
        role: "admin",
        invitedBy: "the platform admin",
        joined: null,
      })
    }

    yield* sql.exec(
      "UPDATE people SET role = 'admin', removed = NULL, removed_by = NULL WHERE id = ?",
      existing.id,
    )

    return yield* find(existing.id)
  })

  const active = Effect.fnUntraced(function* (limit: number) {
    return (yield* rows<PersonRow>(
      `${PEOPLE} WHERE p.removed IS NULL ORDER BY p.email LIMIT ?`,
      limit,
    )).map(toPerson)
  })

  /**
   * The active people whose name or email holds `q`, in `group` when one is named: the first `limit` of them by email,
   * and how many match in all. However many people the workspace has, a page asks only for what it shows.
   */
  const search = Effect.fnUntraced(function* (q: string, limit: number, group: string | null) {
    const like = `%${q.toLowerCase().replaceAll(/[\\%_]/g, (c) => `\\${c}`)}%`
    const where = `p.removed IS NULL AND (lower(p.name) LIKE ? ESCAPE '\\' OR lower(p.email) LIKE ? ESCAPE '\\')${group === null ? "" : " AND EXISTS (SELECT 1 FROM group_members WHERE grp = ? AND person = p.id)"}`
    const bound = group === null ? [like, like] : [like, like, group]

    const [counted] = yield* rows<{ n: number }>(
      `SELECT count(*) AS n FROM people p WHERE ${where}`,
      ...bound,
    )

    const found = yield* rows<PersonRow>(
      `${PEOPLE} WHERE ${where} ORDER BY p.email LIMIT ${Math.max(0, Math.floor(limit))}`,
      ...bound,
    )

    return { people: found.map(toPerson), matching: counted?.n ?? 0 }
  })

  return {
    sql,
    kv,
    rows,
    commit,
    deps,
    joining,
    embedding,
    byEmail,
    byId,
    add,
    admins,
    activeCount,
    find,
    keepAnAdmin,
    regrouped,
    remove,
    whoami,
    nameOf,
    isActive,
    makeAdmin,
    active,
    search,
  }
})

export type PeopleStore = Effect.Success<ReturnType<typeof openStore>>
