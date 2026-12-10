// Studio gateway routes: /build and /_studio/* (build, view, say, stop, save, ws, debug).
// Accepts either a signed-in workspace browser session (with same-origin + form token on POSTs)
// or a workspace Bearer API token (`Authorization: Bearer ...`) so CLI tools can drive every step.
import { isSlug, type Workspace } from "@openbelt/model"
import { appOrigin, appUrl, frameUrl } from "@openbelt/model/hosts"
import { DEVICE_ID } from "../../../auth/devices.ts"
import { GATEWAY_HEADERS } from "../../../auth/session.ts"
import { crossOrigin, json } from "../../../lib/http.ts"
import { agentActorId, studioPreviewOf } from "../../../lib/studio.ts"
import AppDO, { cappedBody } from "../../../objects/app/index.ts"
import AgentDO from "./agent/agent.ts"
import WorkspaceDO from "../../../objects/workspace/index.ts"
import type { StudioGatewayDeps, StudioGatewayHandle } from "../../contracts/studio.ts"
import { platformPlugins } from "../../kernel/index.ts"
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
    text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(8000)),
    requestId: Schema.optionalKey(Schema.String),
    busy: Schema.optionalKey(Schema.Literals(["steer", "queue"])),
    form: Schema.optionalKey(Schema.String),
  }),
)

const decodeRunnerTicketReq = Schema.decodeUnknownOption(Schema.Struct({ device: Schema.String }))

const RUNNER_INTERNAL_HEADERS = [
  ...GATEWAY_HEADERS,
  "x-openbelt-runner-person",
  "x-openbelt-runner-email",
  "x-openbelt-runner-device",
] as const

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

    if (path === "/_studio/runner" && request.method === "GET") {
      const auth = yield* authMember(workspace, url, trace)

      if (!auth.ok) return auth.response

      const runner = yield* studioWorkspaces
        .getByName(workspace.id)
        .studioRunnerStatus(auth.person.id)

      return json({ ...runner, trace })
    }

    const match =
      /^\/_studio\/([^/]+)(?:\/(say|stop|save|discard|archive|restore|delete|ws|ws-ticket|debug))?$/.exec(
        path,
      )

    if (match === null) return undefined

    const appName = decodeURIComponent(match[1] ?? "")
    const action = match[2]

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
      const [view, aiResolved, archived, runner] = yield* Effect.all(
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
          studioHolder.studioRunnerStatus(auth.person.id),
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
      const hasDraft = draftVersion !== null && draftVersion !== liveVersion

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
        liveUrl: frameUrl(workspaceOrigin, appName),
        aiConnected: aiResolved.ok || runner.connected,
        connectUrl: aiResolved.connectUrl,
        runner: runner.connected
          ? {
              deviceId: runner.deviceId,
              deviceName: runner.deviceName,
              defaultProvider: runner.defaultProvider,
            }
          : null,
        trace,
      })
    }

    if (action === "debug" && request.method === "GET") {
      const [dbg, aiResolved, runner] = yield* Effect.all(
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
          studioHolder.studioRunnerStatus(auth.person.id),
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
        runner,
        agent: dbg,
        trace,
      })
    }

    if (action === "say" && request.method === "POST") {
      const levelErr = checkLevel(auth.person, "draft", trace)

      if (levelErr !== undefined) return levelErr

      const body = yield* cappedBody(request, 16_384)

      if (body.kind !== "read")
        return json({ error: "Message is too large.", code: "invalid", trace }, 400)

      const parsed = Schema.decodeUnknownOption(SayBody)(new TextDecoder().decode(body.bytes))

      if (Option.isNone(parsed))
        return json({ error: 'Send {"text": "..."}.', code: "invalid", trace }, 400)

      const csrfErr = yield* checkCsrf(auth.person, url, parsed.value.form, trace)

      if (csrfErr !== undefined) return csrfErr

      const requestId =
        parsed.value.requestId ?? `say-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

      const said = yield* stub
        .say(
          {
            workspace: { id: workspace.id, name: workspace.name },
            app: appName,
            person: { id: auth.person.id, email: auth.person.email },
            origin: workspaceOrigin,
          },
          parsed.value.text,
          requestId,
          parsed.value.busy ?? "queue",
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

      const promoted = yield* appStub
        .promote(prevVersion, auth.person.email, trace, allowReach)
        .pipe(
          Effect.map((res) => ({ ok: true as const, ...res })),
          Effect.catchTag("Refused", (e) =>
            Effect.succeed({ ok: false as const, error: e.message }),
          ),
        )

      if (!promoted.ok) return json({ ok: false, error: promoted.error, trace }, 409)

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
        liveUrl: frameUrl(workspaceOrigin, appName),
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
      yield* holder.leaveEnv(preview, perm.record.id, "discarded in Studio", trace)
      yield* studioHolder.studioClear(auth.person.id, appName)

      return json({
        ok: true,
        discarded: appName,
        liveUrl: frameUrl(workspaceOrigin, appName),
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
          .deleteApp(appName, { email: auth.person.email, name: auth.person.email }, trace)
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

  const desktopStudioRunnerTicket = Effect.fn("gateway.desktopStudioRunnerTicket")(function* (
    workspace: Workspace,
    url: URL,
    trace: string,
  ) {
    const request = yield* HttpServerRequest

    if (request.headers["x-openbelt-desktop"] !== "1")
      return json({ error: "Only OpenBelt Desktop calls this.", trace }, 403)

    const who = yield* deps.viewerOf(false, url.host)

    if (who.viewer === null)
      return json(
        { error: "Sign in to connect Desktop Studio runner.", code: "signed_out", trace },
        401,
      )

    const holder = workspaces.getByName(workspace.id)
    const admission = yield* holder.admit(who.viewer)

    if (admission.kind !== "member")
      return json({ error: "Only workspace members can connect a Studio runner.", trace }, 403)

    const body = yield* request.json.pipe(Effect.orElseSucceed(() => null))
    const parsed = decodeRunnerTicketReq(body)

    if (Option.isNone(parsed) || !DEVICE_ID.test(parsed.value.device))
      return json({ error: "Send { device }.", trace }, 400)

    const issued = yield* studioWorkspaces
      .getByName(workspace.id)
      .studioRunnerTicketMake(admission.person.id, admission.person.email, parsed.value.device)

    const wsProto = url.protocol === "https:" ? "wss:" : "ws:"

    return HttpServerResponse.jsonUnsafe(
      {
        ok: true,
        ticket: issued.ticket,
        wsUrl: `${wsProto}//${url.host}/_desktop/studio-runner/ws?ticket=${encodeURIComponent(issued.ticket)}`,
        expiresInSeconds: issued.expiresInSeconds,
        personId: admission.person.id,
        email: admission.person.email,
        trace,
      },
      { headers: { "cache-control": "no-store" } },
    )
  })

  const desktopStudioRunnerWs = Effect.fn("gateway.desktopStudioRunnerWs")(function* (
    workspace: Workspace,
    url: URL,
    trace: string,
  ) {
    const request = yield* HttpServerRequest

    if ((request.headers["upgrade"] ?? "").toLowerCase() !== "websocket") {
      return HttpServerResponse.text("Upgrade Required.\n", {
        status: 426,
        headers: { upgrade: "websocket" },
      })
    }

    const ticket = (url.searchParams.get("ticket") ?? "").trim()

    if (ticket === "") return json({ error: "Missing runner ticket.", code: "denied", trace }, 401)

    const holder = workspaces.getByName(workspace.id)

    const redeemed = yield* studioWorkspaces
      .getByName(workspace.id)
      .studioRunnerTicketRedeem(ticket)

    if (redeemed === null)
      return json({ error: "Runner ticket expired or invalid.", code: "denied", trace }, 401)

    const cleanHeaders = Headers.removeMany(request.headers, RUNNER_INTERNAL_HEADERS)

    const forwarded = Headers.merge(
      cleanHeaders,
      Headers.fromInput({
        "x-openbelt-runner-person": redeemed.personId,
        "x-openbelt-runner-email": redeemed.email,
        "x-openbelt-runner-device": redeemed.deviceId,
      }),
    )

    return yield* holder.fetch(request.modify({ headers: forwarded }))
  })

  const routeDesktopRunner = Effect.fn("studio.routeDesktopRunner")(function* (
    workspace: Workspace,
    url: URL,
    path: string,
    trace: string,
  ) {
    const request = yield* HttpServerRequest

    if (path === "/_desktop/studio-runner/ticket" && request.method === "POST")
      return yield* desktopStudioRunnerTicket(workspace, url, trace)

    if (path === "/_desktop/studio-runner/ws" && request.method === "GET")
      return yield* desktopStudioRunnerWs(workspace, url, trace)

    return undefined
  })

  return { routeStudio, routeDesktopRunner }
})
