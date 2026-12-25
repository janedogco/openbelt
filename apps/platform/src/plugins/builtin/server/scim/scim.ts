import type { DurableObjectStorage, HoldingTurn, SqlValue } from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import {
  emailOf,
  type Group,
  groupNameProblem,
  type Json,
  type Person,
  type PersonId,
  type Refused,
  type Role,
} from "@openbelt/model"
import {
  groupBody,
  type GroupChange,
  groupPatch,
  groupResource,
  listResponse,
  loggable,
  parseFilter,
  PatchRequest,
  resourceTypes,
  scimError,
  serviceProviderConfig,
  slug,
  type UserFields,
  userFields,
  userPatch,
  userResource,
} from "./protocol.ts"
import type { ScimHttpAnswer, ScimStatus } from "../../../contracts/scim.ts"
import {
  decodePersonId,
  defaultName,
  hashToken,
  PEOPLE,
  type PersonRow,
  toPerson,
} from "../../../../people/types.ts"

export type ScimPeopleDeps = {
  readonly byEmail: (email: string) => Effect.Effect<Person | null, never, HoldingTurn>
  readonly byId: (id: string) => Effect.Effect<Person | null, never, HoldingTurn>
  readonly add: (
    email: string,
    fields: {
      readonly name: string
      readonly role: Role
      readonly invitedBy: string | null
      readonly joined: string | null
    },
  ) => Effect.Effect<Person, Refused, HoldingTurn>
  readonly activeCount: () => Effect.Effect<number, never, HoldingTurn>
  readonly find: (who: string) => Effect.Effect<Person, Refused, HoldingTurn>
  readonly regrouped: (
    ids: ReadonlyArray<PersonId>,
    why: string,
  ) => Effect.Effect<void, Refused, HoldingTurn>
  readonly remove: (
    person: Person,
    by: string,
  ) => Effect.Effect<
    {
      readonly person: Person
      readonly revoked: number
      readonly credentials: number
      readonly closed: number
    },
    Refused,
    HoldingTurn
  >
  readonly forgetGroup: (group: string) => Effect.Effect<void, never, HoldingTurn>
  readonly checkAddPerson: (activeCount: number) => Effect.Effect<void, Refused, HoldingTurn>
  readonly groupMembers: (
    name: string,
  ) => Effect.Effect<
    ReadonlyArray<{ readonly id: string; readonly email: string }>,
    never,
    HoldingTurn
  >
  readonly groupOf: (name: string) => Effect.Effect<Group, Refused, HoldingTurn>
}

export type ScimRuntime = {
  readonly scim: (
    workspace: string,
    token: string,
    method: string,
    path: string,
    query: URLSearchParams,
    text: string,
    trace: string,
    origin: string,
  ) => Effect.Effect<ScimHttpAnswer, never, HoldingTurn>
  readonly scimStatus: (recent: number) => Effect.Effect<ScimStatus, never, HoldingTurn>
}

type ScimAnswer = {
  readonly status: number
  readonly body: Readonly<Record<string, Json>> | null
  readonly note: string
}

const answered = (
  answer: { readonly status: number; readonly body: Readonly<Record<string, Json>> | null },
  note: string,
): ScimAnswer => ({ ...answer, note })

const scimPage = (query: URLSearchParams) => {
  const start = Math.max(1, Number.parseInt(query.get("startIndex") ?? "1", 10) || 1)
  const count = Math.min(200, Math.max(0, Number.parseInt(query.get("count") ?? "100", 10) || 0))

  return { start, count }
}

const SCIM_KEPT = 200

const DIRECTORY = "your directory (SCIM)"

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))

const decodeExternalId = Schema.decodeUnknownOption(
  Schema.Struct({ externalId: Schema.optionalKey(Schema.String) }),
)

export const ensureScimTables = Effect.fnUntraced(function* (storage: DurableObjectStorage) {
  const { sql } = storage

  const rows = <T extends Record<string, SqlValue>>(
    query: string,
    ...bindings: Array<string | number | null>
  ) => Effect.flatMap(sql.exec<T>(query, ...bindings), (cursor) => cursor.toArray())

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
})

export const readScimStatus = Effect.fnUntraced(function* (
  storage: DurableObjectStorage,
  recent: number,
) {
  const rows = <T extends Record<string, SqlValue>>(
    query: string,
    ...bindings: Array<string | number | null>
  ) => Effect.flatMap(storage.sql.exec<T>(query, ...bindings), (cursor) => cursor.toArray())

  const made = (yield* rows<{
    id: string
    label: string
    created: string
    made_by: string
    last_used: string | null
    revoked: string | null
  }>(
    "SELECT id, label, created, made_by, last_used, revoked FROM scim_tokens ORDER BY created",
  )).map((t) => ({
    id: t.id,
    label: t.label,
    created: t.created,
    madeBy: t.made_by,
    lastUsed: t.last_used,
    revoked: t.revoked,
  }))

  const log = yield* rows<{
    n: number
    at: string
    method: string
    path: string
    status: number
    note: string
    body: string
    trace: string
    token: string | null
  }>(
    "SELECT n, at, method, path, status, note, body, trace, token FROM scim_log ORDER BY n DESC LIMIT ?",
    recent,
  )

  return { tokens: made, recent: log } satisfies ScimStatus
})

export const openScim = (
  storage: DurableObjectStorage,
  peopleDeps: ScimPeopleDeps,
  checkScim: () => Effect.Effect<void, Refused, HoldingTurn>,
): ScimRuntime => {
  const { sql } = storage

  const rows = <T extends Record<string, SqlValue>>(
    query: string,
    ...bindings: Array<string | number | null>
  ) => Effect.flatMap(sql.exec<T>(query, ...bindings), (cursor) => cursor.toArray())

  const commit = <A, E, R>(effect: Effect.Effect<A, E, R>) => storage.transaction(effect)

  const {
    byEmail,
    byId,
    add,
    activeCount,
    find,
    regrouped,
    remove,
    forgetGroup,
    checkAddPerson,
    groupMembers,
    groupOf,
  } = peopleDeps

  const scimStatus = (recent: number) => readScimStatus(storage, recent)

  const scimGroup = Effect.fnUntraced(function* (name: string) {
    const [row] = yield* rows<{ created: string }>(
      "SELECT created FROM groups WHERE name = ? AND source = 'scim'",
      name,
    )

    return row === undefined ? null : { group: yield* groupOf(name), created: row.created }
  })

  const memberPeople = Effect.fnUntraced(function* (ids: ReadonlyArray<string>) {
    const found: Person[] = []

    for (const id of ids) {
      const person = yield* byId(id)

      if (person === null)
        return {
          problem: `there's no user "${id}" in this workspace: provision the user first`,
          found: [],
        }

      found.push(person)
    }

    return { problem: null, found }
  })

  const applyGroup = Effect.fnUntraced(function* (
    group: Group,
    changes: ReadonlyArray<GroupChange>,
  ) {
    const current = new Set((yield* groupMembers(group.name)).map((m) => m.id))
    let next = new Set(current)

    for (const change of changes) {
      if (change.kind === "name") {
        if (slug(change.displayName) !== group.name && change.displayName !== group.name)
          return {
            changed: [],
            problem: `a group's name can't change here: it is ${group.name} (from "${change.displayName}"), and access levels and rules name it. Make a new group and move the people`,
          }
      } else if (change.kind === "remove") {
        if (change.ids === "all") next.clear()
        else for (const id of change.ids) next.delete(id)
      } else {
        const people = yield* memberPeople(change.ids)

        if (people.problem !== null) return { problem: people.problem, changed: [] }

        const wanted = people.found.filter((p) => p.status !== "removed").map((p) => p.id)

        next = change.kind === "set" ? new Set(wanted) : new Set([...next, ...wanted])
      }
    }

    const added = [...next].filter((id) => !current.has(id))
    const removed = [...current].filter((id) => !next.has(id))

    yield* commit(
      Effect.gen(function* () {
        for (const id of added)
          yield* sql.exec(
            "INSERT INTO group_members (grp, person) VALUES (?, ?) ON CONFLICT DO NOTHING",
            group.name,
            id,
          )

        for (const id of removed)
          yield* sql.exec("DELETE FROM group_members WHERE grp = ? AND person = ?", group.name, id)
      }),
    )

    return { problem: null, changed: [...added, ...removed].map((id) => decodePersonId(id)) }
  })

  const applyUser = Effect.fnUntraced(function* (person: Person, fields: UserFields) {
    if (fields.userName !== undefined && emailOf(fields.userName) !== person.email)
      return {
        problem: `a user's userName can't change: OpenBelt knows ${person.email} by that email, and everything they wrote is signed with it. Provision the new email as a new user`,
      }

    const did: string[] = []

    if (fields.active === false && person.status !== "removed") {
      const removed = yield* remove(person, DIRECTORY)

      did.push(
        `deactivated ${person.email}: ${removed.revoked} tokens revoked, ${removed.credentials} connection tokens deleted, ${removed.closed} open pages closed`,
      )
    }

    // A directory brings back whom it deactivated, not whom an admin removed here: its profile
    // updates say active true all the time, and they must not undo that.
    if (fields.active === true && person.status === "removed" && person.removedBy !== DIRECTORY)
      return {
        conflict: `${person.email} was removed from the workspace by ${person.removedBy}, not by your directory, so it won't bring them back: an admin invites them again (Settings > People) if that's a mistake`,
      }

    if (fields.active === true && person.status === "removed") {
      yield* checkAddPerson(yield* activeCount())

      yield* sql.exec(
        "UPDATE people SET removed = NULL, removed_by = NULL, joined = NULL, invited_by = ?, role = 'member' WHERE id = ?",
        "SCIM",
        person.id,
      )
      did.push(`reactivated ${person.email} as a member`)
    }

    if (fields.name !== undefined && fields.name !== person.name) {
      yield* sql.exec("UPDATE people SET name = ? WHERE id = ?", fields.name, person.id)
      did.push(`renamed ${person.email}`)
    }

    return { did: did.length === 0 ? `${person.email}: nothing to change` : did.join("; ") }
  })

  const scim = Effect.fnUntraced(function* (
    workspace: string,
    token: string,
    method: string,
    path: string,
    query: URLSearchParams,
    text: string,
    trace: string,
    origin: string,
  ) {
    const base = `${origin}/scim/v2`

    const [known] = yield* rows<{ id: string; revoked: string | null }>(
      "SELECT id, revoked FROM scim_tokens WHERE hash = ?",
      yield* hashToken(token),
    )

    if (known === undefined || known.revoked !== null) {
      yield* Effect.logInfo(
        `${workspace}: scim ${method} ${path} refused: ${known === undefined ? "not a SCIM token of this workspace" : "revoked"}`,
      ).pipe(Effect.annotateLogs({ trace, workspace }))

      return scimError(
        401,
        known === undefined
          ? `that isn't a SCIM token of ${workspace}: make one on the People page's Sync tab or with bun run workspace scim token`
          : `this SCIM token of ${workspace} was revoked on ${known.revoked?.slice(0, 10)}: make another on the People page's Sync tab`,
      )
    }

    const allowed = yield* Effect.result(checkScim())

    if (Result.isFailure(allowed)) return scimError(403, allowed.failure.message)

    const json = text === "" ? Option.some(null) : decodeJson(text)

    const run: Effect.Effect<ScimAnswer, never, HoldingTurn> = Effect.gen(function* () {
      const bad = (detail: string, type?: Parameters<typeof scimError>[2]) =>
        answered(scimError(400, detail, type), `refused: ${detail}`)

      const missing = (what: string) => answered(scimError(404, `there's no ${what}`), `no ${what}`)

      const sent = Option.getOrUndefined(json)

      const users = /^\/Users(?:\/([^/]+))?$/.exec(path)
      const groupsMatch = /^\/Groups(?:\/([^/]+))?$/.exec(path)

      if (method === "GET" && path === "/ServiceProviderConfig")
        return answered(
          { status: 200, body: serviceProviderConfig(base) },
          "service provider config",
        )

      if (method === "GET" && path === "/ResourceTypes")
        return answered(
          { status: 200, body: listResponse(resourceTypes(base), 2, 1) },
          "resource types",
        )

      if (method === "GET" && path === "/Schemas")
        return answered({ status: 200, body: listResponse([], 0, 1) }, "schemas")

      if (users !== null) {
        const [, id] = users

        if (id === undefined) {
          if (method === "GET") {
            const { start, count } = scimPage(query)
            const filter = query.get("filter")

            if (filter !== null) {
              const parsed = parseFilter(filter)

              if (Option.isNone(parsed))
                return bad(
                  `the filter ${filter} isn't supported: send userName eq "ada@acme.com" (or id eq "...")`,
                  "invalidFilter",
                )

              const { attribute, value } = parsed.value

              const found =
                attribute === "username" || attribute === "emails.value"
                  ? yield* byEmail(value.trim().toLowerCase())
                  : attribute === "id"
                    ? yield* byId(value)
                    : attribute === "externalid"
                      ? null
                      : undefined

              if (found === undefined)
                return bad(
                  `the filter on ${attribute} isn't supported: send userName eq "..." or id eq "..."`,
                  "invalidFilter",
                )

              const all = found === null ? [] : [userResource(found, base)]

              return answered(
                {
                  status: 200,
                  body: listResponse(all.slice(start - 1, start - 1 + count), all.length, start),
                },
                `${all.length} users for ${filter}`,
              )
            }

            const everyone = (yield* rows<PersonRow>(`${PEOPLE} ORDER BY p.email`)).map(toPerson)

            return answered(
              {
                status: 200,
                body: listResponse(
                  everyone.slice(start - 1, start - 1 + count).map((p) => userResource(p, base)),
                  everyone.length,
                  start,
                ),
              },
              `listed ${everyone.length} users`,
            )
          }

          if (method === "POST") {
            const body = sent

            if (body === undefined) return bad("the body isn't JSON", "invalidSyntax")

            const fields = userFields(body)

            if ("problem" in fields) return bad(fields.problem, "invalidValue")

            const email = emailOf(fields.userName ?? "")

            if (email === undefined)
              return bad(
                `userName must be the person's email, like "ada@acme.com" (got "${(fields.userName ?? "").slice(0, 80)}"): in Okta, set the application username to the email`,
                "invalidValue",
              )

            const existing = yield* byEmail(email)

            if (existing !== null)
              return answered(
                scimError(
                  409,
                  `${email} already exists here (id ${existing.id}${existing.status === "removed" ? ", deactivated: PATCH active to true to bring them back" : ""})`,
                  "uniqueness",
                ),
                `409: ${email} exists`,
              )

            if (fields.active !== false) yield* checkAddPerson(yield* activeCount())

            const made = yield* add(email, {
              name: fields.name ?? defaultName(email),
              role: "member",
              invitedBy: "SCIM",
              joined: null,
            })

            const result = fields.active === false ? yield* remove(made, DIRECTORY) : null

            return answered(
              {
                status: 201,
                body: userResource(result === null ? made : result.person, base),
              },
              `provisioned ${email}${result === null ? "" : " (inactive)"}`,
            )
          }
        } else {
          const person = yield* byId(id)

          if (person === null) return missing(`user ${id}`)

          if (method === "GET")
            return answered(
              { status: 200, body: userResource(person, base) },
              `read ${person.email}`,
            )

          if (method === "DELETE") {
            const done = yield* applyUser(person, { active: false })

            return answered(
              { status: 204, body: null },
              "problem" in done ? done.problem : "conflict" in done ? done.conflict : done.did,
            )
          }

          if (method === "PUT" || method === "PATCH") {
            const body = sent

            if (body === undefined) return bad("the body isn't JSON", "invalidSyntax")

            const patch = method === "PATCH" ? Schema.decodeUnknownOption(PatchRequest)(body) : null

            if (patch !== null && Option.isNone(patch))
              return bad(
                'send {"schemas": ["urn:ietf:params:scim:api:messages:2.0:PatchOp"], "Operations": [{"op": "replace", "value": {"active": false}}]}',
                "invalidSyntax",
              )

            const fields = patch === null ? userFields(body) : userPatch(patch.value.Operations)

            if ("problem" in fields) return bad(fields.problem, "invalidValue")

            const done = yield* applyUser(person, fields)

            if ("problem" in done) return bad(done.problem, "mutability")

            if ("conflict" in done)
              return answered(scimError(409, done.conflict), `409: ${done.conflict}`)

            return answered(
              { status: 200, body: userResource(yield* find(person.id), base) },
              done.did,
            )
          }
        }
      }

      if (groupsMatch !== null) {
        const [, id] = groupsMatch

        if (id === undefined) {
          if (method === "GET") {
            const { start, count } = scimPage(query)
            const filter = query.get("filter")

            const names = (yield* rows<{ name: string; external_id: string | null }>(
              "SELECT name, external_id FROM groups WHERE source = 'scim' ORDER BY name",
            )).filter((g) => {
              if (filter === null) return true

              const parsed = parseFilter(filter)

              if (Option.isNone(parsed)) return false

              const { attribute, value } = parsed.value

              if (attribute === "displayname") return g.name === slug(value) || g.name === value

              if (attribute === "id") return g.name === value

              return attribute === "externalid" && g.external_id === value
            })

            if (filter !== null && Option.isNone(parseFilter(filter)))
              return bad(
                `the filter ${filter} isn't supported: send displayName eq "Engineering" (or id eq "...")`,
                "invalidFilter",
              )

            const found = yield* Effect.forEach(names.slice(start - 1, start - 1 + count), (g) =>
              scimGroup(g.name),
            )

            return answered(
              {
                status: 200,
                body: listResponse(
                  found.flatMap((g) =>
                    g === null ? [] : [groupResource(g.group, g.created, base)],
                  ),
                  names.length,
                  start,
                ),
              },
              `${names.length} groups${filter === null ? "" : ` for ${filter}`}`,
            )
          }

          if (method === "POST") {
            const body = sent

            if (body === undefined) return bad("the body isn't JSON", "invalidSyntax")

            const changes = groupBody(body)

            if ("problem" in changes) return bad(changes.problem, "invalidValue")

            const display = changes.find((c) => c.kind === "name")

            if (display === undefined || display.kind !== "name")
              return bad("a group needs a displayName", "invalidValue")

            const name = slug(display.displayName)
            const problem = groupNameProblem(name)

            if (problem !== undefined)
              return bad(
                `the group "${display.displayName}" can't be an OpenBelt group (${problem}): rename it in your directory`,
                "invalidValue",
              )

            const [taken] = yield* rows<{ source: string }>(
              "SELECT source FROM groups WHERE name = ?",
              name,
            )

            if (taken !== undefined)
              return answered(
                scimError(
                  409,
                  taken.source === "scim"
                    ? `the group ${name} already exists (id ${name})`
                    : `a group named ${name} already exists here, made in OpenBelt: delete it, or rename the group in your directory`,
                  "uniqueness",
                ),
                `409: ${name} exists`,
              )

            const external = Option.getOrUndefined(decodeExternalId(body))?.externalId

            yield* sql.exec(
              "INSERT INTO groups (name, source, external_id, created) VALUES (?, 'scim', ?, ?)",
              name,
              external ?? name,
              new Date().toISOString(),
            )

            const applied = yield* applyGroup(yield* groupOf(name), changes)

            if (applied.problem !== null) {
              yield* sql.exec("DELETE FROM groups WHERE name = ?", name)

              return bad(applied.problem, "invalidValue")
            }

            yield* regrouped(applied.changed, `synced ${name} from your directory`)

            const made = yield* scimGroup(name)

            return answered(
              {
                status: 201,
                body: made === null ? {} : groupResource(made.group, made.created, base),
              },
              `made the group ${name} with ${applied.changed.length} people`,
            )
          }
        } else {
          const found = yield* scimGroup(id)

          if (found === null) return missing(`group ${id}`)

          if (method === "GET")
            return answered(
              { status: 200, body: groupResource(found.group, found.created, base) },
              `read ${id}`,
            )

          if (method === "DELETE") {
            const members = found.group.members.map((m) => m.id)

            yield* commit(
              Effect.gen(function* () {
                yield* sql.exec("DELETE FROM group_members WHERE grp = ?", id)
                yield* sql.exec("DELETE FROM groups WHERE name = ?", id)
                yield* forgetGroup(id)
              }),
            )
            yield* regrouped(members, `the group ${id} was deleted by your directory`)

            return answered({ status: 204, body: null }, `deleted the group ${id}`)
          }

          if (method === "PUT" || method === "PATCH") {
            const body = sent

            if (body === undefined) return bad("the body isn't JSON", "invalidSyntax")

            const patch = method === "PATCH" ? Schema.decodeUnknownOption(PatchRequest)(body) : null

            if (patch !== null && Option.isNone(patch))
              return bad(
                'send {"schemas": ["urn:ietf:params:scim:api:messages:2.0:PatchOp"], "Operations": [{"op": "add", "path": "members", "value": [{"value": "p_..."}]}]}',
                "invalidSyntax",
              )

            const changes = patch === null ? groupBody(body) : groupPatch(patch.value.Operations)

            if ("problem" in changes) return bad(changes.problem, "invalidValue")

            const applied = yield* applyGroup(found.group, changes)

            if (applied.problem !== null) return bad(applied.problem, "invalidValue")

            yield* regrouped(applied.changed, `synced ${id} from your directory`)

            const now = yield* scimGroup(id)

            return answered(
              {
                status: 200,
                body: now === null ? {} : groupResource(now.group, now.created, base),
              },
              `${id}: ${applied.changed.length} people changed`,
            )
          }
        }
      }

      return answered(
        scimError(
          method === "GET" || method === "POST" ? 404 : 405,
          `there's no ${method} /scim/v2${path}. OpenBelt serves /Users and /Groups (GET with filter, POST, PUT, PATCH, DELETE), /ServiceProviderConfig and /ResourceTypes`,
        ),
        `no route ${method} ${path}`,
      )
    }).pipe(
      Effect.catchTag("Refused", (e) =>
        Effect.succeed(answered(scimError(409, e.message), `refused: ${e.message}`)),
      ),
    )

    const answer = yield* run
    const now = new Date().toISOString()

    const shown = loggable(text)

    yield* sql.exec(
      "INSERT INTO scim_log (at, method, path, status, note, body, trace, token) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      now,
      method,
      query.size === 0 ? path : `${path}?${query.toString()}`,
      answer.status,
      answer.note,
      shown,
      trace,
      known.id,
    )
    yield* sql.exec(`DELETE FROM scim_log WHERE n <= (SELECT MAX(n) FROM scim_log) - ${SCIM_KEPT}`)
    yield* sql.exec("UPDATE scim_tokens SET last_used = ? WHERE id = ?", now, known.id)
    yield* Effect.logInfo(
      `${workspace}: scim ${method} ${path}${query.size === 0 ? "" : `?${query.toString()}`} → ${answer.status}: ${answer.note}`,
    ).pipe(Effect.annotateLogs({ trace, workspace }))

    return { status: answer.status, body: answer.body }
  })

  return { scim, scimStatus }
}
