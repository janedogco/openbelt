import { HOLDS_ALL, type Json, type Workspace } from "@openbelt/model"
import { appOfHost, inWorkspace } from "@openbelt/model/hosts"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  AI_CONFIG,
  AiPickerProviderIdSchema,
  AiProviderIdSchema,
  AiScopeSchema,
  aiProviderName,
  type AiScope,
} from "../../../../lib/ai-shared.ts"
import { crossOrigin, htmlOf, json, pathOf, WORKSPACE_PAGE } from "../../../../lib/http.ts"
import { REACH } from "../../../../lib/upstream-egress.ts"
import { cappedBody } from "../../../../objects/app/index.ts"
import WorkspaceDO from "../../../../objects/workspace/index.ts"
import { aiConnectPage as aiConnectHtml } from "../../../../web/pages/index.ts"
import type { AiGatewayDeps, AiGatewayHandle } from "../../../contracts/ai.ts"
import { openAppAiRoute } from "./routes-app.ts"
import { aiWorkspaces } from "./workspace-module.ts"

const ErrorBody = Schema.Struct({ error: Schema.String })

const OpenRouterFinishOk = Schema.Struct({
  scope: AiScopeSchema,
  returnTo: Schema.String,
})

const KeySaveOk = Schema.Struct({
  scope: AiScopeSchema,
  provider: AiPickerProviderIdSchema,
  name: Schema.String,
  label: Schema.NullOr(Schema.String),
})

const ChatgptFinishOk = Schema.Struct({
  email: Schema.NullOr(Schema.String),
  returnTo: Schema.String,
})

const errorFromBody = (body: Readonly<Record<string, Json>>, fallback: string) =>
  Option.match(Schema.decodeUnknownOption(ErrorBody)(body), {
    onNone: () => fallback,
    onSome: (b) => b.error,
  })

const safeAiReturn = (asked: string, workspaceOrigin: string): string => {
  const trimmed = asked.trim()

  if (trimmed === "") return "/_ai/connect"

  if (URL.canParse(trimmed)) {
    const to = new URL(trimmed)
    const ws = new URL(workspaceOrigin)

    if (
      (to.protocol === "http:" || to.protocol === "https:") &&
      inWorkspace(to, ws) &&
      appOfHost(to.host, ws.host) !== undefined
    )
      return to.href
  }

  if (URL.canParse(trimmed, workspaceOrigin)) {
    const to = new URL(trimmed, workspaceOrigin)
    const ws = new URL(workspaceOrigin)

    if ((to.protocol === "http:" || to.protocol === "https:") && to.origin === ws.origin)
      return pathOf(to)
  }

  return "/_ai/connect"
}

export const openAiGateway = Effect.fn("ai.openGateway")(function* (
  deps: AiGatewayDeps,
): Effect.fn.Return<AiGatewayHandle> {
  const workspaces = yield* WorkspaceDO
  const aiConfig = yield* AI_CONFIG.pipe(Effect.orDie)
  const reach = yield* REACH.pipe(Effect.orDie)
  const { viewerOf, formToken, runOperation } = deps

  const routeAppAi = yield* openAppAiRoute(deps, aiConfig, reach)

  const routeSettingsAi = Effect.fn("gateway.aiConnect")(function* (
    workspace: Workspace,
    workspaceOrigin: string,
    url: URL,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const { viewer } = yield* viewerOf(false, url.host)
    const holder = workspaces.getByName(workspace.id)

    const safeReturn = safeAiReturn(url.searchParams.get("return") ?? "", workspaceOrigin)

    const appParam = url.searchParams.get("app") ?? ""
    const notice = url.searchParams.get("notice") ?? ""
    const errParam = url.searchParams.get("error") ?? ""

    const aiPostRefused = Effect.fnUntraced(function* () {
      if (viewer === null)
        return json(
          { error: "Sign in to connect an AI provider.", code: "unauthorized", trace },
          401,
        )

      if (
        crossOrigin(request.headers, url.origin) !== undefined ||
        request.headers["origin"] === undefined
      )
        return json({ error: `Manage AI providers from ${url.host}.`, code: "denied", trace }, 403)

      const expected = yield* formToken(viewer.email, url.host)

      if (request.headers["x-openbelt-form"] !== expected)
        return json({ error: "Reload the page and try again.", code: "denied", trace }, 403)

      return undefined
    })

    const requestedScope = Option.getOrElse(
      Schema.decodeUnknownOption(AiScopeSchema)(url.searchParams.get("scope") ?? "personal"),
      () => "personal" as const,
    )

    if (url.pathname === "/_ai/connect/accounts") {
      if (!viewer) return json({ error: "Sign in first." }, 401)
      let text = ""

      if (request.method === "POST") {
        const denied = yield* aiPostRefused()

        if (denied) return denied
        const read = yield* cappedBody(request, 16384)

        if (read.kind !== "read") return json({ error: "Invalid request." }, 400)
        text = new TextDecoder().decode(read.bytes)
      } else if (request.method !== "GET") return json({ error: "Use GET or POST." }, 405)

      const answer = yield* holder
        .management(
          workspace.name,
          viewer.email,
          "me/ai/accounts",
          request.method,
          text,
          trace,
          workspaceOrigin,
          HOLDS_ALL,
        )
        .pipe(
          Effect.catchTag("Refused", (e) =>
            Effect.succeed({ status: 400, body: { error: e.message } }),
          ),
        )

      return HttpServerResponse.jsonUnsafe(answer.body, {
        status: answer.status,
        headers: { "cache-control": "no-store" },
      })
    }

    if (url.pathname === "/_ai/connect/openrouter/start" && request.method === "POST") {
      const denied = yield* aiPostRefused()

      if (denied !== undefined) return denied

      if (viewer === null)
        return json(
          { error: "Sign in to connect an AI provider.", code: "unauthorized", trace },
          401,
        )

      const started = yield* runOperation(
        workspace,
        viewer,
        requestedScope === "workspace"
          ? "ai_workspace_openrouter_connect"
          : "ai_openrouter_connect",
        { returnTo: safeReturn },
        trace,
        workspaceOrigin,
      ).pipe(
        Effect.catchTag("Refused", (cause) =>
          Effect.succeed({
            status: 401,
            body: { error: cause.message, code: "unauthorized" as const, trace },
          }),
        ),
      )

      if (started.status >= 400) {
        const error = Option.match(Schema.decodeUnknownOption(ErrorBody)(started.body), {
          onNone: () => "Unable to start OpenRouter sign-in.",
          onSome: (b) => b.error,
        })

        return json(
          { error, code: started.status === 403 ? "denied" : "unauthorized", trace },
          started.status,
        )
      }

      const authorizeUrl = Option.getOrElse(
        Schema.decodeUnknownOption(Schema.Struct({ authorizeUrl: Schema.String }))(started.body),
        () => ({ authorizeUrl: "" }),
      ).authorizeUrl

      return HttpServerResponse.jsonUnsafe(
        { authorizeUrl },
        { headers: { "cache-control": "no-store" } },
      )
    }

    const openrouterCbState = /^\/_ai\/connect\/openrouter\/callback\/([A-Za-z0-9_-]{8,128})$/.exec(
      url.pathname,
    )?.[1]

    if (openrouterCbState !== undefined && request.method === "GET") {
      const code = url.searchParams.get("code") ?? ""

      if (code === "") {
        return HttpServerResponse.redirect(
          "/_ai/connect?error=" + encodeURIComponent("Missing OpenRouter authorization code"),
          { status: 302 },
        )
      }

      if (viewer === null) {
        return HttpServerResponse.redirect(
          "/_ai/connect?error=" + encodeURIComponent("Sign in to this workspace first"),
          { status: 302 },
        )
      }

      const finished = yield* holder
        .management(
          workspace.name,
          viewer.email,
          "me/ai/openrouter/finish",
          "POST",
          JSON.stringify({ code, state: openrouterCbState }),
          trace,
          workspaceOrigin,
          HOLDS_ALL,
        )
        .pipe(
          Effect.catchTag("Refused", (cause) =>
            Effect.succeed({
              status: 400,
              body: { error: cause.message, code: "invalid" as const, trace },
            }),
          ),
        )

      if (finished.status >= 400) {
        return HttpServerResponse.redirect(
          "/_ai/connect?error=" +
            encodeURIComponent(
              errorFromBody(finished.body, "Unable to complete OpenRouter sign-in"),
            ),
          { status: 302 },
        )
      }

      const done = Option.getOrElse(
        Schema.decodeUnknownOption(OpenRouterFinishOk)(finished.body),
        () => ({
          scope: "personal" as const,
          returnTo: "/_ai/connect",
        }),
      )

      const back = safeAiReturn(done.returnTo, workspaceOrigin)

      const fallback =
        done.scope === "workspace"
          ? "/_ai/connect?scope=workspace&notice=" + encodeURIComponent("OpenRouter connected")
          : "/_ai/connect?notice=" + encodeURIComponent("OpenRouter connected")

      return HttpServerResponse.redirect(back === "/_ai/connect" ? fallback : back, {
        status: 302,
      })
    }

    if (url.pathname === "/_ai/connect/key" && request.method === "POST") {
      const denied = yield* aiPostRefused()

      if (denied !== undefined) return denied

      if (viewer === null)
        return json(
          { error: "Sign in to connect an AI provider.", code: "unauthorized", trace },
          401,
        )

      const read = yield* cappedBody(request, 8192)

      if (read.kind !== "read")
        return json({ error: "Invalid request payload", code: "invalid", trace }, 400)

      const parsed = Schema.decodeUnknownOption(
        Schema.fromJsonString(
          Schema.Struct({
            scope: Schema.optionalKey(AiScopeSchema),
            provider: AiPickerProviderIdSchema,
            apiKey: Schema.String,
            baseUrl: Schema.optionalKey(Schema.String),
            model: Schema.optionalKey(Schema.String),
          }),
        ),
      )(new TextDecoder().decode(read.bytes))

      if (Option.isNone(parsed)) {
        return json(
          { error: "Choose a provider and enter your API key", code: "invalid", trace },
          400,
        )
      }

      const body = parsed.value
      const scope: AiScope = body.scope ?? "personal"
      const keyRoute = `${scope === "workspace" ? "workspace" : "me"}/ai/key/${encodeURIComponent(body.provider)}`

      const saved = yield* holder
        .management(
          workspace.name,
          viewer.email,
          keyRoute,
          "POST",
          JSON.stringify({
            apiKey: body.apiKey,
            baseUrl: body.baseUrl,
            model: body.model,
            target: url.searchParams.get("account") ?? "",
          }),
          trace,
          workspaceOrigin,
          HOLDS_ALL,
        )
        .pipe(
          Effect.catchTag("Refused", (cause) =>
            Effect.succeed({
              status: 400,
              body: { error: cause.message, code: "invalid" as const, trace },
            }),
          ),
        )

      if (saved.status >= 400) {
        return json(
          { error: errorFromBody(saved.body, "Unable to save AI key"), code: "invalid", trace },
          400,
        )
      }

      const ok = Option.getOrElse(Schema.decodeUnknownOption(KeySaveOk)(saved.body), () => ({
        scope,
        provider: body.provider,
        name: aiProviderName(body.provider),
        label: null,
      }))

      return HttpServerResponse.jsonUnsafe(
        {
          ok: true,
          scope: ok.scope,
          provider: ok.provider,
          name: ok.name,
          label: ok.label,
        },
        { headers: { "cache-control": "no-store" } },
      )
    }

    if (url.pathname === "/_ai/connect/start" && request.method === "POST") {
      if (aiConfig.chatgpt !== "on")
        return json(
          { error: "Sign in with ChatGPT is disabled on this server", code: "missing", trace },
          404,
        )

      const denied = yield* aiPostRefused()

      if (denied !== undefined) return denied

      if (viewer === null)
        return json(
          { error: "Sign in to connect an AI provider.", code: "unauthorized", trace },
          401,
        )

      const loopback =
        url.hostname === "localhost" || url.hostname === "127.0.0.1"
          ? `${url.protocol}//127.0.0.1${url.port ? `:${url.port}` : ""}/_ai/connect/callback`
          : "http://127.0.0.1:1455/auth/callback"

      const started = yield* holder
        .management(
          workspace.name,
          viewer.email,
          "me/ai/chatgpt/start",
          "POST",
          JSON.stringify({ redirectUri: loopback, returnTo: safeReturn }),
          trace,
          workspaceOrigin,
          HOLDS_ALL,
        )
        .pipe(
          Effect.catchTag("Refused", (cause) =>
            Effect.succeed({
              status: 401,
              body: { error: cause.message, code: "unauthorized" as const, trace },
            }),
          ),
        )

      if (started.status >= 400) {
        return json(
          {
            error: errorFromBody(started.body, "Unable to start ChatGPT sign-in"),
            code: "unauthorized",
            trace,
          },
          401,
        )
      }

      const authorizeUrl = Option.getOrElse(
        Schema.decodeUnknownOption(Schema.Struct({ authorizeUrl: Schema.String }))(started.body),
        () => ({ authorizeUrl: "" }),
      ).authorizeUrl

      return HttpServerResponse.jsonUnsafe(
        { authorizeUrl, loopback },
        { headers: { "cache-control": "no-store" } },
      )
    }

    if (url.pathname === "/_ai/connect/callback" && request.method === "GET") {
      if (aiConfig.chatgpt !== "on")
        return json(
          { error: "Sign in with ChatGPT is disabled on this server", code: "missing", trace },
          404,
        )

      const code = url.searchParams.get("code") ?? ""
      const state = url.searchParams.get("state") ?? ""
      const clientId = url.searchParams.get("client_id")

      if (code === "" || state === "") {
        return HttpServerResponse.redirect(
          "/_ai/connect?error=" + encodeURIComponent("Missing code or state"),
          {
            status: 302,
          },
        )
      }

      if (viewer === null) {
        return HttpServerResponse.redirect(
          "/_ai/connect?error=" + encodeURIComponent("Sign in to this workspace first"),
          { status: 302 },
        )
      }

      const finished = yield* holder
        .management(
          workspace.name,
          viewer.email,
          "me/ai/chatgpt/finish",
          "POST",
          JSON.stringify({ code, state, clientId }),
          trace,
          workspaceOrigin,
          HOLDS_ALL,
        )
        .pipe(
          Effect.catchTag("Refused", (cause) =>
            Effect.succeed({
              status: 400,
              body: { error: cause.message, code: "invalid" as const, trace },
            }),
          ),
        )

      if (finished.status >= 400) {
        return HttpServerResponse.redirect(
          "/_ai/connect?error=" +
            encodeURIComponent(errorFromBody(finished.body, "Unable to finish ChatGPT sign-in")),
          {
            status: 302,
          },
        )
      }

      const done = Option.getOrElse(
        Schema.decodeUnknownOption(ChatgptFinishOk)(finished.body),
        () => ({
          email: null,
          returnTo: "/_ai/connect",
        }),
      )

      const back = safeAiReturn(done.returnTo, workspaceOrigin)

      return HttpServerResponse.redirect(
        back === "/_ai/connect"
          ? "/_ai/connect?notice=" + encodeURIComponent("ChatGPT connected")
          : back,
        { status: 302 },
      )
    }

    if (url.pathname === "/_ai/connect/finish" && request.method === "POST") {
      if (aiConfig.chatgpt !== "on")
        return json(
          { error: "Sign in with ChatGPT is disabled on this server", code: "missing", trace },
          404,
        )

      const denied = yield* aiPostRefused()

      if (denied !== undefined) return denied

      if (viewer === null)
        return json(
          { error: "Sign in to connect an AI provider.", code: "unauthorized", trace },
          401,
        )

      const read = yield* cappedBody(request, 8192)

      if (read.kind !== "read")
        return json({ error: "Invalid callback payload", code: "invalid", trace }, 400)

      const parsed = Schema.decodeUnknownOption(
        Schema.fromJsonString(Schema.Struct({ callbackUrl: Schema.String })),
      )(new TextDecoder().decode(read.bytes))

      if (Option.isNone(parsed) || !URL.canParse(parsed.value.callbackUrl.trim())) {
        return json(
          {
            error: "Paste the full redirect URL from your browser address bar",
            code: "invalid",
            trace,
          },
          400,
        )
      }

      const cb = new URL(parsed.value.callbackUrl.trim())
      const code = cb.searchParams.get("code") ?? ""
      const state = cb.searchParams.get("state") ?? ""
      const clientId = cb.searchParams.get("client_id")

      if (code === "" || state === "") {
        return json({ error: "Callback URL is missing code or state", code: "invalid", trace }, 400)
      }

      const finished = yield* holder
        .management(
          workspace.name,
          viewer.email,
          "me/ai/chatgpt/finish",
          "POST",
          JSON.stringify({ code, state, clientId }),
          trace,
          workspaceOrigin,
          HOLDS_ALL,
        )
        .pipe(
          Effect.catchTag("Refused", (cause) =>
            Effect.succeed({
              status: 400,
              body: { error: cause.message, code: "invalid" as const, trace },
            }),
          ),
        )

      if (finished.status >= 400) {
        return json(
          {
            error: errorFromBody(finished.body, "Unable to finish ChatGPT sign-in"),
            code: "invalid",
            trace,
          },
          400,
        )
      }

      const done = Option.getOrElse(
        Schema.decodeUnknownOption(ChatgptFinishOk)(finished.body),
        () => ({
          email: null,
          returnTo: "/_ai/connect",
        }),
      )

      return HttpServerResponse.jsonUnsafe(
        {
          ok: true,
          email: done.email,
          returnTo: safeAiReturn(done.returnTo, workspaceOrigin),
        },
        { headers: { "cache-control": "no-store" } },
      )
    }

    if (url.pathname === "/_ai/connect/disconnect" && request.method === "POST") {
      const denied = yield* aiPostRefused()

      if (denied !== undefined) return denied

      if (viewer === null)
        return json(
          { error: "Sign in to connect an AI provider.", code: "unauthorized", trace },
          401,
        )

      const read = yield* cappedBody(request, 1024)
      let scope: AiScope = "personal"

      if (read.kind === "read" && read.bytes.length > 0) {
        const parsed = Schema.decodeUnknownOption(
          Schema.fromJsonString(Schema.Struct({ scope: Schema.optionalKey(AiScopeSchema) })),
        )(new TextDecoder().decode(read.bytes))

        if (Option.isSome(parsed) && parsed.value.scope !== undefined) scope = parsed.value.scope
      }

      const disconnected = yield* runOperation(
        workspace,
        viewer,
        scope === "workspace" ? "ai_workspace_disconnect" : "ai_disconnect",
        {},
        trace,
        url.origin,
      ).pipe(
        Effect.catchTag("Refused", (cause) =>
          Effect.succeed({
            status: 403,
            body: { error: cause.message, code: "denied" as const, trace },
          }),
        ),
      )

      if (disconnected.status >= 400) {
        const error = Option.match(Schema.decodeUnknownOption(ErrorBody)(disconnected.body), {
          onNone: () => "Unable to disconnect AI provider.",
          onSome: (b) => b.error,
        })

        return json({ error, code: "denied", trace }, disconnected.status)
      }

      return HttpServerResponse.jsonUnsafe(
        { ok: true },
        { headers: { "cache-control": "no-store" } },
      )
    }

    const info = yield* aiWorkspaces.getByName(workspace.id).aiConnectInfo(viewer)
    const token = viewer === null ? "" : yield* formToken(viewer.email, url.host)

    const effectiveScope: AiScope =
      requestedScope === "workspace" && info.ok && info.admin ? "workspace" : "personal"

    const initialProvider = Option.getOrNull(
      Schema.decodeUnknownOption(AiProviderIdSchema)(url.searchParams.get("provider") ?? ""),
    )

    return htmlOf(
      aiConnectHtml(workspace.name, {
        ok: info.ok,
        person: info.ok ? info.person : null,
        admin: info.ok ? info.admin : false,
        scope: effectiveScope,
        chatgptEnabled: info.ok ? info.chatgptEnabled : aiConfig.chatgpt === "on",
        personal: info.ok ? info.personal : null,
        workspace: info.ok ? info.workspace : null,
        apiKeyConfigured: info.ok ? info.apiKeyConfigured : false,
        initialProvider,
        changing: url.searchParams.get("change") === "1",
        app: appParam,
        returnTo: safeReturn,
        formToken: token,
        notice,
        error: errParam,
      }),
      { status: 200, headers: WORKSPACE_PAGE },
    )
  })

  return { routeSettingsAi, routeAppAi }
})
