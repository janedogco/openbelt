import { isLinkedCopy } from "../links.ts"
// Built-in Studio agent Durable Object (`<workspaceId>/<personId>/<app>`).
// Runs Pi Durable's Harness on this object's own SQLite storage (`agent-storage.ts`), calls OpenBelt's
// real McpDO tools as the person at level "draft" (scoped to this one app + its preview environment),
// and authenticates model turns via WorkspaceDO's Sign in with ChatGPT / API key / stub resolver.
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context"
import {
  type ConversationView,
  createRegistry,
  type Extension,
  Harness,
  type Wake,
} from "@earendil-works/pi-durable"
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite"
import * as Effect from "effect/Effect"
import { fromWeb, HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { type AgentAuthResult, type AgentStreamActivity, agentModels } from "./agent-model.ts"
import { buildStudioExtension, studioInstructions } from "./agent-prompt.ts"
import {
  type AgentAbout,
  type ConnectState,
  decodeLive,
  EMPTY_SNAPSHOT,
  imageFromEntries,
  Kept,
  MAX_TURNS,
  messageOf,
  type ModelDebugInfo,
  replyOf,
  type StudioAppSnapshot,
  type StudioImage,
  type StudioView,
  viewOf,
} from "./agent-protocol.ts"
import { agentDatabase } from "./agent-storage.ts"
import { platformPlugins } from "../../../../kernel/index.ts"
import { callerSaid, mcpNameOf } from "../../../../../auth/door.ts"
import AppDO from "../../../../../objects/app/index.ts"
import McpDO from "../../../../../objects/mcp/index.ts"
import { type Json, newTrace, Refused } from "@openbelt/model"
import { appUrl } from "@openbelt/model/hosts"
import * as Runtime from "@openbelt/runtime"
import { REACH } from "../../../../../lib/upstream-egress.ts"
import { type StudioAgentRpc, studioPreviewOf } from "../../../../../lib/studio.ts"
import WorkspaceDO from "../../../../../objects/workspace/index.ts"

const heartbeat = (at: number | undefined) => Math.min(Date.now() + 60_000, at ?? Infinity)

const recoveryAt = (wake: Wake) => (wake.active ? heartbeat(wake.at) : wake.at)

const STAGED_IMAGE_TTL_MS = 24 * 60 * 60 * 1000

const MAX_STAGED_IMAGES = 24

const StudioSocketTag = Schema.Struct({
  grant: Schema.optionalKey(Schema.NullOr(Schema.String)),
})

export default class AgentDO extends Runtime.DurableObject(
  "AgentDO",
  Effect.gen(function* () {
    const state = yield* Runtime.DurableObjectState
    const workspaces = yield* WorkspaceDO
    const apps = yield* AppDO
    const mcps = yield* McpDO
    const reach = yield* REACH.pipe(Effect.orDie)

    return Effect.gen(function* () {
      const { kv } = state.storage
      const run = Effect.runPromiseWith(yield* Effect.context())

      const initialRaw = kv.get<string>("about")

      let cachedAbout =
        initialRaw === undefined
          ? undefined
          : Option.getOrUndefined(Schema.decodeUnknownOption(Kept)(initialRaw))

      const kept = () => cachedAbout

      let harness: Harness | undefined

      let opening:
        | Promise<{
            readonly harness: Harness
            readonly root: Awaited<ReturnType<Harness["root"]>>
          }>
        | undefined

      let latest: ConversationView | undefined

      let installed: Extension | undefined

      let session: string | undefined = kv.get<string>("mcp:session")

      let lastModelDebug: ModelDebugInfo | null = null

      let connectState: ConnectState = {
        needsConnect: false,
        connectUrl: null,
      }

      let liveDraftHtml: string | null = null
      let liveActivity: AgentStreamActivity | null = null
      let appSnapshot: StudioAppSnapshot = EMPTY_SNAPSHOT

      const sendSockets = async (eventName: string, message: string) => {
        await run(
          state.ownEvent(
            eventName,
            Effect.gen(function* () {
              const sockets = yield* state.getWebSockets()

              for (const socket of sockets) yield* socket.send(message).pipe(Effect.ignore)
            }),
          ),
        )
      }

      const broadcastDraft = (html: string | null) => {
        if (html === liveDraftHtml) return
        liveDraftHtml = html
        void sendSockets("pi.draft", JSON.stringify({ type: "draft", html })).catch(() => undefined)
      }

      const broadcastActivity = (activity: AgentStreamActivity | null) => {
        liveActivity = activity
        void sendSockets("pi.activity", JSON.stringify({ type: "activity", activity })).catch(
          () => undefined,
        )
      }

      const refreshAppSnapshot = async (
        about: AgentAbout,
        preview: string,
      ): Promise<StudioAppSnapshot> => {
        const record = await run(workspaces.getByName(about.workspace.id).app(about.app))

        if (record === null) {
          appSnapshot = EMPTY_SNAPSHOT

          return appSnapshot
        }

        const snap = await run(
          apps
            .getByName(record.id)
            .studioSnapshot(preview)
            .pipe(Effect.orElseSucceed(() => EMPTY_SNAPSHOT)),
        )

        appSnapshot = snap

        return snap
      }

      const browserErrors = async (about: AgentAbout, preview: string) => {
        const record = await run(workspaces.getByName(about.workspace.id).app(about.app))

        return record === null
          ? []
          : run(
              apps
                .getByName(record.id)
                .browserErrors(preview)
                .pipe(Effect.orElseSucceed(() => [])),
            )
      }

      const preShootDraft = async (about: AgentAbout & { readonly preview: string }) => {
        if (appSnapshot.liveVersion !== null || appSnapshot.previewVersion === null) return

        const record = await run(workspaces.getByName(about.workspace.id).app(about.app))

        if (record === null) return

        await run(
          apps
            .getByName(record.id)
            .shootDraft(appUrl(about.origin, about.app), about.preview)
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("AgentDO.preShootDraft failed", cause),
              ),
            ),
        )
      }

      const wakeJob: Runtime.Callback<Record<string, never>> = yield* Runtime.makeCallback(
        "wake",
        Effect.fn("AgentDO.wake")(function* () {
          if (kept() === undefined) return

          const opened = yield* Runtime.idle(Effect.promise(ensureOpen))

          const next = yield* Effect.sync(() => {
            opened.harness.resume()

            return opened.harness.wake()
          })

          const at = recoveryAt(next)

          if (at !== undefined) yield* wakeJob.schedule("due", { at, payload: {} })
        }),
      )

      let waking = Promise.resolve()

      const onWake = (wake: Wake) => {
        const at = recoveryAt(wake)
        waking = waking
          .then(async () => {
            await run(
              state
                .ownEvent(
                  "pi.wake",
                  at === undefined
                    ? wakeJob.cancel("due")
                    : wakeJob.schedule("due", { at, payload: {} }),
                )
                .pipe(
                  Effect.catchCause((cause) => Effect.logWarning("AgentDO.onWake failed", cause)),
                ),
            )

            return undefined
          })
          .catch(() => undefined)
      }

      const mcpOf = (about: AgentAbout) => {
        const scopedApps: ReadonlyArray<string> = [about.app]

        const check = {
          person: about.person,
          client: "openbelt-studio",
          credential: `studio-${about.app}`,
          apps: scopedApps,
          level: "draft" as const,
          connections: "level" as const,
        }

        const stub = mcps.getByName(mcpNameOf(about.workspace.id, check))

        const send = async (
          method: string,
          params: Json,
          notify = false,
          linked: ReadonlyArray<string> = scopedApps,
        ) => {
          const headers = new Headers({
            ...callerSaid(about.workspace, { ...check, apps: linked }, about.origin, newTrace()),
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          })

          if (session !== undefined) headers.set("mcp-session-id", session)

          const payload = notify
            ? { jsonrpc: "2.0", method, params }
            : { jsonrpc: "2.0", id: 1, method, params }

          const response = HttpServerResponse.toWeb(
            await run(
              stub.fetch(
                fromWeb(
                  new Request(`${about.origin}/mcp`, {
                    method: "POST",
                    headers,
                    body: JSON.stringify(payload),
                  }),
                ),
              ),
            ),
          )

          const started = response.headers.get("mcp-session-id")

          if (started !== null && started !== session) {
            session = started
            await run(
              state.ownEvent(
                "pi.session",
                Effect.sync(() => {
                  kv.put("mcp:session", started)
                }),
              ),
            )
          }

          if (notify) return null

          const text = await response.text()
          const reply = Option.getOrUndefined(replyOf(text))

          if (reply?.error !== undefined) throw new Error(reply.error.message)

          if (reply?.result === undefined)
            throw new Error(`OpenBelt MCP answered ${response.status} without a result`)

          return reply.result
        }

        return { send }
      }

      const registry = createRegistry()

      const install = async (about: AgentAbout, preview: string) => {
        const mcp = mcpOf(about)

        const workspace = workspaces.getByName(about.workspace.id)
        const scope = () => kept()?.searchApps ?? [about.app]

        const extension = await buildStudioExtension({
          prepareLinks: async (requested, deploy) => {
            const own = await run(workspace.app(about.app))

            const previous =
              own === null
                ? null
                : ((await run(workspace.previewReach(own.id, preview, true)))?.apps ?? null)

            const names = new Set(
              requested ??
                (previous === null || previous === "every" || previous === "yours" ? [] : previous),
            )

            names.delete(about.app)

            for (const name of names) {
              const found = await run(workspace.appStanding(name, about.person.id, scope()))

              if (!found?.reached || found.standing !== "manage")
                return {
                  error: `Cannot connect ${name}. Copying live data into this preview requires management access to that app.`,
                }

              if (!deploy) continue
              const target = apps.getByName(found.record.id)
              const snap = await run(target.studioSnapshot(preview))

              if (!snap.liveVersion) return { error: `${name} has no live version to preview.` }

              if (
                snap.previewVersion !== null &&
                !isLinkedCopy(
                  (await run(workspace.previewReach(found.record.id, preview)))?.apps,
                  name,
                )
              )
                return {
                  error: `${name} has a different version in this preview. Its changes were left intact.`,
                }

              if (snap.previewVersion !== snap.liveVersion)
                await run(
                  target.preview(name, preview, snap.liveVersion, about.person.email, newTrace()),
                )
              await run(
                workspace.join(preview, found.record.id, about.person.email, undefined, [name]),
              )
            }

            return { apps: [about.app, ...names] }
          },
          readReference: async (name, tool, paths) => {
            if (name === about.app) return null
            const found = await run(workspace.appStanding(name, about.person.id, scope()))

            if (!found?.reached || found.standing === "none") return null

            const target = apps.getByName(found.record.id)

            if (tool === "app_info") {
              const { collections, functions } = await run(target.listing())

              return JSON.stringify({
                app: name,
                collections: collections.map((entry) => ({ name: entry.name, about: entry.about })),
                functions: functions.map((entry) => ({ name: entry.name, about: entry.about })),
              })
            }

            const live = await run(
              target.contents(undefined, paths, undefined).pipe(Effect.orElseSucceed(() => null)),
            )

            if (!live) return null

            let remaining = 60000

            const files = live.files.map(({ path, content, size }) => {
              const text = content?.slice(0, remaining)
              remaining -= text?.length ?? 0

              return { path, size, content: text, truncated: text !== content }
            })

            return JSON.stringify({ app: name, version: live.version, files })
          },
          about,
          preview,
          send: mcp.send,
          findApps: async (query) => {
            const rows = await run(workspace.findApps(about.person.id, query, 6, "any", scope()))

            return rows
              .filter((row) => row.name !== about.app && row.updated !== null)
              .slice(0, 5)
              .map(({ name, title, description, shot }) => ({ name, title, description, shot }))
          },
          resetSession: () => {
            session = undefined
          },
          refreshAppSnapshot,
          broadcastDraft,
        })

        if (installed !== undefined) registry.uninstall(installed)

        registry.install(extension)
        installed = extension

        return extension
      }

      const askAuth = async (): Promise<AgentAuthResult> => {
        const about = kept()

        if (about === undefined) {
          return {
            ok: false,
            code: "denied",
            message: "This Studio session has not started yet.",
          }
        }

        const workspace = workspaces.getByName(about.workspace.id)
        const standing = await run(workspace.appStanding(about.app, about.person.id, "every"))

        if (standing !== null && standing.standing !== "manage") {
          return {
            ok: false,
            code: "denied",
            message: `${about.person.email} no longer owns or administers ${about.app}.`,
          }
        }

        const resolved = await run(
          platformPlugins
            .ai()
            .resolveAgent(
              about.workspace.id,
              about.person.email,
              about.origin,
              `/d/${encodeURIComponent(about.app)}`,
              about.selection ?? undefined,
            ),
        )

        if (!resolved.ok) {
          connectState = { needsConnect: true, connectUrl: resolved.connectUrl }

          return {
            ok: false,
            code: "needs_token",
            message: resolved.message,
            connectUrl: resolved.connectUrl,
          }
        }

        connectState = { needsConnect: false, connectUrl: resolved.connectUrl }

        return resolved
      }

      const models = agentModels(
        askAuth,
        () => {
          const about = kept()

          return { app: about?.app ?? "app", preview: about?.preview ?? "agent-draft" }
        },
        reach,
        (info) => {
          lastModelDebug = info
        },
        {
          onDraftHtml: broadcastDraft,
          onActivity: broadcastActivity,
        },
      )

      let db: Effect.Success<ReturnType<typeof agentDatabase>> | undefined

      let runStartedAt: number | null = null

      const viewNow = (): StudioView => {
        const about = kept()
        const live = Option.getOrUndefined(decodeLive(latest?.docs["pi.live"] ?? {}))
        const activeRun = live?.run !== undefined && live?.run !== null

        if (!activeRun) runStartedAt = null
        else if (runStartedAt === null) runStartedAt = live?.run?.startedAt ?? Date.now()

        const piView = viewOf(
          about?.app ?? "",
          about?.preview ?? null,
          latest,
          connectState,
          runStartedAt,
        )

        return { ...piView, draftVersion: appSnapshot.previewVersion ?? piView.draftVersion }
      }

      let shown = ""
      let shownView = viewNow()

      const broadcast = async () => {
        const view = viewNow()

        if (view.state === "idle") {
          if (liveDraftHtml !== null) broadcastDraft(null)

          if (liveActivity !== null) broadcastActivity(null)
        }

        const next = JSON.stringify(view)

        if (next === shown) return

        const textOnly = shown !== "" && JSON.stringify({ ...shownView, text: view.text }) === next

        shown = next
        shownView = view

        const message = JSON.stringify(
          textOnly ? { type: "text", text: view.text } : { type: "view", view },
        )

        await sendSockets("pi.broadcast", message)
      }

      const ensureOpen = () => {
        opening ??= (async () => {
          const known = kept()

          if (known !== undefined && installed === undefined) await install(known, known.preview)

          const openedDb = await run(agentDatabase(state))

          db = openedDb

          const opened = await Harness.open(
            await SqliteStorage.open(openedDb, { prefix: "pi_" }),
            {
              models,
              registry,
              onWake,
              settings: { retry: { maxRetries: 1 }, afterFailedRun: "withdraw" },
            },
            context,
          )

          harness = opened

          const root = await opened.root(context)
          const watch = await root.watch(context)

          latest = watch.value
          shownView = viewNow()
          shown = JSON.stringify(shownView)

          watch.start(async (call) => {
            if (call.kind !== "value") return

            const wasActive = shownView.state !== "idle"

            latest = call.value
            await broadcast()

            if (wasActive && shownView.state === "idle") {
              const about = kept()

              if (about !== undefined) {
                await refreshAppSnapshot(about, about.preview)
                await preShootDraft(about)
              }
            }
          })

          opened.resume()

          return { harness: opened, root }
        })().catch(async (error) => {
          const staleDb = db

          db = undefined
          opening = undefined

          if (staleDb !== undefined) await staleDb.close().catch(() => undefined)
          throw error
        })

        return opening
      }

      yield* Effect.addFinalizer(() =>
        Effect.promise(async () => {
          const current = harness
          const currentDb = db

          harness = undefined
          db = undefined

          if (current !== undefined) await current.close(context).catch(() => undefined)

          if (currentDb !== undefined) await currentDb.close().catch(() => undefined)
        }),
      )

      let stagedTableReady = false

      const ensureStagedTable = Effect.fnUntraced(function* () {
        if (stagedTableReady) return

        yield* state.storage.sql.exec(
          "CREATE TABLE IF NOT EXISTS studio_staged_images (id TEXT PRIMARY KEY, mime_type TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL)",
        )
        stagedTableReady = true
      })

      const rpc: StudioAgentRpc<Runtime.HoldingTurn> = {
        view: Effect.fn("AgentDO.view")(function* () {
          if (kept() !== undefined) yield* Runtime.idle(Effect.promise(ensureOpen))

          return yield* Effect.sync(viewNow)
        }),

        meta: Effect.fn("AgentDO.meta")(function* () {
          return yield* Effect.sync(() => kept() ?? null)
        }),

        stageImage: Effect.fn("AgentDO.stageImage")(function* (image: StudioImage) {
          yield* ensureStagedTable()

          const now = Date.now()
          const id = crypto.randomUUID().replaceAll("-", "").slice(0, 20)

          yield* state.storage.sql.exec(
            "DELETE FROM studio_staged_images WHERE created_at < ?",
            now - STAGED_IMAGE_TTL_MS,
          )
          yield* state.storage.sql.exec(
            "DELETE FROM studio_staged_images WHERE id NOT IN (SELECT id FROM studio_staged_images ORDER BY created_at DESC LIMIT ?)",
            MAX_STAGED_IMAGES - 1,
          )
          yield* state.storage.sql.exec(
            "INSERT INTO studio_staged_images (id, mime_type, data, created_at) VALUES (?, ?, ?, ?)",
            id,
            image.mimeType,
            image.data,
            now,
          )

          return { id, mimeType: image.mimeType }
        }),

        deleteStagedImage: Effect.fn("AgentDO.deleteStagedImage")(function* (id: string) {
          yield* ensureStagedTable()
          yield* state.storage.sql.exec("DELETE FROM studio_staged_images WHERE id = ?", id)

          return { ok: true as const }
        }),

        say: Effect.fn("AgentDO.say")(function* (
          about: AgentAbout,
          text: string,
          requestId: string,
          busy: "steer" | "queue",
          images: ReadonlyArray<StudioImage> = [],
          imageIds: ReadonlyArray<string> = [],
        ) {
          const before = kept()

          if (
            before !== undefined &&
            (before.person.id !== about.person.id || before.app !== about.app)
          )
            return yield* new Refused({ message: "This Studio session belongs to someone else." })

          const stagedResolved: Array<{ readonly data: string; readonly mimeType: string }> = []

          if (imageIds.length > 0) {
            yield* ensureStagedTable()

            const cutoff = Date.now() - STAGED_IMAGE_TTL_MS

            yield* state.storage.sql.exec(
              "DELETE FROM studio_staged_images WHERE created_at < ?",
              cutoff,
            )

            for (const id of imageIds) {
              const rows = yield* (yield* state.storage.sql.exec<{
                mime_type: string
                data: string
              }>("SELECT mime_type, data FROM studio_staged_images WHERE id = ?", id)).toArray()

              const row = rows[0]

              if (row === undefined) {
                return yield* new Refused({
                  message: "An attached image expired. Paste it again.",
                })
              }

              stagedResolved.push({ data: row.data, mimeType: row.mime_type })
            }
          }

          const allImages: ReadonlyArray<{ readonly data: string; readonly mimeType: string }> = [
            ...stagedResolved,
            ...images,
          ]

          const preview = before?.preview ?? studioPreviewOf(about.person.id, about.app)

          const nextAbout: AgentAbout & { readonly preview: string } = {
            ...about,
            selection: about.selection ?? before?.selection ?? null,
            preview,
          }

          cachedAbout = nextAbout
          kv.put("about", JSON.stringify(nextAbout))

          const asked = yield* Runtime.idle(Effect.promise(askAuth))

          if (!asked.ok) {
            yield* Runtime.idle(Effect.promise(broadcast))

            return {
              ok: false as const,
              code: asked.code,
              message: asked.message,
              connectUrl: asked.connectUrl ?? null,
              view: viewNow(),
            }
          }

          const { root } = yield* Runtime.idle(Effect.promise(ensureOpen))

          if (
            installed === undefined ||
            before?.origin !== about.origin ||
            before.workspace.name !== about.workspace.name
          ) {
            yield* Runtime.idle(Effect.promise(() => install(nextAbout, preview)))
          }

          const extension = installed

          if (extension === undefined)
            return yield* Effect.die("Studio agent tools failed to initialize")

          yield* Runtime.idle(
            Effect.promise(() =>
              root.configure(
                {
                  model: { provider: "openai", modelId: asked.model },
                  extensions: [extension],
                  maxTurns: MAX_TURNS,
                },
                context,
              ),
            ),
          )

          yield* wakeJob.schedule("due", {
            at: heartbeat(harness?.wake().at),
            payload: {},
          })

          const errors = yield* Runtime.idle(
            Effect.promise(() => browserErrors(nextAbout, preview)),
          )

          const content = messageOf(text, allImages, errors)

          const submission = yield* Runtime.idle(
            Effect.promise(() =>
              root.submit(
                {
                  type: "input",
                  content,
                  requestId,
                  whenBusy: busy === "steer" ? "steer" : "followUp",
                },
                context,
              ),
            ),
          )

          if (imageIds.length > 0) {
            yield* ensureStagedTable()

            for (const id of imageIds) {
              yield* state.storage.sql.exec("DELETE FROM studio_staged_images WHERE id = ?", id)
            }
          }

          return {
            ok: true as const,
            submission: String(submission.id),
            preview,
            view: viewNow(),
          }
        }),

        image: Effect.fn("AgentDO.image")(function* (entryId: string, index: number) {
          if (kept() !== undefined && latest === undefined)
            yield* Runtime.idle(Effect.promise(ensureOpen))

          return yield* Effect.sync(() => imageFromEntries(latest, entryId, index))
        }),

        stop: Effect.fn("AgentDO.stop")(function* () {
          const about = kept()

          if (about !== undefined) {
            const { root } = yield* Runtime.idle(Effect.promise(ensureOpen))

            yield* Runtime.idle(Effect.promise(() => root.abort(context)))
          }

          return viewNow()
        }),

        archive: Effect.fn("AgentDO.archive")(function* () {
          const about = kept()

          if (about !== undefined) {
            const { root } = yield* Runtime.idle(Effect.promise(ensureOpen))

            yield* Runtime.idle(Effect.promise(() => root.abort(context)))
          }

          const current = harness
          const currentDb = db

          harness = undefined
          db = undefined
          opening = undefined

          if (current !== undefined) {
            yield* Runtime.idle(Effect.promise(() => current.close(context).catch(() => undefined)))
          }

          if (currentDb !== undefined) {
            yield* Runtime.idle(Effect.promise(() => currentDb.close().catch(() => undefined)))
          }

          for (const open of yield* state.getWebSockets()) {
            yield* open.close(4403, "draft archived").pipe(Effect.ignore)
          }

          const tables = yield* (yield* state.storage.sql.exec<{ name: string }>(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('__kv', '__jobs')",
          )).toArray()

          for (const table of tables) {
            yield* state.storage.sql.exec(
              `DROP TABLE IF EXISTS "${table.name.replaceAll('"', '""')}"`,
            )
          }

          yield* state.storage.sql.exec("DELETE FROM __jobs")

          for (const key of Array.from(kv.list(), ([k]) => k)) kv.delete(key)

          stagedTableReady = false
          cachedAbout = undefined
          session = undefined
          installed = undefined
          latest = undefined
          liveDraftHtml = null
          liveActivity = null
          appSnapshot = EMPTY_SNAPSHOT
          runStartedAt = null
          shown = ""
          shownView = viewNow()

          return { ok: true as const }
        }),
      }

      return {
        ...rpc,

        debug: Effect.fn("AgentDO.debug")(function* () {
          const currentAbout = kept()

          if (currentAbout !== undefined) {
            yield* Runtime.idle(
              Effect.promise(async () => {
                await ensureOpen()
                await refreshAppSnapshot(currentAbout, currentAbout.preview)
              }),
            )
          }

          return yield* Effect.sync(() => ({
            about: kept() ?? null,
            appSnapshot,
            instructions:
              currentAbout === undefined
                ? null
                : studioInstructions(currentAbout, currentAbout.preview, appSnapshot),
            view: viewNow(),
            lastModel: lastModelDebug,
            mcpSession: session ?? null,
            live: latest?.docs["pi.live"] ?? null,
            inbox: latest?.docs["pi.inbox"] ?? null,
            entriesCount: latest?.entries.length ?? 0,
            entryKinds: (latest?.entries ?? []).slice(-20).map((e) => ({
              id: String(e.id),
              kind: e.kind,
              role: e.model?.[0]?.role ?? null,
            })),
          }))
        }),

        disconnectGrant: Effect.fn("AgentDO.disconnectGrant")(function* (
          grant: string,
          why: string,
        ) {
          let closed = 0

          for (const open of yield* state.getWebSockets()) {
            const tag = yield* open
              .getAttachment(StudioSocketTag)
              .pipe(Effect.orElseSucceed(() => ({ grant: null })))

            if (grant === "*" || (tag.grant !== undefined && tag.grant === grant)) {
              yield* open.close(4403, "signed out").pipe(Effect.ignore)
              closed += 1
            }
          }

          if (closed > 0) {
            yield* Effect.logInfo(
              `studio: closed ${closed} socket(s) for ${grant === "*" ? "removed person" : grant}: ${why}`,
            )
          }

          return closed
        }),

        fetch: Effect.gen(function* () {
          const request = yield* HttpServerRequest

          if (kept() !== undefined) yield* Runtime.idle(Effect.promise(ensureOpen))

          const [response, socket] = yield* Runtime.upgrade()
          const grant = request.headers["x-openbelt-grant"]

          if (grant !== undefined && grant !== "") {
            yield* socket.setAttachment(StudioSocketTag, { grant }).pipe(Effect.orDie)
          }

          yield* socket.send(JSON.stringify({ type: "view", view: viewNow() }))

          if (liveDraftHtml !== null)
            yield* socket.send(JSON.stringify({ type: "draft", html: liveDraftHtml }))

          if (liveActivity !== null)
            yield* socket.send(JSON.stringify({ type: "activity", activity: liveActivity }))

          return response
        }),
      }
    })
  }),
) {}
