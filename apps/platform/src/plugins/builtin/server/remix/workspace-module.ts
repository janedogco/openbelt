import { inlineChunks, reserve, take } from "./preparation.ts"
import * as Runtime from "@openbelt/runtime"
import { objectFileId } from "@openbelt/runtime/object-id"
import * as Effect from "effect/Effect"
import { standingOf } from "../../../../auth/door.ts"
import { appNameRoom, appUrl } from "@openbelt/model/hosts"
import { type AgentApps, type AppRecord, Refused, type WorkspaceId } from "@openbelt/model"
import {
  fitted,
  REMIX_CALLS,
  type RemixDocs,
  type RemixRecord,
  type RemixSource,
  remixNameOf,
} from "../../../../objects/app/remix.ts"
import type { Reader } from "../../../../objects/app/shared-http.ts"
import type { DeployRequest } from "../../../../objects/app/versions.ts"
import { shutUntilClaimed } from "../../../../objects/workspace/trials.ts"
import type { WorkspaceObjectModule, WorkspacePorts } from "../../../contracts/quota.ts"
import type { RemixedFromRecord } from "../../../contracts/remix.ts"
import { AssetDO } from "../../../../lib/asset-owners.ts"
import { externalBlobKey } from "../../../../lib/files.ts"
import { platformPlugins } from "../../../kernel/index.ts"

export type RemixOfferResult = {
  readonly id: string
  readonly member: boolean
  readonly publicAllowed: boolean
  readonly by: string | null
  readonly color: string | null
}

export type RemixLookResult = {
  readonly by: string | null
  readonly color: string | null
  readonly free: string
  readonly files: number
  readonly collections: ReadonlyArray<{ readonly name: string; readonly docs: number }>
  readonly functions: ReadonlyArray<string>
  readonly secrets: ReadonlyArray<string>
}

export type RemixResult = {
  readonly version: string
  readonly files: number
  readonly docs: number
  readonly needs: ReadonlyArray<string>
}

export type RemixWorkspaceMembers = {
  readonly remixOffer: (
    name: string,
    remixer: string | null,
  ) => Effect.Effect<RemixOfferResult | null, never, Runtime.HoldingTurn>
  readonly remixLook: (
    source: { readonly workspace: WorkspaceId; readonly app: string },
    remixer: string,
    workspaceName: string,
  ) => Effect.Effect<RemixLookResult, Refused, Runtime.HoldingTurn>
  readonly remixName: (
    source: string,
    workspaceName: string,
  ) => Effect.Effect<string, never, Runtime.HoldingTurn>
  readonly prepareRemix: (
    source: { readonly workspace: WorkspaceId; readonly app: string },
    email: string,
    ticket: string,
    cancel: boolean,
  ) => Effect.Effect<boolean, Refused, Runtime.HoldingTurn>
  readonly remix: (
    source: {
      readonly workspace: WorkspaceId
      readonly app: string
      readonly url: string
    },
    name: string,
    owner: { readonly email: string; readonly person: string },
    at: {
      readonly origin: string
      readonly workspaceName: string
      readonly ticket?: string | undefined
      readonly reach: boolean
      readonly apps: AgentApps
    },
    trace: string,
  ) => Effect.Effect<RemixResult, Refused, Runtime.HoldingTurn>
  readonly remixedFrom: (id: string) => Effect.Effect<RemixedFromRecord | null>
}

const REMIX_WORKSPACE_MEMBER_NAMES = [
  "remixOffer",
  "remixLook",
  "prepareRemix",
  "remixName",
  "remix",
  "remixedFrom",
] as const

export const remixWorkspaces = Runtime.namespaceOf<RemixWorkspaceMembers, WorkspaceId>(
  "WorkspaceDO",
)

type AppRemixMethods = {
  readonly destroy: (trace: string) => Effect.Effect<void, never, Runtime.HoldingTurn>
  readonly remixSource: (
    reader: Reader,
  ) => Effect.Effect<RemixSource | null, Refused, Runtime.HoldingTurn>
  readonly remixBlobs: (
    hashes: ReadonlyArray<string>,
  ) => Effect.Effect<
    ReadonlyArray<{ readonly hash: string; readonly base64: string }>,
    Refused,
    Runtime.HoldingTurn
  >
  readonly blobsIn: (
    chunk: ReadonlyArray<{ readonly hash: string; readonly base64: string }>,
  ) => Effect.Effect<void, Refused, Runtime.HoldingTurn>
  readonly externalBlobsIn: (
    refs: ReadonlyArray<{ readonly hash: string; readonly size: number }>,
  ) => Effect.Effect<number, Refused, Runtime.HoldingTurn>
  readonly deploy: (
    app: string,
    request: DeployRequest,
    seed: boolean,
    where?: { readonly workspace: WorkspaceId; readonly origin: string },
  ) => Effect.Effect<{ readonly version: string }, Refused, Runtime.HoldingTurn>
  readonly remixDocs: (
    reader: Reader,
    after: number,
  ) => Effect.Effect<RemixDocs, never, Runtime.HoldingTurn>
  readonly remixDocsIn: (
    chunk: RemixDocs,
    trace: string,
  ) => Effect.Effect<number, Refused, Runtime.HoldingTurn>
  readonly shootSoon: (url: string) => Effect.Effect<void, never, Runtime.HoldingTurn>
  readonly remixed: (remix: RemixRecord) => Effect.Effect<void>
  readonly unsetSecrets: (
    version: string,
  ) => Effect.Effect<ReadonlyArray<string>, never, Runtime.HoldingTurn>
}

const remixApps = Runtime.namespaceOf<AppRemixMethods>("AppDO")

type RemixWorkspacePorts = WorkspacePorts & {
  readonly claimApp?:
    | ((
        name: string,
        user: string,
        person: string,
        description: string | undefined,
        by: AgentApps,
        deploying?: boolean,
        id?: string,
      ) => Effect.Effect<AppRecord & { readonly first: boolean }, Refused, Runtime.HoldingTurn>)
    | undefined
  readonly settleApp?:
    | ((
        name: string,
        id: string,
        landed: boolean,
      ) => Effect.Effect<void, never, Runtime.HoldingTurn>)
    | undefined
  readonly checkAppLimit?:
    | ((appCount: number) => Effect.Effect<void, Refused, Runtime.HoldingTurn>)
    | undefined
  readonly publicApps?: (() => Effect.Effect<boolean, never, Runtime.HoldingTurn>) | undefined
  readonly refreshDirectoryEntry?:
    | ((appId: string) => Effect.Effect<void, never, Runtime.HoldingTurn>)
    | undefined
}

/** Where each remix here came from, by the remix's id. */
export const readRemixedOf = (
  storage: Runtime.DurableObjectStorage,
): Readonly<Record<string, RemixedFromRecord>> =>
  storage.kv.get<Readonly<Record<string, RemixedFromRecord>>>("remixed") ?? {}

export const remixWorkspaceModule: WorkspaceObjectModule = {
  id: "remix",
  memberNames: REMIX_WORKSPACE_MEMBER_NAMES,
  open: () =>
    Effect.succeed((storage: Runtime.DurableObjectStorage) => {
      const { sql, kv } = storage

      const buildsBegun = () => kv.get<ReadonlyArray<string>>("remixBuilds") ?? []
      const remixedOf = () => readRemixedOf(storage)
      /** Where the app with this id was remixed from, or null for one that wasn't. */
      const remixedFrom = (id: string) => Effect.sync(() => remixedOf()[id] ?? null)

      const initMembers = (rawPorts: WorkspacePorts) => {
        const ports: RemixWorkspacePorts = rawPorts
        const here = ports.workspaceId
        const standable = ports.standable ?? (() => Effect.succeed(null))
        const people = ports.people
        const publicApps = ports.publicApps ?? (() => Effect.succeed(true))
        const checkQuotaAppLimit = ports.checkAppLimit ?? (() => Effect.void)
        const refreshDirectoryEntry = ports.refreshDirectoryEntry ?? (() => Effect.void)

        const app = Effect.fnUntraced(function* (name: string) {
          const [row] = yield* (yield* sql.exec<AppRecord>(
            "SELECT name, id, owner, created, description FROM apps WHERE name = ?",
            name,
          )).toArray()

          return row ?? null
        })

        const checkAppLimit = Effect.fnUntraced(function* () {
          const [counted] = yield* (yield* sql.exec<{ n: number }>(
            "SELECT COUNT(*) AS n FROM apps",
          )).toArray()

          yield* checkQuotaAppLimit(counted?.n ?? 0)
        })

        /**
         * An app a remix built and never put in the workspace (its documents didn't fit, or its name was taken meanwhile), taken
         * out by its id: what the workspace counted for it, then the app's own storage. It had no record, so nothing names it.
         */
        const scrapApp = Effect.fn("WorkspaceDO.scrapApp")(function* (id: string, trace: string) {
          yield* sql.exec("DELETE FROM data_usage WHERE app_id = ?", id)
          yield* remixApps.getByName(id).destroy(trace)

          if (Runtime.fileStore.kind === "s3")
            yield* (yield* AssetDO).getByName(here).release(id, [], true)
          yield* Runtime.away(Effect.promise(() => Runtime.sleepActor(objectFileId("AppDO", id))))
        })

        /**
         * The ids of remixes being built, kept so one a restart cut short isn't counted against the workspace's storage for
         * good: an id kept here that this process isn't building is such a one, and is taken out the next time a remix is asked
         * for or looked at.
         */
        const building = new Set<string>()

        const sweepBuilds = Effect.fnUntraced(function* (trace: string) {
          for (const id of buildsBegun()) {
            if (building.has(id)) continue

            yield* Effect.ignore(scrapApp(id, trace))
            kv.put(
              "remixBuilds",
              buildsBegun().filter((begun) => begun !== id),
            )
            yield* Effect.logWarning(
              `a remix's build (${id}) was cut short by a restart: taken out`,
            )
          }
        })

        /**
         * App `name` here as a remix's source for `remixer` (null: someone of another workspace, who gets only a public app): its id,
         * its owner's name, and whether `remixer` opens it as a member. Null when there's no such app; whether it is public is the
         * app's to say (AppDO.remixSource), so a private app and a missing one read the same to whoever it is private from.
         */
        const remixOffer = Effect.fn("WorkspaceDO.remixOffer")(function* (
          name: string,
          remixer: string | null,
        ) {
          if (shutUntilClaimed(storage) !== undefined) return null

          const publicAllowed = yield* publicApps()

          if (remixer === null && !publicAllowed) return null

          const found = yield* standable(name)

          if (found === null) return null

          const person =
            remixer === null
              ? null
              : yield* people.find(remixer).pipe(Effect.orElseSucceed(() => null))

          const owner = yield* people
            .find(found.record.owner)
            .pipe(Effect.orElseSucceed(() => null))

          const [dirRow] = yield* (yield* sql.exec<{ color: string | null }>(
            "SELECT color FROM directory WHERE app_id = ?",
            found.record.id,
          )).toArray()

          return {
            id: found.record.id,
            member: standingOf(person, found.owned) !== "none",
            publicAllowed: publicAllowed && found.view !== "private",
            // A name only: an owner with none set is nobody to another workspace, never their email.
            by:
              owner !== null && owner.name !== "" && owner.name !== owner.email ? owner.name : null,
            color: dirRow?.color ?? null,
          }
        })

        /** A remix's source, found: the app's object and who made it, or a refusal that names no private app. */
        const remixFound = Effect.fn("WorkspaceDO.remixFound")(function* (
          source: { readonly workspace: WorkspaceId; readonly app: string },
          remixer: string,
        ) {
          const same = source.workspace === here

          // A name nobody has made a workspace under is asked nothing: asking would make that workspace's file.
          const offer = same
            ? yield* remixOffer(source.app, remixer)
            : Runtime.hasFile("WorkspaceDO", source.workspace)
              ? yield* remixWorkspaces.getByName(source.workspace).remixOffer(source.app, null)
              : null

          const none = new Refused({
            message: `there's no app "${source.app}" you can see there, so nothing was remixed`,
            said: `There's no app called "${source.app}" that you can see.`,
          })

          if (offer === null) return yield* none

          if (!(same && offer.member) && !offer.publicAllowed) return yield* none

          const member =
            same && offer.member
              ? yield* people.find(remixer).pipe(Effect.orElseSucceed(() => null))
              : null

          const reader =
            same && offer.member
              ? ({ audience: "workspace", me: remixer, groups: member?.groups ?? [] } as const)
              : ({ audience: "public" } as const)

          const copy = yield* remixApps.getByName(offer.id).remixSource(reader)

          // To another workspace an app that isn't public reads as one that isn't there: the same refusal, so no private app's
          // name is confirmed. Any other refusal (it has no live version) is about an app they can see.
          if (copy === null) return yield* none

          return { here, offer, copy, reader }
        })

        /**
         * The first name free here for a remix of `name`: the name itself, else name-2, name-3…, each cut to the `room` an app's
         * name has here, so a name offered is one that can be taken.
         */
        const freeName = Effect.fnUntraced(function* (name: string, room: number) {
          if ((yield* app(name)) === null) return name

          let n = 2

          while ((yield* app(fitted(name, `-${n}`, room))) !== null) n++

          return fitted(name, `-${n}`, room)
        })

        /** What a remix under a name this workspace already has is told: the name is taken, and one that is free. */
        const taken = Effect.fnUntraced(function* (name: string, room: number) {
          const free = yield* freeName(name, room)

          return new Refused({
            message: `there's already an app "${name}" here, so nothing was remixed: remix it under another name, like "${free}"`,
            said: `There's already an app called "${name}". Try "${free}".`,
          })
        })

        /** What a remix of `source` would copy, for the page that asks before it does: counts and names, no contents. */
        const remixLook = Effect.fn("WorkspaceDO.remixLook")(function* (
          source: { readonly workspace: WorkspaceId; readonly app: string },
          remixer: string,
          workspaceName: string,
        ) {
          yield* sweepBuilds("-")

          const { offer, copy } = yield* remixFound(source, remixer)
          const room = appNameRoom(workspaceName)

          return {
            by: offer.by,
            color: offer.color,
            free: yield* freeName(remixNameOf(source.app, room), room),
            // Its functions are listed by name, so they aren't counted with its pages and files.
            files: [...copy.files, ...copy.refs].filter(
              (f) => f.path !== "openbelt.json" && !f.path.startsWith("functions/"),
            ).length,
            collections: copy.collections.map((c) => ({ name: c.collection, docs: c.docs })),
            functions: copy.functions,
            secrets: copy.secrets,
          }
        })

        const preparationKey = (email: string) => JSON.stringify([here, email])

        const prepareRemix = Effect.fn("WorkspaceDO.prepareRemix")(function* (
          source: { readonly workspace: WorkspaceId; readonly app: string },
          email: string,
          ticket: string,
          cancel: boolean,
        ) {
          const key = preparationKey(email)

          if (cancel)
            return (yield* Runtime.away(Effect.promise(() => take(key, ticket)))) !== undefined
          const finish = reserve(key, ticket)

          if (!finish) return false
          let ready = false

          return yield* Effect.gen(function* () {
            yield* checkAppLimit()
            const { offer, copy } = yield* remixFound(source, email)
            const size = copy.refs.reduce((n, r) => (r.store === "external" ? n : n + r.size), 0)

            if (size === 0 || size > 16 * 1024 * 1024) return false
            const hashes = inlineChunks(copy)
            const from = remixApps.getByName(offer.id)

            const chunks = yield* Runtime.away(
              Effect.forEach(hashes, (group) => from.remixBlobs(group), {
                concurrency: REMIX_CALLS,
              }),
            )

            if (chunks.some((chunk, i) => chunk.length !== new Set(hashes[i]).size)) return false
            finish({ source: offer.id, hashes: JSON.stringify(hashes), chunks })
            ready = true

            return true
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                if (!ready) finish(undefined)
              }),
            ),
          )
        })

        /**
         * A remix: `source` copied as the app `name` here, owned by `owner` (remix.ts). Its files go live as a first deploy, then
         * its documents are written as they were; this workspace keeps where it came from and the source keeps the remix. A name
         * already taken refuses it and offers a free one.
         */
        const remix = Effect.fn("WorkspaceDO.remix")(function* (
          source: {
            readonly workspace: WorkspaceId
            readonly app: string
            /** Its page, for the remix's "Remixed from". */
            readonly url: string
          },
          name: string,
          owner: { readonly email: string; readonly person: string },
          at: {
            readonly origin: string
            readonly workspaceName: string
            /**
             * Whether whoever asks may make live a version that reaches outside (its network, secrets and connections), as
             * deploy_app asks: a person on the page, an agent at level "all".
             */
            readonly reach: boolean
            readonly ticket?: string | undefined
            /**
             * The apps whoever asks may use, kept with the remix as a deploy keeps them: its pages read no app its maker
             * couldn't. A person on the page may use every app; an agent, the ones its sign-in or token holds.
             */
            readonly apps: AgentApps
          },
          trace: string,
        ) {
          const claimApp = ports.claimApp

          if (claimApp === undefined)
            throw new Error("remix WorkspaceObjectModule requires claimApp on WorkspacePorts")

          const room = appNameRoom(at.workspaceName)

          if ((yield* app(name)) !== null) return yield* yield* taken(name, room)

          const ticket = at.ticket

          const prepared =
            ticket === undefined
              ? undefined
              : yield* Runtime.away(Effect.promise(() => take(preparationKey(owner.email), ticket)))

          const { offer, copy, reader } = yield* remixFound(source, owner.email)

          yield* checkAppLimit()

          const beforeRemix = yield* platformPlugins.hooks.triggerAway("deploy.before", {
            workspace: at.workspaceName,
            workspaceId: here,
            app: name,
            env: "live",
            by: owner.email,
          })

          if (beforeRemix.denyReason !== undefined)
            return yield* new Refused({ message: beforeRemix.denyReason })

          const from = remixApps.getByName(offer.id)

          // The app is built whole before the workspace has it: its files go live and its documents are written under an id no
          // name leads to yet, so nobody opens, writes to or deploys over a half-made remix, and one that can't be finished (its
          // documents don't fit the workspace's storage) is taken out with nothing else touched.
          yield* sweepBuilds(trace)

          const id = crypto.randomUUID()
          const target = remixApps.getByName(id)

          building.add(id)
          kv.put("remixBuilds", [...buildsBegun(), id])

          // Built or taken out, it is no longer a build under way.
          const settled = Effect.sync(() => {
            building.delete(id)
            kv.put(
              "remixBuilds",
              buildsBegun().filter((begun) => begun !== id),
            )
          })

          const built = yield* Effect.gen(function* () {
            // Inline files cross in chunks. S3 assets stay in place inside one workspace.
            const externalRefs = copy.refs.filter((ref) => ref.store === "external")
            const chunks = inlineChunks(copy)

            const cached =
              prepared?.source === offer.id && prepared.hashes === JSON.stringify(chunks)
                ? prepared.chunks
                : undefined

            if (chunks.length > 0) {
              yield* Runtime.away(
                Effect.forEach(
                  chunks,
                  (hashes, i) => {
                    const chunk = cached?.[i]

                    return chunk === undefined
                      ? Effect.flatMap(from.remixBlobs(hashes), (bytes) => target.blobsIn(bytes))
                      : target.blobsIn(chunk)
                  },
                  { concurrency: REMIX_CALLS, discard: true },
                ),
              )
            }

            if (externalRefs.length > 0) {
              const srcWs = copy.sourceWorkspace ?? source.workspace
              const srcAppId = copy.sourceAppId ?? offer.id
              const uniqueExternal = new Map<string, number>()

              for (const ref of externalRefs) uniqueExternal.set(ref.hash, ref.size)

              if (srcWs === here && Runtime.fileStore.kind === "s3") {
                const shared = yield* (yield* AssetDO)
                  .getByName(here)
                  .share(srcAppId, id, [...uniqueExternal.keys()])

                if (!shared)
                  return yield* new Refused({
                    message: "The source files changed during remix. Try again.",
                  })
              } else {
                const copied = yield* Runtime.away(
                  Effect.forEach(
                    [...uniqueExternal.keys()],
                    (hash) =>
                      Effect.tryPromise({
                        try: () =>
                          Runtime.copyFileInStore(
                            externalBlobKey(srcWs, srcAppId, hash),
                            externalBlobKey(here, id, hash),
                          ),
                        catch: (cause) => (cause instanceof Error ? cause.message : String(cause)),
                      }),
                    { concurrency: 16, discard: true },
                  ).pipe(
                    Effect.match({
                      onSuccess: () => undefined,
                      onFailure: (message) => message,
                    }),
                  ),
                )

                if (copied !== undefined) {
                  return yield* new Refused({
                    message: `couldn't copy the app's files in storage (${Runtime.fileStore.kind}): ${copied}. Nothing was remixed.`,
                  })
                }
              }

              yield* target.externalBlobsIn(
                [...uniqueExternal].map(([hash, refSize]) => ({ hash, size: refSize })),
              )
            }

            const deployed = yield* target.deploy(
              name,
              {
                refs: copy.refs,
                files: copy.files,
                keepOthers: false,
                remove: [],
                edits: [],
                base: undefined,
                env: undefined,
                by: owner.email,
                trace,
                reach: at.reach,
              },
              false,
              { workspace: here, origin: at.origin },
            )

            yield* platformPlugins.hooks.fire("deploy.after", {
              workspace: at.workspaceName,
              workspaceId: here,
              app: name,
              version: deployed.version,
              env: "live",
              by: owner.email,
            })

            // Then its documents, oldest first: the next chunk is read there while this one is written here.
            let docs = 0
            let after = 0
            let chunk = yield* from.remixDocs(reader, after)

            while (chunk.last > after) {
              after = chunk.last

              const [written, next] = yield* Runtime.away(
                Effect.all([target.remixDocsIn(chunk, trace), from.remixDocs(reader, after)], {
                  concurrency: 2,
                }),
              )

              docs += written
              chunk = next
            }

            // The name and plan limit are claimed only now: another remix or deploy may have taken the name or the last app slot
            // while this one was built, and then this one is taken out instead.
            if ((yield* app(name)) !== null) return yield* yield* taken(name, room)

            const record = yield* claimApp(
              name,
              owner.email,
              owner.person,
              copy.description,
              at.apps,
              false,
              id,
            )

            return { version: deployed.version, docs, record }
          }).pipe(Effect.onError(() => Effect.andThen(Effect.ignore(scrapApp(id, trace)), settled)))

          const { record } = built

          yield* settled

          // A remix starts private: it may hold what its source keeps from others (a private app's documents, or the ones only
          // its remixer may read), so its owner is the one who shares it.
          yield* sql.exec("UPDATE apps SET view = 'private' WHERE id = ?", record.id)

          const now = new Date().toISOString()

          kv.put("remixed", {
            ...remixedOf(),
            [record.id]: {
              workspace: source.workspace,
              id: offer.id,
              app: source.app,
              by: offer.by,
              url: source.url,
              at: now,
            },
          })

          // What the app said of itself while it had no record went nowhere, and it won't say it again unasked: asked now that
          // it has one, as the directory asks an app it has no entry for. Its picture is taken as after any first deploy.
          yield* refreshDirectoryEntry(record.id)
          yield* target.shootSoon(appUrl(at.origin, name))

          const me = yield* people.find(owner.email).pipe(Effect.orElseSucceed(() => null))

          yield* remixApps.getByName(offer.id).remixed({
            id: record.id,
            workspace: here,
            workspaceName: at.workspaceName,
            app: name,
            by: me !== null && me.name !== "" && me.name !== me.email ? me.name : null,
            at: now,
          })

          yield* Effect.logInfo(
            `remixed ${source.app} (${source.workspace}) as ${name} for ${owner.email}: ${copy.files.length + copy.refs.length} files, ${built.docs} documents`,
          ).pipe(Effect.annotateLogs({ trace, workspace: here }))

          return {
            version: built.version,
            files: copy.files.length + copy.refs.length,
            docs: built.docs,
            needs: yield* target.unsetSecrets(built.version),
          }
        })

        /** The name a remix of app `source` gets here when none is given: `<app>-remix`, or the first free count of it. */
        const remixName = Effect.fn("WorkspaceDO.remixName")(function* (
          source: string,
          workspaceName: string,
        ) {
          const room = appNameRoom(workspaceName)

          return yield* freeName(remixNameOf(source, room), room)
        })

        const members: RemixWorkspaceMembers = {
          remixOffer,
          remixLook,
          prepareRemix,
          remixName,
          remix,
          remixedFrom,
        }

        return { members }
      }

      return Effect.succeed({ initMembers })
    }),
}
