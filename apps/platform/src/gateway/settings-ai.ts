import { cappedBody } from "../objects/app/index.ts"
import {
  AiPickerProviderIdSchema,
  AiProviderIdSchema,
  AiScopeSchema,
  aiProviderName,
  type AiScope,
} from "../ai/providers.ts"
import { crossOrigin, htmlOf, json, WORKSPACE_PAGE } from "../lib/http.ts"
import { type Workspace } from "@openbelt/model"
import { aiConnectPage as aiConnectHtml } from "../web/pages/index.ts"
import { type GatewayContext, safeAiReturn } from "./context.ts"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

const ErrorBody = Schema.Struct({ error: Schema.String })

export const openGatewaySettingsAi = (ctx: GatewayContext) => {
  const { workspaces, aiConfig, session, viewerOf } = ctx

  const aiConnectPage = Effect.fn("gateway.aiConnect")(function* (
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

      const expected = yield* session.formToken(viewer.email, url.host)

      if (request.headers["x-openbelt-form"] !== expected)
        return json({ error: "Reload the page and try again.", code: "denied", trace }, 403)

      return undefined
    })

    const requestedScope = Option.getOrElse(
      Schema.decodeUnknownOption(AiScopeSchema)(url.searchParams.get("scope") ?? "personal"),
      () => "personal" as const,
    )

    if (url.pathname === "/_ai/connect/openrouter/start" && request.method === "POST") {
      const denied = yield* aiPostRefused()

      if (denied !== undefined) return denied

      if (viewer === null)
        return json(
          { error: "Sign in to connect an AI provider.", code: "unauthorized", trace },
          401,
        )

      const started = yield* ctx
        .runOperation(
          workspace,
          viewer,
          requestedScope === "workspace"
            ? "ai_workspace_openrouter_connect"
            : "ai_openrouter_connect",
          { returnTo: safeReturn },
          trace,
          workspaceOrigin,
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

      const finished = yield* holder.aiOpenRouterFinish(viewer, {
        code,
        state: openrouterCbState,
      })

      if (!finished.ok) {
        return HttpServerResponse.redirect(
          "/_ai/connect?error=" + encodeURIComponent(finished.error),
          { status: 302 },
        )
      }

      const back = safeAiReturn(finished.returnTo, workspaceOrigin)

      const fallback =
        finished.scope === "workspace"
          ? "/_ai/connect?scope=workspace&notice=" + encodeURIComponent("OpenRouter connected")
          : "/_ai/connect?notice=" + encodeURIComponent("OpenRouter connected")

      return HttpServerResponse.redirect(back === "/_ai/connect" ? fallback : back, {
        status: 302,
      })
    }

    if (url.pathname === "/_ai/connect/key" && request.method === "POST") {
      const denied = yield* aiPostRefused()

      if (denied !== undefined) return denied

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

      const saved = yield* holder.aiKeySave(viewer, {
        scope,
        provider: body.provider,
        apiKey: body.apiKey,
        baseUrl: body.baseUrl,
        model: body.model,
      })

      if (!saved.ok) return json({ error: saved.error, code: "invalid", trace }, 400)

      return HttpServerResponse.jsonUnsafe(
        {
          ok: true,
          scope: saved.scope,
          provider: saved.provider,
          name: aiProviderName(saved.provider),
          label: saved.label,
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

      const loopback =
        url.hostname === "localhost" || url.hostname === "127.0.0.1"
          ? `${url.protocol}//127.0.0.1${url.port ? `:${url.port}` : ""}/_ai/connect/callback`
          : "http://127.0.0.1:1455/auth/callback"

      const started = yield* holder.aiSiwcStart(viewer, loopback, safeReturn)

      if (!started.ok) return json({ error: started.error, code: "unauthorized", trace }, 401)

      return HttpServerResponse.jsonUnsafe(
        { authorizeUrl: started.authorizeUrl, loopback },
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

      const finished = yield* holder.aiSiwcFinish(viewer, { code, state, clientId })

      if (!finished.ok) {
        return HttpServerResponse.redirect(
          "/_ai/connect?error=" + encodeURIComponent(finished.error),
          {
            status: 302,
          },
        )
      }

      const back = safeAiReturn(finished.returnTo, workspaceOrigin)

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

      const finished = yield* holder.aiSiwcFinish(viewer, { code, state, clientId })

      if (!finished.ok) return json({ error: finished.error, code: "invalid", trace }, 400)

      return HttpServerResponse.jsonUnsafe(
        {
          ok: true,
          email: finished.email,
          returnTo: safeAiReturn(finished.returnTo, workspaceOrigin),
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

      const disconnected = yield* ctx
        .runOperation(
          workspace,
          viewer,
          scope === "workspace" ? "ai_workspace_disconnect" : "ai_disconnect",
          {},
          trace,
          url.origin,
        )
        .pipe(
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

    const info = yield* holder.aiConnectInfo(viewer)
    const formToken = viewer === null ? "" : yield* session.formToken(viewer.email, url.host)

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
        formToken,
        notice,
        error: errParam,
      }),
      { status: 200, headers: WORKSPACE_PAGE },
    )
  })

  return { aiConnectPage }
}
