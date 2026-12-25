import { discardStudioPreview, hasStudioDraft, linksForSave } from "./links.ts"
// Studio gateway routes: /build and /_studio/* (build, view, say, stop, save, ws, debug).
// Accepts either a signed-in workspace browser session (with same-origin + form token on POSTs)
// or a workspace Bearer API token (`Authorization: Bearer ...`) so CLI tools can drive every step.
import { isSlug, type Workspace } from "@openbelt/model"
import { appOrigin, appUrl, launchUrl } from "@openbelt/model/hosts"
import { GATEWAY_HEADERS } from "../../../../auth/session.ts"
import { crossOrigin, json } from "../../../../lib/http.ts"
import {
  STUDIO_IMAGE_MAX_BYTES,
  STUDIO_IMAGE_MAX_COUNT,
  StudioImageId,
  StudioImageSchema,
  agentActorId,
  studioPreviewOf,
} from "../../../../lib/studio.ts"
import AppDO, { cappedBody } from "../../../../objects/app/index.ts"
import AgentDO from "./agent/agent.ts"
import WorkspaceDO from "../../../../objects/workspace/index.ts"
import type { StudioGatewayDeps, StudioGatewayHandle } from "../../../contracts/studio.ts"
import { platformPlugins } from "../../../kernel/index.ts"
import { openStudioAuth } from "./auth.ts"
import { openStudioSessions } from "./sessions.ts"
import { studioWorkspaces } from "./workspace-module.ts"
import * as Effect from "effect/Effect"
import * as Headers from "effect/http/Headers"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

const SayBody = Schema.fromJsonString(
  Schema.Struct({
    text: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(8000))),
    images: Schema.optionalKey(
      Schema.Array(StudioImageSchema).check(Schema.isMaxLength(STUDIO_IMAGE_MAX_COUNT)),
    ),
    imageIds: Schema.optionalKey(
      Schema.Array(StudioImageId).check(Schema.isMaxLength(STUDIO_IMAGE_MAX_COUNT)),
    ),
    requestId: Schema.optionalKey(Schema.String),
    busy: Schema.optionalKey(Schema.Literals(["steer", "queue"])),
    form: Schema.optionalKey(Schema.String),
  }),
)

const StageImageBody = Schema.fromJsonString(
  Schema.Struct({
    ...StudioImageSchema.fields,
    form: Schema.optionalKey(Schema.String),
  }),
)

const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/

const decodedImageSize = (data: string): number | null => {
  if (data.length === 0 || data.length % 4 !== 0 || !BASE64_RE.test(data)) return null
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0

  return (data.length * 3) / 4 - padding
}

export const openStudioGateway = Effect.fn("studio.openGateway")(function* (
  deps: StudioGatewayDeps,
): Effect.fn.Return<StudioGatewayHandle> {
  const workspaces = yield* WorkspaceDO
  const apps = yield* AppDO
  const agents = yield* AgentDO
  const studioAuth = openStudioAuth(workspaces, deps)

  const { authMember, buildPageRoute, checkCsrf, checkFormCsrf, checkLevel, ensureManageOrDraft } =
    studioAuth

  const { buildRoute, sessionsRoute } = openStudioSessions(workspaces, apps, agents, studioAuth)

  const routeStudio = Effect.fn("studio.route")(function* (
    workspace: Workspace,
    workspaceOrigin: string,
    url: URL,
    path: string,
    trace: string,
  ) {
    const request = yield* HttpServerRequest

    if (path === "/build" && (request.method === "GET" || request.method === "HEAD"))
      return yield* buildPageRoute(workspace, workspaceOrigin, url, trace)

    if (path === "/_studio/build" && request.method === "POST")
      return yield* buildRoute(workspace, workspaceOrigin, url, trace)

    if (path === "/_studio/sessions" && request.method === "GET")
      return yield* sessionsRoute(workspace, url, trace)

    const match =
      /^\/_studio\/([^/]+)(?:\/(say|stop|save|discard|archive|restore|delete|ws|ws-ticket|debug|images)|\/images\/([^/]+)(?:\/(\d+))?)?$/.exec(
        path,
      )

    if (match === null) return undefined

    const appName = decodeURIComponent(match[1] ?? "")
    const action = match[2]
    const imageEntryId = match[3] === undefined ? undefined : decodeURIComponent(match[3])
    const imageIndex = match[4]

    if (!isSlug(appName))
      return json({ error: `Invalid app name "${appName}".`, code: "invalid", trace }, 400)

    if (action === "ws" && request.method === "GET") {
      const ticket = url.searchParams.get("ticket")

      if (ticket !== null) {
        if ((request.headers["upgrade"] ?? "").toLowerCase() !== "websocket") {
          return HttpServerResponse.text("Upgrade Required.\n", {
            status: 426,
            headers: { upgrade: "websocket" },
          })
        }

        const redeemed = yield* workspaces
          .getByName(workspace.id)
          .headlessTicketRedeemWs(ticket, appName, url.host)

        if (redeemed.kind !== "ok")
          return json(
            {
              error: "Studio WebSocket ticket expired, invalid, or already used.",
              code: "denied",
              trace,
            },
            401,
          )

        const stub = agents.getByName(agentActorId(workspace.id, redeemed.person, appName))
        const cleanHeaders = Headers.removeMany(request.headers, GATEWAY_HEADERS)

        const forwardedHeaders =
          redeemed.grantId !== ""
            ? Headers.set(cleanHeaders, "x-openbelt-grant", redeemed.grantId)
            : cleanHeaders

        return yield* stub.fetch(request.modify({ headers: forwardedHeaders }))
      }
    }

    const auth = yield* authMember(workspace, url, trace)

    if (!auth.ok) return auth.response

    const perm = yield* ensureManageOrDraft(workspace, appName, auth.person, trace)

    if (!perm.ok) return perm.response

    const stub = agents.getByName(agentActorId(workspace.id, auth.person.id, appName))
    const preview = studioPreviewOf(auth.person.id, appName)
    const holder = workspaces.getByName(workspace.id)
    const studioHolder = studioWorkspaces.getByName(workspace.id)

    if (action === "images" && request.method === "POST") {
      const levelErr = checkLevel(auth.person, "draft", trace)

      if (levelErr !== undefined) return levelErr

      const body = yield* cappedBody(request, 2_500_000)

      if (body.kind !== "read")
        return json({ error: "Image is too large.", code: "invalid", trace }, 400)

      const parsed = Schema.decodeUnknownOption(StageImageBody)(
        new TextDecoder().decode(body.bytes),
      )

      if (Option.isNone(parsed))
        return json({ error: "Invalid image upload.", code: "invalid", trace }, 400)

      const size = decodedImageSize(parsed.value.data)

      if (size === null || size <= 0 || size > STUDIO_IMAGE_MAX_BYTES)
        return json({ error: "Image is invalid or too large.", code: "invalid", trace }, 400)

      const csrfErr = yield* checkCsrf(auth.person, url, parsed.value.form, trace)

      if (csrfErr !== undefined) return csrfErr

      const imageInput =
        parsed.value.name !== undefined
          ? { mimeType: parsed.value.mimeType, data: parsed.value.data, name: parsed.value.name }
          : { mimeType: parsed.value.mimeType, data: parsed.value.data }

      const staged = yield* stub
        .stageImage(imageInput)
        .pipe(
          Effect.catchTag("Refused", (e) =>
            Effect.succeed({ ok: false as const, message: e.message }),
          ),
        )

      if ("ok" in staged)
        return json({ ok: false, error: staged.message, code: "invalid", trace }, 400)

      return json({ ok: true, id: staged.id, mimeType: staged.mimeType, trace })
    }

    if (imageEntryId !== undefined && imageIndex === undefined && request.method === "DELETE") {
      const levelErr = checkLevel(auth.person, "draft", trace)

      if (levelErr !== undefined) return levelErr

      const csrfErr = yield* checkFormCsrf(auth.person, url, trace)

      if (csrfErr !== undefined) return csrfErr

      const validId = Schema.decodeUnknownOption(StudioImageId)(imageEntryId)

      if (Option.isNone(validId))
        return json({ error: "Invalid image id.", code: "invalid", trace }, 400)

      yield* stub.deleteStagedImage(validId.value)

      return json({ ok: true, trace })
    }

    if (imageEntryId !== undefined && imageIndex !== undefined && request.method === "GET") {
      const idx = Number.parseInt(imageIndex, 10)
      const img = Number.isInteger(idx) && idx >= 0 ? yield* stub.image(imageEntryId, idx) : null

      if (img === null) return json({ error: "Image not found.", code: "missing", trace }, 404)

      const bytes = new Uint8Array(Buffer.from(img.data, "base64"))

      return HttpServerResponse.uint8Array(bytes, {
        headers: {
          "content-type": img.mimeType,
          "cache-control": "private, max-age=31536000, immutable",
          "x-content-type-options": "nosniff",
        },
      })
    }

    if (action === "ws-ticket" && request.method === "POST") {
      const csrfErr = yield* checkFormCsrf(auth.person, url, trace)

      if (csrfErr !== undefined) return csrfErr

      const made = yield* holder.headlessTicketMake({
        kind: "studio_ws",
        person: auth.person.id,
        email: auth.person.email,
        app: appName,
        host: url.host,
        grantId: auth.person.credential ?? "",
        apps: auth.person.apps,
        embed: false,
        ttlMs: 30_000,
      })

      const wsProto = url.protocol === "https:" ? "wss:" : "ws:"

      return HttpServerResponse.jsonUnsafe(
        {
          ticket: made.ticket,
          wsUrl: `${wsProto}//${url.host}/_studio/${encodeURIComponent(appName)}/ws?ticket=${made.ticket}`,
          expiresInSeconds: 30,
          trace,
        },
        { headers: { "cache-control": "no-store" } },
      )
    }

    if (action === "ws" && request.method === "GET") {
      if (
        !auth.person.viaToken &&
        (crossOrigin(request.headers, url.origin) !== undefined ||
          request.headers["origin"] === undefined)
      ) {
        return json({ error: "Cross-origin Studio WebSocket refused.", code: "denied", trace }, 403)
      }

      if ((request.headers["upgrade"] ?? "").toLowerCase() !== "websocket") {
        return HttpServerResponse.text("Upgrade Required.\n", {
          status: 426,
          headers: { upgrade: "websocket" },
        })
      }

      const actorId = agentActorId(workspace.id, auth.person.id, appName)
      const cleanHeaders = Headers.removeMany(request.headers, GATEWAY_HEADERS)

      if (auth.person.credential !== null && auth.person.credential !== "") {
        yield* holder.headlessStudioWsTrack(auth.person.credential, actorId)

        return yield* stub.fetch(
          request.modify({
            headers: Headers.set(cleanHeaders, "x-openbelt-grant", auth.person.credential),
          }),
        )
      }

      return yield* stub.fetch(request.modify({ headers: cleanHeaders }))
    }

    if (action === undefined && request.method === "GET") {
      const [view, aiResolved, archived] = yield* Effect.all(
        [
          stub.view(),
          platformPlugins
            .ai()
            .resolveAgent(
              workspace.id,
              auth.person.email,
              workspaceOrigin,
              `/d/${encodeURIComponent(appName)}`,
            ),
          studioHolder.studioIsArchived(auth.person.id, appName),
        ],
        { concurrency: 4 },
      )

      let liveVersion: string | null = null
      let previewVersion: string | null = null

      if (perm.record !== null) {
        const appStub = apps.getByName(perm.record.id)

        const [liveInfo, prevVersion] = yield* Effect.all(
          [
            appStub.panel(false).pipe(Effect.orElseSucceed(() => null)),
            appStub.envVersion(preview).pipe(Effect.orElseSucceed(() => undefined)),
          ],
          { concurrency: 2 },
        )

        liveVersion = liveInfo?.live?.version ?? null
        previewVersion = prevVersion ?? null
      }

      const activePreview = view.preview ?? preview
      const draftVersion = previewVersion ?? view.draftVersion

      const hasDraft = yield* hasStudioDraft(
        holder,
        perm.record,
        preview,
        previewVersion,
        liveVersion,
        view.draftVersion,
      )

      return json({
        view: {
          ...view,
          app: appName,
          preview: activePreview,
          draftVersion,
        },
        liveVersion,
        hasDraft,
        archived,
        draftUrl:
          draftVersion === null
            ? null
            : `${appOrigin(workspaceOrigin, appName)}/_preview/${encodeURIComponent(activePreview)}/`,
        liveUrl: launchUrl(workspaceOrigin, appName),
        aiConnected: aiResolved.ok,
        connectUrl: aiResolved.connectUrl,
        trace,
      })
    }

    if (action === "debug" && request.method === "GET") {
      const [dbg, aiResolved] = yield* Effect.all(
        [
          stub.debug(),
          platformPlugins
            .ai()
            .resolveAgent(
              workspace.id,
              auth.person.email,
              workspaceOrigin,
              `/d/${encodeURIComponent(appName)}`,
            ),
        ],
        { concurrency: 3 },
      )

      let liveVersion: string | null = null
      let previewVersion: string | null = null

      if (perm.record !== null) {
        const appStub = apps.getByName(perm.record.id)

        const [liveInfo, prevVersion] = yield* Effect.all(
          [
            appStub.panel(false).pipe(Effect.orElseSucceed(() => null)),
            appStub.envVersion(preview).pipe(Effect.orElseSucceed(() => undefined)),
          ],
          { concurrency: 2 },
        )

        liveVersion = liveInfo?.live?.version ?? null
        previewVersion = prevVersion ?? null
      }

      return json({
        app: appName,
        preview,
        recordExists: perm.record !== null,
        liveVersion,
        previewVersion,
        ai: aiResolved.ok
          ? {
              ok: true,
              kind: aiResolved.auth.kind,
              model: aiResolved.model,
              api: aiResolved.api,
            }
          : { ok: false, code: aiResolved.code, connectUrl: aiResolved.connectUrl },
        agent: dbg,
        trace,
      })
    }

    if (action === "say" && request.method === "POST") {
      const levelErr = checkLevel(auth.person, "draft", trace)

      if (levelErr !== undefined) return levelErr

      const body = yield* cappedBody(request, 10 * 1024 * 1024)

      if (body.kind !== "read")
        return json({ error: "Message is too large.", code: "invalid", trace }, 400)

      const parsed = Schema.decodeUnknownOption(SayBody)(new TextDecoder().decode(body.bytes))

      if (Option.isNone(parsed))
        return json({ error: 'Send {"text": "..."} or images.', code: "invalid", trace }, 400)

      const text = parsed.value.text ?? ""
      const images = parsed.value.images ?? []
      const imageIds = parsed.value.imageIds ?? []

      if (text.trim() === "" && images.length === 0 && imageIds.length === 0)
        return json({ error: "Message needs text or an image.", code: "invalid", trace }, 400)

      if (images.length + imageIds.length > STUDIO_IMAGE_MAX_COUNT)
        return json(
          {
            error: `Attach at most ${STUDIO_IMAGE_MAX_COUNT} images per message.`,
            code: "invalid",
            trace,
          },
          400,
        )

      for (const img of images) {
        const size = decodedImageSize(img.data)

        if (size === null || size <= 0 || size > STUDIO_IMAGE_MAX_BYTES)
          return json({ error: "Image is invalid or too large.", code: "invalid", trace }, 400)
      }

      const csrfErr = yield* checkCsrf(auth.person, url, parsed.value.form, trace)

      if (csrfErr !== undefined) return csrfErr

      const requestId =
        parsed.value.requestId ?? `say-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

      const said = yield* stub
        .say(
          {
            workspace: { id: workspace.id, name: workspace.name },
            app: appName,
            searchApps: auth.person.apps,
            person: { id: auth.person.id, email: auth.person.email },
            origin: workspaceOrigin,
          },
          text,
          requestId,
          parsed.value.busy ?? "queue",
          images,
          imageIds,
        )
        .pipe(
          Effect.catchTag("Refused", (e) =>
            Effect.succeed({
              ok: false as const,
              code: "denied" as const,
              message: e.message,
              connectUrl: null,
              view: null,
            }),
          ),
        )

      if (!said.ok) {
        return json(
          {
            ok: false,
            code: said.code,
            message: said.message,
            connectUrl: said.connectUrl,
            view: said.view,
            trace,
          },
          said.code === "needs_token" ? 401 : 403,
        )
      }

      yield* studioHolder.studioTouch(auth.person.id, appName, said.preview)

      return json({
        ok: true,
        submission: said.submission,
        preview: said.preview,
        draftUrl: `${appOrigin(workspaceOrigin, appName)}/_preview/${encodeURIComponent(said.preview)}/`,
        view: said.view,
        trace,
      })
    }

    if (action === "stop" && request.method === "POST") {
      const levelErr = checkLevel(auth.person, "draft", trace)

      if (levelErr !== undefined) return levelErr

      const csrfErr = yield* checkFormCsrf(auth.person, url, trace)

      if (csrfErr !== undefined) return csrfErr

      const view = yield* stub.stop()

      return json({ ok: true, view, trace })
    }

    if (action === "save" && request.method === "POST") {
      const levelErr = checkLevel(auth.person, "live", trace)

      if (levelErr !== undefined) return levelErr

      const csrfErr = yield* checkFormCsrf(auth.person, url, trace)

      if (csrfErr !== undefined) return csrfErr

      if (perm.record === null)
        return json(
          { error: `"${appName}" has no draft deployed yet.`, code: "missing", trace },
          404,
        )

      const appStub = apps.getByName(perm.record.id)

      const prevVersion = yield* appStub
        .envVersion(preview)
        .pipe(Effect.orElseSucceed(() => undefined))

      if (prevVersion === undefined)
        return json(
          { error: `No draft version found in preview "${preview}".`, code: "missing", trace },
          404,
        )

      const moved = yield* appStub.movedSince(prevVersion)

      if (moved !== undefined) {
        return json(
          {
            ok: false,
            error: `"${appName}" was updated live (${moved.live} by ${moved.by}) since this draft was based on ${moved.anchor ?? "nothing live"}. Update your draft on top of live before saving.`,
            code: "conflict",
            trace,
          },
          409,
        )
      }

      const beforePromote = yield* platformPlugins.hooks.trigger("deploy.before", {
        workspace: workspace.name,
        workspaceId: workspace.id,
        app: appName,
        env: "live",
        by: auth.person.email,
      })

      if (beforePromote.denyReason !== undefined)
        return json({ ok: false, error: beforePromote.denyReason, code: "denied", trace }, 403)

      const allowReach = auth.person.viaToken ? auth.person.level === "all" : true

      const links = yield* linksForSave(
        holder,
        perm.record.id,
        preview,
        auth.person.id,
        auth.person.apps,
      )

      if (links.error !== undefined) return json({ ok: false, error: links.error, trace }, 403)

      const promoted = yield* appStub
        .promote(prevVersion, auth.person.email, trace, allowReach)
        .pipe(
          Effect.map((res) => ({ ok: true as const, ...res })),
          Effect.catchTag("Refused", (e) =>
            Effect.succeed({ ok: false as const, error: e.message }),
          ),
        )

      if (!promoted.ok) return json({ ok: false, error: promoted.error, trace }, 409)

      if (links.apps) yield* holder.publishReach(perm.record.id, links.apps)
      const { description } = yield* appStub.config()

      if (description !== undefined) yield* holder.describe(appName, description)

      yield* appStub.shootNow(appUrl(workspaceOrigin, appName))
      yield* studioHolder.studioClear(auth.person.id, appName)
      yield* studioHolder.studioClearArchived(appName)

      yield* platformPlugins.hooks.fire("deploy.after", {
        workspace: workspace.name,
        workspaceId: workspace.id,
        app: appName,
        version: promoted.version,
        env: "live",
        by: auth.person.email,
      })

      return json({
        ok: true,
        version: promoted.version,
        previous: promoted.previous,
        liveUrl: launchUrl(workspaceOrigin, appName),
        trace,
      })
    }

    if (action === "discard" && request.method === "POST") {
      const levelErr = checkLevel(auth.person, "draft", trace)

      if (levelErr !== undefined) return levelErr

      const csrfErr = yield* checkFormCsrf(auth.person, url, trace)

      if (csrfErr !== undefined) return csrfErr

      let hasLive = false

      if (perm.record !== null) {
        const liveInfo = yield* apps
          .getByName(perm.record.id)
          .panel(false)
          .pipe(Effect.orElseSucceed(() => null))

        hasLive = liveInfo?.live?.version !== undefined && liveInfo.live.version !== null
      }

      if (perm.record === null || !hasLive) {
        return json(
          {
            ok: false,
            error: `"${appName}" has no saved version yet; archive or delete the draft instead.`,
            code: "conflict",
            trace,
          },
          409,
        )
      }

      yield* stub.archive()
      yield* discardStudioPreview(holder, perm.record.id, preview, trace)
      yield* studioHolder.studioClear(auth.person.id, appName)

      return json({
        ok: true,
        discarded: appName,
        liveUrl: launchUrl(workspaceOrigin, appName),
        trace,
      })
    }

    if (action === "archive" && request.method === "POST") {
      const levelErr = checkLevel(auth.person, "draft", trace)

      if (levelErr !== undefined) return levelErr

      const csrfErr = yield* checkFormCsrf(auth.person, url, trace)

      if (csrfErr !== undefined) return csrfErr

      const draftMeta = yield* stub.meta()

      if (draftMeta === null) {
        return json(
          {
            ok: false,
            error: `No Studio draft found for "${appName}".`,
            code: "missing",
            trace,
          },
          404,
        )
      }

      if (perm.record !== null) {
        const liveInfo = yield* apps
          .getByName(perm.record.id)
          .panel(false)
          .pipe(Effect.orElseSucceed(() => null))

        if (liveInfo?.live?.version !== undefined && liveInfo.live.version !== null) {
          return json(
            {
              ok: false,
              error: `"${appName}" is already saved and can't be archived from the draft strip.`,
              code: "conflict",
              trace,
            },
            409,
          )
        }
      }

      yield* stub.stop()
      yield* studioHolder.studioArchive(auth.person.id, appName, preview)

      return json({ ok: true, archived: appName, trace })
    }

    if (action === "restore" && request.method === "POST") {
      const levelErr = checkLevel(auth.person, "draft", trace)

      if (levelErr !== undefined) return levelErr

      const csrfErr = yield* checkFormCsrf(auth.person, url, trace)

      if (csrfErr !== undefined) return csrfErr

      yield* studioHolder.studioRestore(auth.person.id, appName)

      return json({
        ok: true,
        restored: appName,
        url: `/d/${encodeURIComponent(appName)}`,
        trace,
      })
    }

    if (action === "delete" && request.method === "POST") {
      const levelErr = checkLevel(auth.person, "live", trace)

      if (levelErr !== undefined) return levelErr

      const csrfErr = yield* checkFormCsrf(auth.person, url, trace)

      if (csrfErr !== undefined) return csrfErr

      if (perm.record !== null) {
        const liveInfo = yield* apps
          .getByName(perm.record.id)
          .panel(false)
          .pipe(Effect.orElseSucceed(() => null))

        if (liveInfo?.live?.version !== undefined && liveInfo.live.version !== null) {
          return json(
            {
              ok: false,
              error: `"${appName}" is already saved and can't be deleted from Studio drafts.`,
              code: "conflict",
              trace,
            },
            409,
          )
        }
      }

      yield* stub.archive()
      yield* studioHolder.studioClear(auth.person.id, appName)

      if (perm.record !== null) {
        const deleted = yield* holder
          .deleteApp(appName, { email: auth.person.email, name: auth.person.email }, trace, {
            permanent: true,
          })
          .pipe(
            Effect.as({ ok: true as const }),
            Effect.catchTag("Refused", (e) =>
              Effect.succeed({ ok: false as const, error: e.message }),
            ),
          )

        if (!deleted.ok && (yield* holder.app(appName)) !== null) {
          return json({ ok: false, error: deleted.error, code: "denied", trace }, 403)
        }
      }

      return json({ ok: true, deleted: appName, trace })
    }

    return HttpServerResponse.text("Method not allowed.\n", { status: 405 })
  })

  return { routeStudio }
})
