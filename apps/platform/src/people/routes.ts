import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { fromBase64, ICON_RULES, iconProblem } from "../lib/icons.ts"
import {
  AgentApps,
  AgentLevel,
  appsName,
  Email,
  type ErrorCode,
  GroupIcon,
  groupNameProblem,
  type Held,
  Joining as JoiningSchema,
  type Json,
  LEVELS,
  LIMITED_CANT_MANAGE,
  narrowApps,
  narrowLevel,
  onApps,
  type Person,
  Refused,
  Role as RoleSchema,
  type WorkspaceName,
} from "@openbelt/model"
import type { PeopleAvatars } from "./avatars.ts"
import type { PeopleGroups } from "./groups.ts"
import type { PeopleScim } from "./scim.ts"
import type { PeopleStore } from "./store.ts"
import type { PeopleTokens } from "./tokens.ts"
import {
  askAdmins,
  decodePersonId,
  defaultName,
  EmbedSchema,
  hashToken,
  hex,
  type Member,
  PEOPLE,
  type PersonRow,
  sentence,
  toPerson,
} from "./types.ts"

/** The /_workspace routes that let someone into the workspace. */
const LETS_IN = new Set([
  "POST workspace/people/invite",
  "POST workspace/joining",
  "POST workspace/scim/token",
])

type Answer = { readonly status: number; readonly body: Readonly<Record<string, Json>> }

const TokenRequest = Schema.Struct({
  days: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 365 }))),
  label: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(60))),
  apps: Schema.optionalKey(AgentApps),
  level: Schema.optionalKey(AgentLevel),
})

const AppsRequest = Schema.Struct({ id: Schema.String, apps: AgentApps })

const LevelRequest = Schema.Struct({ id: Schema.String, level: AgentLevel })

const Who = Schema.String.check(Schema.isMinLength(1))

export const openRoutes = (
  store: PeopleStore,
  groups: PeopleGroups,
  tokens: PeopleTokens,
  avatars: PeopleAvatars,
  scim: PeopleScim,
) => {
  const {
    sql,
    kv,
    rows,
    commit,
    deps,
    joining,
    embedding,
    byEmail,
    add,
    admins,
    activeCount,
    find,
    keepAnAdmin,
    regrouped,
    remove,
    whoami,
  } = store

  const { disconnect, forgetGroup, shut, billing } = deps
  const { groupOf, openbelt } = groups

  const act = Effect.fnUntraced(function* (
    workspace: WorkspaceName,
    origin: string,
    caller: Member,
    route: string,
    method: string,
    text: string,
    trace: string,
    held: Held,
    callerScopes?: ReadonlyArray<string>,
  ) {
    const within = held.apps

    /** A refusal: `error` for an agent, and `said` for a person's page when it has one (Refused's said). */
    const fail = (status: number, code: ErrorCode, error: string, said?: string): Answer => ({
      status,
      body: said === undefined ? { error, code, trace } : { error, code, trace, said },
    })

    const body = <S extends Schema.Top & { readonly DecodingServices: never }>(
      schema: S,
      usage: string,
    ) =>
      Result.match(
        Schema.decodeUnknownResult(Schema.fromJsonString(schema))(text === "" ? "{}" : text),
        {
          onFailure: (issue) =>
            Effect.fail(
              new Refused({
                message: `send JSON like ${usage} (${issue.message.split("\n")[0]})`,
                said: sentence(issue.message.split("\n")[0] ?? ""),
              }),
            ),
          onSuccess: (value: S["Type"]) => Effect.succeed(value),
        },
      )

    const log = (line: string) =>
      Effect.logInfo(`${workspace}: ${caller.email} ${line}`).pipe(
        Effect.annotateLogs({ trace, workspace }),
      )

    const done = (answer: Readonly<Record<string, Json>>): Answer => ({
      status: 200,
      body: { ...answer, trace },
    })

    const run = Effect.gen(function* () {
      const why = shut()

      // Letting anyone in (an invite, open joining, a directory's token) waits for a person to own the workspace.
      if (why !== undefined && LETS_IN.has(`${method} ${route}`))
        return yield* new Refused({ message: why })

      switch (`${method} ${route}`) {
        case "GET me/whoami":
          return done(yield* whoami(workspace, caller.id))
        case "GET me/tokens":
          return done({ tokens: yield* tokens.tokens(caller.id) })
        case "POST me/tokens/create": {
          const { days, label, apps, level } = yield* body(
            TokenRequest,
            '{"label": "laptop", "days": 30, "apps": "yours", "level": "draft"}',
          )

          const made = yield* tokens.mint(
            yield* find(caller.id),
            days,
            label,
            yield* narrowApps(apps, within),
            yield* narrowLevel(level, held.level),
            callerScopes,
          )

          yield* log(`made a token (${made.id})`)

          // The token works only at this workspace's own host, never at the base host's one MCP address: say where.
          return done({
            ...made,
            expires: made.expires ?? "never",
            workspace_url: origin,
            mcp_url: `${origin}/mcp`,
            next: `Send it as "Authorization: Bearer <token>" to mcp_url (${origin}/mcp), the only address that accepts it. It can do "${LEVELS[made.level].name}" (token_level_set changes that).${onApps(
              made.apps,
              {
                every: () => "",
                yours: () =>
                  " It may use only your own apps, and each one you make later (token_apps_set changes that).",
                some: (names) =>
                  ` It may use only ${names.join(", ") || "no apps"} (making them, if they don't exist yet), and no other app; token_apps_set changes that.`,
              },
            )}`,
          })
        }

        case "POST me/tokens/level": {
          if (within !== "every") return yield* new Refused({ message: LIMITED_CANT_MANAGE })

          const { id, level } = yield* body(LevelRequest, '{"id": "t_...", "level": "draft"}')

          yield* tokens.setTokenLevel(caller.id, id, level)
          yield* log(`set token ${id}'s level to ${level}`)

          return done({ id, level })
        }

        case "POST me/tokens/apps": {
          if (within !== "every") return yield* new Refused({ message: LIMITED_CANT_MANAGE })

          const { id, apps } = yield* body(
            AppsRequest,
            '{"id": "t_...", "apps": "every" | "yours" | ["standup"]}',
          )

          yield* tokens.setTokenApps(caller.id, id, apps)
          yield* log(`set token ${id}'s apps to ${appsName(apps)}`)

          return done({ id, apps })
        }

        case "POST me/tokens/revoke": {
          if (within !== "every") return yield* new Refused({ message: LIMITED_CANT_MANAGE })

          const { id } = yield* body(Schema.Struct({ id: Schema.String }), '{"id": "t_..."}')

          yield* tokens.revoke(id, `${caller.email} revoked it`, caller.id)
          yield* log(`revoked their token ${id}`)

          return done({ revoked: id })
        }
      }

      if (caller.role !== "admin") {
        return fail(
          403,
          "not_admin",
          `/_workspace is for ${workspace}'s admins, and ${caller.email} is a member. ${askAdmins(yield* admins(), `do it, or make you an admin`)}`,
        )
      }

      switch (`${method} ${route}`) {
        case "GET workspace/people":
          return done({
            joining: joining(),
            people: (yield* rows<PersonRow>(`${PEOPLE} ORDER BY p.email`)).map(toPerson),
          })
        case "POST workspace/people/invite": {
          const asked = yield* body(
            Schema.Struct({
              email: Email,
              name: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(100))),
              role: Schema.optionalKey(RoleSchema),
            }),
            '{"email": "dave@acme.com", "name": "Dave", "role": "member"}',
          )

          const existing = yield* byEmail(asked.email)
          const role = asked.role ?? "member"

          if (existing === null) {
            yield* billing.checkAddPerson(yield* activeCount())

            const person = yield* add(asked.email, {
              name: asked.name ?? defaultName(asked.email),
              role,
              invitedBy: caller.email,
              joined: null,
            })

            yield* log(`invited ${person.email} as ${role}`)

            return done({ person, invited: true })
          }

          if (existing.status === "removed") {
            yield* billing.checkAddPerson(yield* activeCount())

            yield* sql.exec(
              "UPDATE people SET removed = NULL, removed_by = NULL, joined = NULL, invited_by = ?, role = ? WHERE id = ?",
              caller.email,
              role,
              existing.id,
            )
            yield* log(`invited ${existing.email} again, as ${role}`)

            return done({ person: yield* find(existing.id), invited: true })
          }

          // Already here: nothing changes (a role changes only through people/role, never as a side effect of an invite).
          return done({ person: existing, invited: false })
        }

        case "POST workspace/people/remove": {
          const { person: who } = yield* body(
            Schema.Struct({ person: Who }),
            '{"person": "dave@acme.com"}',
          )

          const removed = yield* remove(yield* find(who), caller.email)

          yield* log(
            `removed ${removed.person.email}: ${removed.revoked} tokens revoked, ${removed.credentials} connection tokens deleted, ${removed.closed} open pages closed`,
          )

          return done(removed)
        }

        case "POST workspace/people/role": {
          const asked = yield* body(
            Schema.Struct({ person: Who, role: RoleSchema }),
            '{"person": "dave@acme.com", "role": "admin"}',
          )

          const person = yield* find(asked.person)

          if (person.status === "removed") {
            return yield* new Refused({
              message: `${person.email} was removed from the workspace: invite them again (people/invite with a role) instead`,
              said: `${person.email} was removed. Invite them again instead.`,
            })
          }

          if (asked.role === "member") yield* keepAnAdmin(person, "made a member")

          yield* sql.exec("UPDATE people SET role = ? WHERE id = ?", asked.role, person.id)

          if (person.role === "admin" && asked.role === "member") {
            const apps = [
              ...new Set([
                ...(yield* rows<{ app: string }>(
                  "SELECT app FROM visits WHERE person = ?",
                  person.id,
                )).map((v) => v.app),
                ...(yield* rows<{ id: string }>(
                  "SELECT id FROM apps WHERE view = 'private' AND owner != ?",
                  person.email,
                )).map((a) => a.id),
              ]),
            ]

            yield* disconnect(person.email, apps, "no longer an admin", "signed_out")
          }

          yield* log(`made ${person.email} ${asked.role}`)

          return done({ person: yield* find(person.id) })
        }

        case "GET workspace/embed":
          return done({ apps: embedding() })
        case "POST workspace/embed": {
          const asked = yield* body(
            Schema.Struct({ apps: EmbedSchema }),
            '{"apps": ["builder"]} (app names, at most 10; [] for none)',
          )

          const unique = [...new Set(asked.apps)]

          kv.put("embed", JSON.stringify(unique))
          yield* log(
            unique.length === 0
              ? "let no app embed another"
              : `let ${unique.join(", ")} embed the workspace's other apps`,
          )

          return done({ apps: unique })
        }

        case "GET workspace/joining":
          return done({ joining: joining() })
        case "POST workspace/joining": {
          const asked = yield* body(
            Schema.Struct({ joining: JoiningSchema }),
            '{"joining": "invite"} (or "open")',
          )

          kv.put("joining", asked.joining)
          yield* log(`set joining to ${asked.joining}`)

          return done({ joining: asked.joining })
        }

        case "POST workspace/icon": {
          const asked = yield* body(
            Schema.Struct({ type: Schema.String, base64: Schema.String }),
            '{"type": "image/png", "base64": "iVBORw0..."}',
          )

          const bytes = fromBase64(asked.base64)

          const problem =
            bytes === undefined ? "base64 isn't base64" : iconProblem(asked.type, bytes)

          if (problem !== undefined || bytes === undefined)
            return yield* new Refused({ message: `${problem ?? ""}: ${ICON_RULES}` })

          const saved = yield* avatars.setWorkspaceIcon(asked.type, bytes, caller.email)

          yield* log(
            `set the workspace's icon (${asked.type}, ${bytes.length} bytes, ${saved.hash})`,
          )

          return done({ icon: saved.icon, type: asked.type, bytes: bytes.length })
        }

        case "POST workspace/icon/clear": {
          yield* avatars.clearWorkspaceIcon()
          yield* log("removed the workspace's icon")

          return done({ icon: null })
        }

        case "GET workspace/groups": {
          const names = yield* rows<{ name: string }>("SELECT name FROM groups ORDER BY name")

          return done({ groups: yield* Effect.forEach(names, (g) => groupOf(g.name)) })
        }

        case "POST workspace/groups/create": {
          const { name, icon } = yield* body(
            Schema.Struct({ name: Schema.String, icon: Schema.optionalKey(GroupIcon) }),
            '{"name": "support"} (and "icon": "headset" to pick its icon)',
          )

          const problem = groupNameProblem(name)

          if (problem !== undefined) return yield* new Refused({ message: problem })

          const made =
            (yield* (yield* sql.exec(
              "INSERT INTO groups (name, source, external_id, created, icon) VALUES (?, 'openbelt', NULL, ?, ?) ON CONFLICT (name) DO NOTHING",
              name,
              new Date().toISOString(),
              icon ?? null,
            )).rowsWritten) > 0

          if (made) yield* log(`made the group ${name}`)

          return done({ group: yield* groupOf(name), created: made })
        }

        case "POST workspace/groups/icon": {
          const asked = yield* body(
            Schema.Struct({
              name: Schema.String,
              icon: Schema.NullOr(Schema.Union([GroupIcon, Schema.Literal("")])),
            }),
            '{"name": "support", "icon": "headset"} (or "icon": null to pick it from the name again)',
          )

          const { name } = asked
          const icon = asked.icon === "" ? null : asked.icon

          yield* groupOf(name)
          yield* sql.exec("UPDATE groups SET icon = ? WHERE name = ?", icon, name)
          yield* log(
            icon === null
              ? `set the group ${name}'s icon back to the one its name picks`
              : `set the group ${name}'s icon to ${icon}`,
          )

          return done({ group: yield* groupOf(name) })
        }

        case "POST workspace/groups/delete": {
          const { name } = yield* body(
            Schema.Struct({ name: Schema.String }),
            '{"name": "support"}',
          )

          yield* openbelt(name)

          const members = (yield* rows<{ person: string }>(
            "SELECT person FROM group_members WHERE grp = ?",
            name,
          )).map((m) => decodePersonId(m.person))

          yield* commit(
            Effect.gen(function* () {
              yield* sql.exec("DELETE FROM group_members WHERE grp = ?", name)
              yield* sql.exec("DELETE FROM groups WHERE name = ?", name)
              yield* forgetGroup(name)
            }),
          )
          yield* log(`deleted the group ${name}`)
          yield* regrouped(members, `the group ${name} was deleted`)

          return done({ deleted: name })
        }

        case "POST workspace/groups/add": {
          const asked = yield* body(
            Schema.Union([
              Schema.Struct({ group: Schema.String, person: Who }),
              Schema.Struct({
                group: Schema.String,
                people: Schema.Array(Who).check(Schema.isMinLength(1)),
              }),
            ]),
            '{"group": "support", "person": "dave@acme.com"} or {"group": "support", "people": ["dave@acme.com", "erin@acme.com"]}',
          )

          yield* openbelt(asked.group)

          const people: Array<Person> = []

          // Everyone is found before anyone is added, so a bad name adds nobody.
          for (const who of "person" in asked ? [asked.person] : asked.people) {
            const person = yield* find(who)

            if (person.status === "removed") {
              return yield* new Refused({
                message: `${person.email} was removed from the workspace, so they can't join a group: invite them again first`,
              })
            }

            people.push(person)
          }

          for (const person of people) {
            yield* sql.exec(
              "INSERT INTO group_members (grp, person) VALUES (?, ?) ON CONFLICT DO NOTHING",
              asked.group,
              person.id,
            )
            yield* log(`added ${person.email} to ${asked.group}`)
          }

          yield* regrouped(
            people.map((p) => p.id),
            `added to ${asked.group}`,
          )

          return done({ group: yield* groupOf(asked.group) })
        }

        case "POST workspace/groups/remove": {
          const asked = yield* body(
            Schema.Struct({ group: Schema.String, person: Who }),
            '{"group": "support", "person": "dave@acme.com"}',
          )

          yield* openbelt(asked.group)

          const person = yield* find(asked.person)

          yield* sql.exec(
            "DELETE FROM group_members WHERE grp = ? AND person = ?",
            asked.group,
            person.id,
          )
          yield* log(`took ${person.email} out of ${asked.group}`)
          yield* regrouped([person.id], `taken out of ${asked.group}`)

          return done({ group: yield* groupOf(asked.group) })
        }

        case "GET workspace/scim":
          return done(yield* scim.scimStatus(30))
        case "POST workspace/scim/token": {
          yield* billing.checkScim()

          const { label } = yield* body(
            Schema.Struct({
              label: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(60))),
            }),
            '{"label": "okta"}',
          )

          const token = `prs_${hex(24)}`
          const id = `s_${hex(6)}`

          yield* sql.exec(
            "INSERT INTO scim_tokens (hash, id, label, created, made_by) VALUES (?, ?, ?, ?, ?)",
            yield* hashToken(token),
            id,
            label ?? "",
            new Date().toISOString(),
            caller.email,
          )
          yield* log(`made a SCIM token (${id})`)

          return done({ token, id })
        }

        case "POST workspace/scim/revoke": {
          const { id } = yield* body(Schema.Struct({ id: Schema.String }), '{"id": "s_..."}')

          const revoked = yield* sql.exec(
            "UPDATE scim_tokens SET revoked = ? WHERE id = ? AND revoked IS NULL",
            new Date().toISOString(),
            id,
          )

          if ((yield* revoked.rowsWritten) === 0)
            return yield* new Refused({
              message: `there's no SCIM token ${id} that works: workspace scim lists them`,
              said: "That directory token is already gone. Reload the page.",
            })

          yield* log(`revoked the SCIM token ${id}`)

          return done({ revoked: id })
        }

        case "GET workspace/tokens":
          return done({ tokens: yield* tokens.tokens(undefined) })
        case "POST workspace/tokens/revoke": {
          const { id } = yield* body(Schema.Struct({ id: Schema.String }), '{"id": "t_..."}')

          yield* tokens.revoke(id, `revoked by ${caller.email}, an admin`, undefined)
          yield* log(`revoked the token ${id}`)

          return done({ revoked: id })
        }
      }

      return fail(
        404,
        "missing",
        `there's no ${method} /_${route}. /_workspace takes GET people, groups, tokens, joining, embed; POST people/invite, people/remove, people/role, groups/create, groups/icon, groups/delete, groups/add, groups/remove, tokens/revoke, joining, embed, icon, icon/clear. /_me takes GET whoami, tokens; POST tokens/create, tokens/revoke. Connections: /_workspace/connections, /_workspace/access, /_workspace/explain, /_workspace/activity and /_me/connections (docs/connections.md). bun run workspace does each.`,
      )
    })

    return yield* run.pipe(
      Effect.catchTag("Refused", (e) => Effect.succeed(fail(400, "invalid", e.message, e.said))),
    )
  })

  return { act }
}
