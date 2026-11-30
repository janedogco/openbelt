import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { shownDecision, takesWorkspace } from "./access.ts"
import { connectionNameProblem, Refused, type ErrorCode, type Json } from "@openbelt/model"
import { findIcon } from "./icon.ts"
import { fromBase64, ICON_RULES, iconProblem } from "../lib/icons.ts"
import { baseProblem, BEARER, readSource } from "./apis.ts"
import {
  apiFromCatalog,
  CatalogAdd,
  fixesOf,
  fromCatalog,
  hasMark,
  providerAt,
  providerById,
  testOf,
} from "./providers.ts"
import { connectUrl } from "./signins/context.ts"
import { keyOf, scopesOf, TOKEN } from "./signins/index.ts"
import { redact, resolvesPrivate, urlProblem } from "./upstream.ts"
import type { ConnectionsBase } from "./context.ts"
import type { ConnectionsRefreshView } from "./refresh-view.ts"
import type { ConnectionsSignInsAsks } from "./signins-asks.ts"
import type { ConnectionsCalls } from "./calls.ts"
import {
  ActivityRequest,
  apiOf,
  AskMore,
  AsksOf,
  authFrom,
  authShown,
  bare,
  ClientBody,
  ConnectBody,
  ConnectionLimitsBody,
  decodeCredential,
  EVERY_TOOL,
  ExplainRequest,
  IconBody,
  KEEP_CALLS,
  LevelChange,
  Named,
  NewApiConnection,
  NewConnection,
  NO_TOOLS,
  OwnLevel,
  OwnTool,
  serverOf,
  tokenOf,
  ToolChange,
  type Answer,
  type ApiAdd,
  type Caller,
  type ConnectionRow,
  type Directory,
} from "./shared.ts"

export const openConnectionsAct = (
  base: ConnectionsBase,
  rv: ConnectionsRefreshView,
  sa: ConnectionsSignInsAsks,
  calls: ConnectionsCalls,
) => {
  const {
    sql,
    upstream,
    signins,
    reach,
    toolCalls,
    checkAccessControls,
    rows,
    commit,
    storeIcon,
    connectionRow,
    toolsOf,
    listerOf,
    testCall,
    activity,
    describe,
  } = base

  const { refresh, viewOf } = rv
  const { startSignIn, setToken, setOwnToken, setOwn, unask, askMore, openAsks, askGroups } = sa
  const { judge, judgeApp } = calls

  return Effect.fnUntraced(function* (
    workspace: string,
    origin: string,
    caller: Caller,
    route: string,
    method: string,
    text: string,
    trace: string,
    directory: Directory,
  ) {
    /** A refusal: `error` for an agent, and `said` for a person's page when it has one (Refused's said). */
    const fail = (status: number, code: ErrorCode, error: string, said?: string): Answer => ({
      status,
      body:
        said === undefined
          ? { error: redact(error, tokenOf(text)), code, trace }
          : { error: redact(error, tokenOf(text)), code, trace, said },
    })

    const done = (answer: Readonly<Record<string, Json>>): Answer => ({
      status: 200,
      body: { ...answer, trace },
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
              new Refused({ message: `send JSON like ${usage} (${issue.message.split("\n")[0]})` }),
            ),
          onSuccess: (value: S["Type"]) => Effect.succeed(value),
        },
      )

    const log = (line: string) =>
      Effect.logInfo(`${workspace}: ${caller.email} ${line}`).pipe(
        Effect.annotateLogs({ trace, workspace }),
      )

    const member = Effect.fnUntraced(function* (who: string) {
      const person = yield* directory.find(who)

      if (person.status === "removed")
        return yield* new Refused({
          message: `${person.email} was removed from the workspace, so nothing set for them counts: invite them again first (bun run workspace people invite ${person.email})`,
          said: `${person.email} was removed. Invite them again first.`,
        })

      return person
    })

    const parts = route.split("/")
    const [scope = "", noun = ""] = parts

    const run = Effect.gen(function* () {
      if (scope === "me") {
        const me = yield* directory.find(caller.id)

        if (method === "GET" && parts.length === 2) {
          const all = yield* rows<ConnectionRow>("SELECT * FROM connections ORDER BY name")

          return done({
            connections: yield* Effect.forEach(all, (row) =>
              viewOf(row, me, directory, origin, false, EVERY_TOOL),
            ),
          })
        }

        const [, , name = "", what = "", clear] = parts

        if (method === "POST" && what === "token" && (clear === undefined || clear === "clear"))
          return done(
            yield* setOwnToken(me, name, clear === undefined ? text : undefined, log, origin),
          )

        if (method === "POST" && what === "connect" && clear === undefined) {
          const asked = yield* body(ConnectBody, '{"scope": "a scope a tool needed"}')

          return done(yield* startSignIn(me, name, "me", origin, "", scopesOf(asked.scope ?? "")))
        }

        if (method === "POST" && what === "signin" && clear === "refresh")
          return done(yield* signins.refreshNow(name, me.id, origin))

        if (method === "POST" && what === "own" && clear === undefined) {
          const asked = yield* body(OwnLevel, '{"level": "all" | "read" | "none"}')

          return done(yield* setOwn(me, name, asked, log))
        }

        if (method === "POST" && what === "own" && clear === "tool") {
          const asked = yield* body(OwnTool, '{"tool": "create_issue", "on": false}')

          return done(yield* setOwn(me, name, asked, log))
        }

        if (method === "POST" && what === "ask" && clear === undefined) {
          const asked = yield* body(AskMore, '{"want": "read" | "all", "note": "why you need it"}')

          return done(
            yield* askMore(me, name, asked.want, asked.note ?? "", directory, origin, log),
          )
        }

        if (method === "POST" && what === "ask" && clear === "cancel") {
          yield* unask(me, name, log)

          return done({ connection: name, asked: null })
        }

        return fail(
          404,
          "missing",
          `there's no ${method} /_${route}. /_me/connections lists the workspace's connections as you see them; POST /_me/connections/<name>/token sets your own token (the body is the token), and /_me/connections/<name>/token/clear clears it (or disconnects a sign-in); /connect gives the link that signs you in to a server that takes OAuth; /own {"level"} and /own/tool {"tool", "on"} choose less for yourself; /ask {"want", "note"} asks the admins for more, /ask/cancel takes it back.`,
        )
      }

      if (caller.role !== "admin") {
        const admins = yield* directory.admins()

        return fail(
          403,
          "not_admin",
          `/_${route} is for ${workspace}'s admins, and ${caller.email} is a member. ${admins.length === 0 ? "The workspace has no admins yet." : `Ask ${admins.join(" or ")}.`} The connections tool (MCP) or GET /_me/connections shows what you can use, and why.`,
        )
      }

      if (noun === "connections") {
        const [, , name = "", what = "", clear] = parts

        if (method === "GET" && parts.length === 2) {
          const all = yield* rows<ConnectionRow>("SELECT * FROM connections ORDER BY name")

          return done({
            connections: yield* Effect.forEach(all, (row) => describe(row, directory, origin)),
          })
        }

        if (method === "GET" && parts.length === 3)
          return done({
            connection: yield* describe(yield* connectionRow(name, "admin"), directory, origin),
          })

        if (method === "POST" && name === "add") {
          const sent = yield* body(
            Schema.Union([CatalogAdd, NewApiConnection, NewConnection]),
            '{"provider": "linear"} (OpenBelt\'s catalog), {"name": "deepwiki", "url": "https://mcp.deepwiki.com/mcp", "credential": "none" | "workspace" | "person" | "both", "everyone": "read"}, or an API: {"name": "petstore", "kind": "openapi" | "graphql", "spec": "<the OpenAPI spec\'s URL>", "credential": "none"}',
          )

          const addApi = Effect.fnUntraced(function* (adding: ApiAdd) {
            const nameProblem = connectionNameProblem(adding.name)

            if (nameProblem !== undefined) return yield* new Refused({ message: nameProblem })

            const auth = adding.auth === undefined ? undefined : authFrom(adding.auth)

            if (adding.auth !== undefined && auth === undefined)
              return yield* new Refused({
                message: `auth "${adding.auth.slice(0, 60)}" isn't one OpenBelt knows: bearer, basic (the token is user:password), header:<name> (an API key header) or query:<name>`,
              })

            if (adding.kind === "openapi" && adding.spec === undefined)
              return yield* new Refused({
                message:
                  "an OpenAPI connection needs spec: the spec's URL (JSON or YAML), read again on every refresh",
              })

            if (adding.kind === "graphql" && adding.url === undefined)
              return yield* new Refused({
                message:
                  "a GraphQL connection needs url: its endpoint, like https://countries.trevorblades.com",
              })

            const read =
              adding.kind === "openapi"
                ? yield* readSource(
                    adding.name,
                    "openapi",
                    adding.spec ?? null,
                    "",
                    BEARER,
                    undefined,
                    reach,
                    adding.tags ?? null,
                    fixesOf(adding.provider),
                  )
                : undefined

            const baseUrl = adding.url ?? read?.base
            const problem = baseProblem(baseUrl, reach)

            if (problem !== undefined || baseUrl === undefined)
              return yield* new Refused({
                message: `${problem ?? "no base URL"}${read?.base !== undefined && adding.url === undefined ? ` (the spec's server is ${read.base}): send the API's base URL as url` : ""}`,
              })

            yield* resolvesPrivate(baseUrl)

            const [existing] = yield* rows<ConnectionRow>(
              "SELECT * FROM connections WHERE name = ?",
              adding.name,
            )

            const before = existing === undefined ? undefined : apiOf(existing)

            const mergedHeaders =
              read?.headers === undefined && adding.headers === undefined
                ? undefined
                : { ...read?.headers, ...adding.headers }

            const baseSource = {
              kind: adding.kind,
              spec: adding.spec ?? null,
              auth: auth ?? read?.auth ?? BEARER,
              tags: adding.tags ?? null,
            }

            const source =
              mergedHeaders === undefined ? baseSource : { ...baseSource, headers: mergedHeaders }

            yield* commit(
              Effect.gen(function* () {
                yield* sql.exec(
                  `INSERT INTO connections (name, url, credential, everyone, created, created_by, provider, sign_in, api)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT (name) DO UPDATE SET url = excluded.url, credential = excluded.credential,
                     everyone = COALESCE(?, everyone), provider = excluded.provider, sign_in = excluded.sign_in, api = excluded.api`,
                  adding.name,
                  baseUrl,
                  adding.credential,
                  adding.everyone ?? "read",
                  new Date().toISOString(),
                  caller.email,
                  adding.provider,
                  adding.credential === "none"
                    ? null
                    : adding.signIn === undefined
                      ? "token"
                      : "oauth",
                  JSON.stringify(source),
                  adding.everyone ?? null,
                )
              }),
            )

            const moved = existing !== undefined && serverOf(existing.url) !== serverOf(baseUrl)

            if (moved) {
              yield* signins.moved(adding.name)
              yield* sql.exec("DELETE FROM app_consents WHERE connection = ?", adding.name)
            }

            const row = yield* connectionRow(adding.name, "admin")

            const signIn =
              adding.signIn === undefined || adding.credential === "none"
                ? yield* signins.discover(
                    row.name,
                    row.url,
                    true,
                    "token",
                    origin,
                    undefined,
                    undefined,
                  )
                : yield* signins.discoverApi(
                    row.name,
                    row.url,
                    adding.signIn.issuer,
                    origin,
                    adding.signIn.scopes,
                    adding.signIn.params,
                    row.provider,
                  )

            const picked = (adding.tags ?? ["*"]).filter(
              (t) => before?.tags === undefined || before.tags === null || !before.tags.includes(t),
            )

            const listed = yield* refresh(
              row,
              yield* listerOf(row, caller.id),
              origin,
              read,
              before === undefined
                ? []
                : picked.includes("*")
                  ? (read?.tools ?? []).flatMap((t) => t.tags)
                  : picked,
            )

            yield* log(
              `${existing === undefined ? "added" : "changed"} the connection ${adding.name} (${adding.provider === null ? "" : `the catalog's ${adding.provider}, `}${adding.kind} at ${baseUrl}${adding.spec === undefined ? "" : `, spec ${adding.spec}`}, credential ${adding.credential}, ${signIn === undefined ? `token as ${authShown(source.auth)}` : `signs in with OAuth at ${signIn.server.issuer}`}${adding.tags === undefined ? "" : `, tags ${adding.tags.join(", ")}`})${moved ? "; it moved to a new host, so its tokens and apps' consents were cleared" : ""}`,
            )

            const added = {
              connection: yield* describe(
                yield* connectionRow(adding.name, "admin"),
                directory,
                origin,
              ),
              added: existing === undefined,
              tokensCleared: moved,
              listed,
            }

            const test = testOf(adding.provider)

            if (test === undefined) return done(added)

            const tested = yield* testCall(row, source.auth, test)

            yield* log(
              `tested ${adding.name}.${test.tool}: ${tested.ok ? "ok" : "failed"}: ${tested.said}`,
            )

            return done({ ...added, tested })
          })

          if ("kind" in sent) {
            const baseAdd = {
              name: sent.name,
              kind: sent.kind,
              spec: sent.spec,
              url: sent.url,
              credential: sent.credential,
              everyone: sent.everyone,
              auth: sent.auth,
              tags: sent.tags,
              provider: null,
            }

            return yield* addApi(
              sent.signIn === "oauth"
                ? {
                    ...baseAdd,
                    signIn: {
                      issuer: undefined,
                      scopes: sent.scopes ?? "",
                      params: sent.authorizeParams,
                    },
                  }
                : baseAdd,
            )
          }

          const catalogApi = "provider" in sent ? apiFromCatalog(sent) : undefined

          if (catalogApi !== undefined) return yield* addApi(catalogApi)

          const asked =
            "provider" in sent
              ? yield* fromCatalog(sent)
              : { ...sent, provider: providerAt({ url: sent.url }), readOnlyTools: NO_TOOLS }

          const problem =
            connectionNameProblem(asked.name) ?? urlProblem(asked.url, reach, "connection")

          if (problem !== undefined) return yield* new Refused({ message: problem })

          yield* resolvesPrivate(asked.url)

          const [existing] = yield* rows<ConnectionRow>(
            "SELECT * FROM connections WHERE name = ?",
            asked.name,
          )

          yield* sql.exec(
            `INSERT INTO connections (name, url, credential, everyone, created, created_by, provider, sign_in)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (name) DO UPDATE SET url = excluded.url, credential = excluded.credential,
               everyone = COALESCE(?, everyone), provider = excluded.provider, sign_in = excluded.sign_in`,
            asked.name,
            asked.url,
            asked.credential,
            asked.everyone ?? "read",
            new Date().toISOString(),
            caller.email,
            asked.provider ?? null,
            asked.signIn ?? null,
            asked.everyone ?? null,
          )

          for (const tool of asked.readOnlyTools) {
            yield* sql.exec(
              "INSERT OR IGNORE INTO connection_tool_marks (connection, tool, mark) VALUES (?, ?, 'read')",
              asked.name,
              tool,
            )
          }

          const moved = existing !== undefined && serverOf(existing.url) !== serverOf(asked.url)

          if (moved) {
            yield* signins.moved(asked.name)
            yield* sql.exec("DELETE FROM app_consents WHERE connection = ?", asked.name)
          }

          if (existing !== undefined) upstream.forget((k) => k.startsWith(keyOf(asked.name, "")))

          const row = yield* connectionRow(asked.name, "admin")

          const signIn = yield* signins.discover(
            row.name,
            row.url,
            row.credential === "none",
            asked.signIn,
            origin,
            asked.scopes,
            asked.authorizeParams,
          )

          const lister = yield* listerOf(row, caller.id)

          const listed =
            signIn !== undefined && lister === undefined
              ? {
                  refreshed: false as const,
                  waiting: `${asked.name} signs in with OAuth (${signIn.server.issuer}), so its tools are listed once someone connects: ${takesWorkspace(asked.credential) ? `connect it for the workspace with ${connectUrl(origin, asked.name, "workspace")}` : `connect yours with ${connectUrl(origin, asked.name, "mine")}`}`,
                }
              : yield* refresh(row, lister, origin)

          const [hasIcon] = yield* rows<{ n: number }>(
            "SELECT COUNT(*) AS n FROM connection_icons WHERE connection = ?",
            asked.name,
          )

          const label =
            (asked.provider === undefined || asked.provider === null
              ? undefined
              : providerById(asked.provider)?.name) ?? asked.name

          // After the rest, one request at a time: a wait outside the object gives its turn up only from the event's own fiber, and
          // sign-in discovery forked beside the lookup failed to reach its server (oauth-connections).
          const icon =
            hasIcon?.n === 0 &&
            !hasMark(
              asked.provider === undefined || asked.provider === null
                ? { connection: asked.name }
                : { connection: asked.name, provider: asked.provider },
              label,
            )
              ? yield* findIcon(row.url, reach)
              : undefined

          if (icon !== undefined) {
            const hash = yield* storeIcon(
              asked.name,
              icon.type,
              icon.bytes,
              `openbelt:${icon.from}`,
            )

            yield* log(
              `found ${asked.name}'s icon at ${icon.from} (${icon.type}, ${icon.bytes.length} bytes, ${hash})`,
            )
          }

          yield* log(
            `${existing === undefined ? "added" : "changed"} the connection ${asked.name} (${asked.url}, credential ${asked.credential}${signIn === undefined ? "" : `, signs in with OAuth at ${signIn.server.issuer}`})${moved ? "; it moved to a new host, so its tokens and apps' consents were cleared" : ""}`,
          )

          return done({
            connection: yield* describe(
              yield* connectionRow(asked.name, "admin"),
              directory,
              origin,
            ),
            added: existing === undefined,
            tokensCleared: moved,
            listed,
            icon: icon === undefined ? null : { from: icon.from, type: icon.type },
          })
        }

        if (method === "POST" && name === "remove") {
          const asked = yield* body(Named, '{"name": "deepwiki"}')

          yield* connectionRow(asked.name, "admin")
          yield* commit(
            Effect.gen(function* () {
              for (const table of [
                "connection_tools",
                "connection_skills",
                "connection_skill_files",
                "connection_levels",
                "connection_tool_marks",
                "app_consents",
                "app_asks",
                "connection_own",
                "level_asks",
                "connection_icons",
              ]) {
                yield* sql.exec(`DELETE FROM ${table} WHERE connection = ?`, asked.name)
              }

              yield* sql.exec("DELETE FROM connections WHERE name = ?", asked.name)
              yield* signins.removed(asked.name)
            }),
          )
          upstream.forget((k) => k.startsWith(keyOf(asked.name, "")))
          yield* log(`removed the connection ${asked.name}, its tokens and settings`)

          return done({ removed: asked.name })
        }

        if (method === "POST" && name === "refresh") {
          const asked = yield* body(Named, '{"name": "deepwiki"}')
          const row = yield* connectionRow(asked.name, "admin")
          const listed = yield* refresh(row, yield* listerOf(row, caller.id), origin)

          return done({
            connection: yield* describe(
              yield* connectionRow(asked.name, "admin"),
              directory,
              origin,
            ),
            listed,
          })
        }

        if (method === "POST" && what === "connect" && clear === undefined) {
          const asked = yield* body(ConnectBody, '{"scope": "a scope a tool needed"}')

          return done(
            yield* startSignIn(
              yield* directory.find(caller.id),
              name,
              "workspace",
              origin,
              "",
              scopesOf(asked.scope ?? ""),
            ),
          )
        }

        if (method === "POST" && what === "signin" && clear === "refresh")
          return done(yield* signins.refreshNow(name, "workspace", origin))

        if (method === "POST" && what === "icon" && clear === "clear") {
          const row = yield* connectionRow(name, "admin")

          yield* sql.exec("DELETE FROM connection_icons WHERE connection = ?", row.name)
          yield* log(`removed ${row.name}'s icon`)

          return done({ connection: row.name, icon: null })
        }

        if (method === "POST" && what === "icon" && clear === undefined) {
          const row = yield* connectionRow(name, "admin")
          const asked = yield* body(IconBody, '{"type": "image/png", "base64": "iVBORw0..."}')
          const bytes = fromBase64(asked.base64)

          const problem =
            bytes === undefined ? "base64 isn't base64" : iconProblem(asked.type, bytes)

          if (problem !== undefined || bytes === undefined)
            return yield* new Refused({ message: `${problem ?? ""}: ${ICON_RULES}` })

          const hash = yield* storeIcon(row.name, asked.type, bytes, caller.email)

          yield* log(`set ${row.name}'s icon (${asked.type}, ${bytes.length} bytes, ${hash})`)

          return done({
            connection: row.name,
            icon: `${origin}/connections/${row.name}/icon?v=${hash}`,
            type: asked.type,
            bytes: bytes.length,
          })
        }

        if (method === "POST" && what === "client" && clear === undefined) {
          const row = yield* connectionRow(name, "admin")
          const asked = yield* body(ClientBody, '{"clientId": "...", "secret": "..."}')
          const clientId = asked.clientId.trim()
          const secret = asked.secret?.trim()
          const signIn = yield* signins.signInOf(name)

          if (signIn === undefined)
            return yield* new Refused({
              message: `${name} doesn't sign in with OAuth (its token is pasted), so there's no app to register for it`,
            })

          if (!TOKEN.test(clientId) || (secret !== undefined && !TOKEN.test(secret)))
            return yield* new Refused({
              message:
                "the client id and secret are each one line of printable characters without spaces, as the provider shows them",
            })

          const redirect = yield* signins.setClient(signIn, origin, clientId, secret)

          yield* log(
            `set OpenBelt's OAuth app for ${name} at ${signIn.server.issuer} (${clientId})`,
          )

          return done({
            connection: row.name,
            clientId,
            secret: secret === undefined ? "none" : "set",
            redirect,
            connect: `${origin}/connections/${name}`,
          })
        }

        if (method === "POST" && what === "token" && (clear === undefined || clear === "clear")) {
          const row = yield* connectionRow(name, "admin")

          if (!takesWorkspace(decodeCredential(row.credential))) {
            return yield* new Refused({
              message: `${name} ${row.credential === "none" ? "takes no token" : "takes each person's own token, not the workspace's: each sets theirs (bun run workspace connections token " + name + " --mine)"}`,
            })
          }

          const changed = yield* setToken(
            row,
            "workspace",
            clear === undefined ? text : undefined,
            caller.email,
            origin,
          )

          yield* log(`${clear === undefined ? "set" : "cleared"} the workspace's token for ${name}`)

          const listed = clear === undefined ? yield* refresh(row, "workspace", origin) : undefined

          const answer = {
            connection: name,
            workspaceToken: clear === undefined ? "set" : "cleared",
            ...changed,
          }

          return done(listed === undefined ? answer : { ...answer, listed })
        }

        if (method === "POST" && what === "limits" && clear === undefined) {
          const row = yield* connectionRow(name, "admin")

          const asked = yield* body(
            ConnectionLimitsBody,
            '{"person": {"max": 20, "windowSeconds": 86400} | null, "workspace": {"max": 100, "windowSeconds": 86400} | null, "includeReads": false}',
          )

          const empty =
            (asked.person === undefined || asked.person === null) &&
            (asked.workspace === undefined || asked.workspace === null)

          yield* sql.exec(
            "UPDATE connections SET limits = ? WHERE name = ?",
            empty ? null : JSON.stringify(asked),
            row.name,
          )
          yield* log(`updated call limits for ${row.name}`)

          return done({
            connection: row.name,
            limits: empty ? null : asked,
          })
        }
      }

      if (noun === "access" && method === "POST" && parts.length === 2) {
        const asked = yield* body(
          LevelChange,
          '{"connection": "deepwiki", "who": "everyone" | "group:<name>" | "person:<email>", "level": "none" | "read" | "all" | "unset"}',
        )

        const row = yield* connectionRow(asked.connection, "admin")

        if (asked.who === "everyone") {
          if (asked.level === "unset") {
            return yield* new Refused({
              message: "everyone always has a level: none, read or all",
            })
          }

          yield* sql.exec(
            "UPDATE connections SET everyone = ? WHERE name = ?",
            asked.level,
            row.name,
          )
        } else {
          const subject = asked.who.startsWith("group:")
            ? `group:${(yield* directory.group(asked.who.slice(6))).name}`
            : asked.who.startsWith("person:")
              ? `person:${(yield* member(asked.who.slice(7))).id}`
              : undefined

          if (subject === undefined) {
            return yield* new Refused({
              message: `who is "everyone", "group:<name>" or "person:<email>", not "${asked.who}"`,
            })
          }

          if (asked.level !== "unset") yield* checkAccessControls()

          yield* asked.level === "unset"
            ? sql.exec(
                "DELETE FROM connection_levels WHERE connection = ? AND subject = ?",
                row.name,
                subject,
              )
            : sql.exec(
                `INSERT INTO connection_levels (connection, subject, level) VALUES (?, ?, ?)
                 ON CONFLICT (connection, subject) DO UPDATE SET level = excluded.level`,
                row.name,
                subject,
                asked.level,
              )
        }

        yield* log(`set ${asked.who}'s level on ${row.name} to ${asked.level}`)

        return done({
          connection: yield* describe(yield* connectionRow(row.name, "admin"), directory, origin),
        })
      }

      if (noun === "access" && method === "POST" && parts[2] === "tool") {
        const asked = yield* body(
          ToolChange,
          '{"connection": "deepwiki", "tool": "ask_wiki_question", "change": "disable" | "enable" | "read" | "unread"}',
        )

        const row = yield* connectionRow(asked.connection, "admin")
        const tool = bare(row.name, asked.tool)
        const known = (yield* toolsOf(row.name)).some((t) => t.name === tool)

        if (!known && (asked.change === "disable" || asked.change === "read")) {
          return yield* new Refused({
            message: `${row.name} has no tool "${tool}" in its list (bun run workspace access ${row.name} shows them; refresh it if the server added one)`,
            said: `${row.name} has no tool "${tool}". Refresh its tools, then try again.`,
          })
        }

        const mark = asked.change === "disable" || asked.change === "enable" ? "disabled" : "read"

        yield* asked.change === "disable" || asked.change === "read"
          ? sql.exec(
              "INSERT OR IGNORE INTO connection_tool_marks (connection, tool, mark) VALUES (?, ?, ?)",
              row.name,
              tool,
              mark,
            )
          : sql.exec(
              "DELETE FROM connection_tool_marks WHERE connection = ? AND tool = ? AND mark = ?",
              row.name,
              tool,
              mark,
            )
        yield* log(`${asked.change} ${row.name}.${tool}`)

        return done({ connection: yield* describe(row, directory, origin) })
      }

      if (noun === "access" && parts[2] === "asks") {
        const everyone = yield* directory.everyone()

        if (method === "GET" && parts.length === 3)
          return done({ asks: yield* askGroups(everyone) })

        if (method === "POST" && (parts[3] === "close" || parts[3] === "grant")) {
          const asked = yield* body(
            AsksOf,
            '{"connection": "linear", "want": "all", "person": "bob@acme.com"}',
          )

          yield* connectionRow(asked.connection, "admin")

          const named = [
            ...(asked.person === undefined ? [] : [asked.person]),
            ...(asked.people ?? "").split(","),
          ].flatMap((e) => (e.trim() === "" ? [] : [e.trim().toLowerCase()]))

          const theirs = (yield* openAsks(everyone)).filter(
            (a) =>
              a.connection === asked.connection &&
              a.want === asked.want &&
              (named.length === 0 || named.includes(a.person.email) || named.includes(a.person.id)),
          )

          if (theirs.length === 0)
            return yield* new Refused({
              message: `there's no open ask for ${asked.want} on ${asked.connection}${named.length === 0 ? "" : ` from ${named.join(", ")}`}: GET /_workspace/asks lists the open ones`,
              said: "That request is already closed. Reload the page.",
            })

          if (parts[3] === "grant") yield* checkAccessControls()

          for (const a of theirs) {
            if (parts[3] === "grant")
              yield* sql.exec(
                `INSERT INTO connection_levels (connection, subject, level) VALUES (?, ?, ?)
                 ON CONFLICT (connection, subject) DO UPDATE SET level = excluded.level`,
                a.connection,
                `person:${a.person.id}`,
                a.want,
              )

            yield* sql.exec(
              "DELETE FROM level_asks WHERE person = ? AND connection = ?",
              a.person.id,
              a.connection,
            )
          }

          yield* log(
            `${parts[3] === "grant" ? "gave" : "closed the asks of"} ${theirs.map((a) => a.person.email).join(", ")} ${parts[3] === "grant" ? `${asked.want} on ${asked.connection} (exceptions, as they asked)` : `for ${asked.want} on ${asked.connection}`}`,
          )

          return done({
            connection: asked.connection,
            want: asked.want,
            people: theirs.map((a) => a.person.email),
          })
        }
      }

      if (noun === "explain" && method === "POST") {
        const asked = yield* body(
          ExplainRequest,
          '{"person": "bob@acme.com", "tool": "deepwiki.ask_wiki_question", "as": "workspace" | "me"}',
        )

        const person = yield* directory.find(asked.person)

        if (asked.app !== undefined) {
          if (asked.as !== undefined) {
            return yield* new Refused({
              message: `as goes with an agent's call; a page's call runs as its app's openbelt.json binds the tool, so leave as out with app`,
            })
          }

          const app = yield* directory.app(asked.app)

          const { decision } = yield* judgeApp(
            asked.tool,
            { kind: "person", person },
            app,
            directory,
            origin,
          )

          return done({
            person: person.email,
            tool: asked.tool,
            app: app.name,
            binding: app.tools[asked.tool] ?? null,
            ...shownDecision(decision),
          })
        }

        const judged = yield* judge(asked.tool, person, asked.as, directory, origin)

        return done({
          person: person.email,
          tool: asked.tool,
          as: asked.as ?? null,
          ...judged.shown,
        })
      }

      if (noun === "activity" && method === "POST") {
        const asked = yield* body(
          ActivityRequest,
          '{"connection": "deepwiki", "tool": "deploy_app", "person": "bob@acme.com", "outcome": "refused", "limit": 50}',
        )

        const person =
          asked.person === undefined ? undefined : (yield* directory.find(asked.person)).email

        const limit = asked.limit ?? 50

        const callsList =
          asked.tool === undefined
            ? yield* activity(asked.connection, person, asked.app, Math.min(limit, KEEP_CALLS))
            : []

        return done({
          calls: callsList.filter(
            (c) => asked.outcome === undefined || c.outcome === asked.outcome,
          ),
          tools:
            asked.connection === undefined
              ? yield* toolCalls.list({
                  person,
                  credential: undefined,
                  app: asked.app,
                  tool: asked.tool,
                  outcome: asked.outcome,
                  limit,
                })
              : [],
        })
      }

      return fail(
        404,
        "missing",
        `there's no ${method} /_${route}. Connections take GET /_workspace/connections and /_workspace/connections/<name>; POST /_workspace/connections/add, /remove, /refresh, /_workspace/connections/<name>/token (and /token/clear), /_workspace/connections/<name>/icon {"type", "base64"} (and /icon/clear), /_workspace/access, /_workspace/access/tool, /_workspace/explain, /_workspace/activity; GET /_workspace/access/asks (people's asks for more, grouped), POST /_workspace/access/asks/grant and /close. bun run workspace connections, access, explain and activity do each.`,
      )
    })

    return yield* run.pipe(
      Effect.catchTag("Refused", (e) => Effect.succeed(fail(400, "invalid", e.message, e.said))),
    )
  })
}
