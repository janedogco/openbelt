import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { type ErrorCode, type Json, Refused, type WorkspaceName } from "@openbelt/model"
import type * as Runtime from "@openbelt/runtime"
import { askAdmins, hashToken, hex, sentence } from "../../../../people/types.ts"
import type {
  ScimHttpAnswer,
  ScimStatus,
  WorkspaceManagementHandler,
  WorkspaceObjectModule,
  WorkspacePeoplePort,
  WorkspacePorts,
} from "../../../contracts/index.ts"
import { ensureScimTables, openScim, readScimStatus, type ScimPeopleDeps } from "./scim.ts"

export type ScimWorkspaceMembers = {
  readonly scim: (
    workspace: WorkspaceName,
    token: string,
    method: string,
    path: string,
    search: string,
    text: string,
    trace: string,
    origin: string,
  ) => Effect.Effect<ScimHttpAnswer, never, Runtime.HoldingTurn>
  readonly scimStatus: (recent: number) => Effect.Effect<ScimStatus, never, Runtime.HoldingTurn>
}

const SCIM_WORKSPACE_MEMBER_NAMES = ["scim", "scimStatus"] as const

type ResolvedScimPeople = ScimPeopleDeps & {
  readonly admins: () => Effect.Effect<ReadonlyArray<string>, never, Runtime.HoldingTurn>
}

const resolvePeople = (people: WorkspacePeoplePort): ResolvedScimPeople => {
  if (
    people.byEmail === undefined ||
    people.byId === undefined ||
    people.add === undefined ||
    people.activeCount === undefined ||
    people.regrouped === undefined ||
    people.remove === undefined ||
    people.admins === undefined ||
    people.forgetGroup === undefined ||
    people.checkAddPerson === undefined ||
    people.groupMembers === undefined ||
    people.groupOf === undefined
  ) {
    throw new Error("scim WorkspaceObjectModule requires SCIM methods on WorkspacePorts.people")
  }

  return {
    byEmail: people.byEmail,
    byId: people.byId,
    add: people.add,
    activeCount: people.activeCount,
    find: people.find,
    regrouped: people.regrouped,
    remove: people.remove,
    admins: people.admins,
    forgetGroup: people.forgetGroup,
    checkAddPerson: people.checkAddPerson,
    groupMembers: people.groupMembers,
    groupOf: people.groupOf,
  }
}

export const scimWorkspaceModule: WorkspaceObjectModule = {
  id: "scim",
  memberNames: SCIM_WORKSPACE_MEMBER_NAMES,
  open: () =>
    Effect.succeed(
      Effect.fn("scim.initWorkspaceModule")(function* (storage: Runtime.DurableObjectStorage) {
        yield* ensureScimTables(storage)

        const initMembers = (ports: WorkspacePorts) => {
          const checkScim = ports.checkScim ?? (() => Effect.void)

          let cachedRuntime: ReturnType<typeof openScim> | undefined

          const runtime = () => {
            cachedRuntime ??= openScim(storage, resolvePeople(ports.people), checkScim)

            return cachedRuntime
          }

          const scim = Effect.fn("WorkspaceDO.scim")(function* (
            workspace: WorkspaceName,
            token: string,
            method: string,
            path: string,
            search: string,
            text: string,
            trace: string,
            origin: string,
          ) {
            return yield* runtime().scim(
              workspace,
              token,
              method,
              path,
              new URLSearchParams(search),
              text,
              trace,
              origin,
            )
          })

          const scimStatus = Effect.fn("WorkspaceDO.scimStatus")(function* (recent: number) {
            return yield* readScimStatus(storage, recent)
          })

          const management: WorkspaceManagementHandler = Effect.fnUntraced(function* ({
            workspace,
            caller,
            route,
            method,
            text,
            trace,
            within,
          }) {
            const isStatus = route === "workspace/scim" && method === "GET"
            const isToken = route === "workspace/scim/token" && method === "POST"
            const isRevoke = route === "workspace/scim/revoke" && method === "POST"

            if (!isStatus && !isToken && !isRevoke) return undefined

            const people = resolvePeople(ports.people)

            const fail = (status: number, code: ErrorCode, error: string, said?: string) => ({
              status,
              body: said === undefined ? { error, code, trace } : { error, code, trace, said },
            })

            // Fable R4-F1: explicitly enforce workspace admin + full app scope before handling any workspace/scim* route.
            if (caller.role !== "admin" || within !== "every") {
              return fail(
                403,
                "not_admin",
                `/_workspace is for ${workspace}'s admins, and ${caller.email} is a member. ${askAdmins(yield* people.admins(), "do it, or make you an admin")}`,
              )
            }

            const body = <S extends Schema.Top & { readonly DecodingServices: never }>(
              schema: S,
              usage: string,
            ) =>
              Result.match(
                Schema.decodeUnknownResult(Schema.fromJsonString(schema))(
                  text === "" ? "{}" : text,
                ),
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

            const done = (answer: Readonly<Record<string, Json>>) => ({
              status: 200,
              body: { ...answer, trace },
            })

            const run = Effect.gen(function* () {
              if (route === "workspace/scim" && method === "GET") {
                return done(yield* readScimStatus(storage, 30))
              }

              if (route === "workspace/scim/token" && method === "POST") {
                yield* checkScim()

                const { label } = yield* body(
                  Schema.Struct({
                    label: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(60))),
                  }),
                  '{"label": "okta"}',
                )

                const token = `prs_${hex(24)}`
                const id = `s_${hex(6)}`

                yield* storage.sql.exec(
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

              if (route === "workspace/scim/revoke" && method === "POST") {
                const { id } = yield* body(Schema.Struct({ id: Schema.String }), '{"id": "s_..."}')

                const revoked = yield* storage.sql.exec(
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

              return undefined
            })

            return yield* run.pipe(
              Effect.catchTag("Refused", (e) =>
                Effect.succeed(fail(400, "invalid", e.message, e.said)),
              ),
            )
          })

          const members: ScimWorkspaceMembers = {
            scim,
            scimStatus,
          }

          return { members, management }
        }

        return { initMembers }
      }),
    ),
}
