import { faviconResponse } from "../web/ui/favicon.ts"
import { fontsResponse } from "../web/ui/fonts.ts"
import {
  appDisplayName,
  appIconPng,
  appIconVersion,
  appInstallPage,
  appManifestJson,
  type AppPwaInfo,
} from "../web/frame/app-pwa.ts"
import { EDGE_SECONDS, edgeKept } from "../lib/cdn.ts"
import { colorOfName } from "../lib/colors.ts"
import { fileUrlValid, uploadLinkOf } from "../lib/files.ts"
import { publicFrame } from "../web/frame/index.ts"
import { APP_SEPARATOR, appOrigin, frameUrl, isPagePath } from "@openbelt/model/hosts"
import { htmlOf, json, WORKSPACE_PAGE } from "../lib/http.ts"
import { isSlug, privateApp, type Workspace, type WorkspaceId } from "@openbelt/model"
import {
  ADDRESS_HEADER,
  asksFramed,
  type Audience,
  FRAMED_HEADER,
  publicLabel,
  publicNameOf,
} from "../lib/public.ts"
import * as Runtime from "@openbelt/runtime"
import { SDK_JS, SDK_VERSION } from "../web/frame/sdk.ts"
import { refusedPage } from "../web/pages/index.ts"
import {
  decodeWorkspaceName,
  type GatewayContext,
  LINK_PREVIEWER,
  outsideFrame,
} from "./context.ts"
import * as Effect from "effect/Effect"
import * as Headers from "effect/http/Headers"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Match from "effect/Match"
import * as Option from "effect/Option"

/** What the public host forwards to a published app: its data, functions, HTTP routes, socket and aggregates (each then judged by the app). */
const PUBLIC_ROUTE =
  /^_(db\/[^/]+(\/[^/]+)?|fn\/[^/]+|http\/[^/]+(\/.*)?|ws|webmcp|aggregates\/[^/]+)$/

type AppHostOps = {
  readonly forward: (
    id: string,
    path: string,
    said: Headers.Headers,
    audience: Audience,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, never, HttpServerRequest>
  readonly download: (
    key: string,
    id: string,
    appId: string,
    trace: string,
    maxAge?: number,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, never, HttpServerRequest>
  readonly files: (
    workspaceId: WorkspaceId,
    appId: string,
    appName: string,
    caller: string,
    id: string | undefined,
    env: string,
    author: string,
    trace: string,
    link?: { readonly id: string; readonly count: number },
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, never, HttpServerRequest>
}

export const openGatewayAppPublic = (ctx: GatewayContext, ops: AppHostOps) => {
  const {
    apps,
    workspaces,
    apex,
    host,
    baseHost,
    secretsKey,
    publicHost,
    session,
    names,
    embeddingOf,
    publicAppOf,
    workspaceExists,
    viewerOf,
    admit,
  } = ctx

  const { forward, download, files } = ops

  /**
   * A name under the public host, <app>--<workspace>.<public host>: a published app, for anyone, who is nobody whatever the request
   * carries (no cookie, session or front door's Tailscale-User-* is read here, and none is set). Only the app's files and what its
   * openbelt.json "public" names (the app's object judges those); every OpenBelt page, another app, a preview, uploads and the
   * browser's log are a 404, as is an app that isn't published, a trial nobody has claimed, and any other name.
   */
  const publicRoute = Effect.fn("gateway.publicRoute")(function* (
    url: URL,
    trace: string,
    address: string | undefined,
  ) {
    const request = yield* HttpServerRequest
    const path = url.pathname
    const below = path.slice(1)
    const port = url.port === "" ? "" : `:${url.port}`

    // The bar's ask for the page it frames (public.ts FRAMED_QUERY): the page itself whoever asks, so the edge may keep it (cdn.ts).
    const framed =
      request.method === "GET" &&
      asksFramed(url.search) &&
      !below.startsWith("_") &&
      !below.startsWith("/") &&
      isPagePath(path)

    const notFound = HttpServerResponse.text("Not found.\n", {
      status: 404,
      headers: framed ? { "cache-control": "no-store" } : {},
    })

    const named =
      url.hostname === publicHost
        ? undefined
        : publicNameOf(url.hostname.slice(0, -publicHost.length - 1))

    const asked =
      named === undefined ? undefined : Option.getOrUndefined(decodeWorkspaceName(named.workspace))

    if (named === undefined || asked === undefined || !isSlug(named.app)) return notFound

    const workspace = yield* names.named(asked)

    if (!(yield* workspaceExists(workspace))) return notFound

    const record = yield* publicAppOf(workspace.id, named.app)

    if (record === null) return notFound

    yield* Runtime.aboutRequest({
      workspace: workspace.id,
      "workspace.name": workspace.name,
      app: named.app,
    })

    const workspaceOrigin = `${url.protocol}//${workspace.name}.${host}${port}`

    const answered = Effect.fnUntraced(function* (response: HttpServerResponse.HttpServerResponse) {
      const embedding = yield* embeddingOf(workspace.id).pipe(
        Effect.orElseSucceed((): ReadonlyArray<string> => []),
      )

      const ancestors = [
        "'self'",
        workspaceOrigin,
        ...embedding
          .filter((app) => app !== named.app)
          .map((app) => appOrigin(workspaceOrigin, app)),
      ].join(" ")

      const kept = HttpServerResponse.removeHeader(
        HttpServerResponse.setHeader(response, "x-openbelt-app", named.app),
        "set-cookie",
      )

      return kept.headers["content-security-policy"] === undefined
        ? HttpServerResponse.setHeader(
            kept,
            "content-security-policy",
            `frame-ancestors ${ancestors}`,
          )
        : kept
    })

    // A renamed workspace's old public names: a page moves to the app's public name now (never cached: a rename back would loop), only
    // while the app is published; its data and socket answer as the same workspace, as on the workspace host.
    if (
      workspace.name !== asked &&
      (request.method === "GET" || request.method === "HEAD") &&
      (request.headers["accept"] ?? "").includes("text/html")
    ) {
      if (!(yield* apps.getByName(record.id).published())) return notFound

      const moved = new URL(url)

      moved.hostname = `${publicLabel(named.app, workspace.name)}.${publicHost}`

      return HttpServerResponse.redirect(moved.href, {
        status: 308,
        headers: { "cache-control": "no-store" },
      })
    }

    if (path === "/sdk.js")
      return yield* answered(
        HttpServerResponse.text(
          SDK_JS.replace("__WORKSPACE_HOST__", () =>
            JSON.stringify(url.host.slice(named.app.length + APP_SEPARATOR.length)),
          ),
          {
            contentType: "text/javascript; charset=utf-8",
            // Kept at the edge like the app's files (cdn.ts): after a platform deploy the edge's copy is at most EDGE_SECONDS old.
            headers: {
              "cache-control": "no-cache",
              "cdn-cache-control": `public, max-age=${EDGE_SECONDS}`,
              etag: `"${SDK_VERSION}"`,
            },
          },
        ),
      )

    const favicon = faviconResponse(path, url.searchParams.get("v"))

    if (favicon !== null) return favicon

    if (request.method === "GET" || request.method === "HEAD") {
      const font = fontsResponse(path, url.searchParams.get("v"))

      if (font !== null) return font
    }

    // An app whose openbelt.json has "public": { "files": true } shows its live files there too, read only: a public page can
    // show what its people upload. A preview's files, and any app that doesn't say so, stay a 404.
    const publicFile = /^\/a\/([^/]+)\/_files\/([A-Za-z0-9-]+)$/.exec(path)

    if (
      publicFile !== null &&
      publicFile[1] === named.app &&
      (request.method === "GET" || request.method === "HEAD")
    ) {
      const fileId = publicFile[2] ?? ""
      const app = apps.getByName(record.id)

      if (!(yield* app.filesPublic()) || (yield* app.fileEnv(fileId)) !== "") return notFound

      return yield* answered(
        yield* download(`${workspace.id}/${record.id}/${fileId}`, fileId, record.id, trace),
      )
    }

    if (path === "/_me")
      return HttpServerResponse.jsonUnsafe(null, { headers: { "cache-control": "no-store" } })

    if (path === "/_health") return json({ ok: true, sdk: SDK_VERSION })

    let said = Headers.fromInput({ "x-openbelt-trace": trace, "x-openbelt-caller": named.app })

    if (
      request.headers["x-openbelt-readonly"] === "1" ||
      (request.headers["user-agent"] ?? "").includes("OpenBeltCheckRO/")
    )
      said = Headers.set(said, "x-openbelt-readonly", "1")

    // A link previewer (iMessage, Slack, X, ...) gets the app's link preview (cards.ts) instead of its page, which it would never run:
    // the app's own card, since a published app is anyone's here.
    if (
      (request.method === "GET" || request.method === "HEAD") &&
      (path === "/_og.png" ||
        (!framed &&
          !path.startsWith("/_") &&
          LINK_PREVIEWER.test(request.headers["user-agent"] ?? "")))
    )
      return yield* answered(
        yield* forward(record.id, path === "/_og.png" ? "_og.png" : "_og", said, "public"),
      )

    if (
      below === "a" ||
      below.startsWith("a/") ||
      (below.startsWith("_") && !PUBLIC_ROUTE.test(below))
    )
      return notFound

    // A person's browser opening one of the app's pages gets it under the OpenBelt bar (frame.ts publicFrame), unless the app's
    // "public" turns the bar off; the app counts the visit as it says so (AppDO.publicPage). The frame's own request (Sec-Fetch-Dest:
    // iframe), a page the app opens itself (same-origin), curl, an agent's fetch, link previews, OpenBelt's routes, a path that
    // isn't a page and one starting "//" (which a browser reads as another host) get the answer itself.
    if (
      !framed &&
      request.method === "GET" &&
      request.headers["sec-fetch-dest"] === "document" &&
      request.headers["sec-fetch-site"] !== "same-origin" &&
      !below.startsWith("_") &&
      !below.startsWith("/") &&
      isPagePath(path) &&
      (yield* apps
        .getByName(record.id)
        .publicPage(
          below,
          address,
          request.headers["user-agent"] ?? "",
          request.headers["referer"],
          url.host,
        ))
    )
      return yield* answered(
        htmlOf(
          publicFrame(
            record.title ?? named.app,
            `${url.protocol}//${baseHost}${port}/`,
            `${url.protocol}//${baseHost}${port}/remix?from=${encodeURIComponent(publicLabel(named.app, workspace.name))}`,
          ),
          { headers: { "cache-control": "no-store", vary: "sec-fetch-dest" } },
        ),
      )

    const told = address === undefined ? said : Headers.set(said, ADDRESS_HEADER, address)

    const response = yield* forward(
      record.id,
      below,
      framed ? Headers.set(told, FRAMED_HEADER, "1") : told,
      "public",
    )

    // A CDN in front keeps the app's files and its framed page a minute (cdn.ts), and its going live purges them; browsers still
    // ask each time. A framed ask the edge may not keep (no such page) says so, whatever the CDN keeps by default.
    return yield* answered(
      edgeKept(request.method, below, response, framed)
        ? HttpServerResponse.setHeader(
            framed ? HttpServerResponse.removeHeader(response, "vary") : response,
            "cdn-cache-control",
            `public, max-age=${EDGE_SECONDS}`,
          )
        : framed
          ? HttpServerResponse.setHeader(response, "cache-control", "no-store")
          : response,
    )
  })

  const signedFileRoute = Effect.fnUntraced(function* (
    workspace: Workspace,
    own: string,
    fileId: string,
    url: URL,
    trace: string,
  ) {
    const record = yield* workspaces.getByName(workspace.id).app(own)
    const key = `${workspace.id}/${record?.id ?? ""}/${fileId}`
    const expires = url.searchParams.get("expires")

    if (record === null || !fileUrlValid(secretsKey, key, expires, url.searchParams.get("sig")))
      return json(
        {
          error: "this file link is wrong or has expired: the app makes a new one (ctx.files.url)",
          code: "denied",
          trace,
        },
        403,
      )

    return yield* download(
      key,
      fileId,
      record.id,
      trace,
      Number(expires) - Math.floor(Date.now() / 1000),
    )
  })

  const signedUploadRoute = Effect.fnUntraced(function* (
    workspace: Workspace,
    own: string,
    url: URL,
    trace: string,
  ) {
    const record = yield* workspaces.getByName(workspace.id).app(own)

    const link =
      record === null
        ? undefined
        : uploadLinkOf(secretsKey, `${workspace.id}/${record.id}`, url.searchParams)

    if (record === null || link === undefined)
      return json(
        {
          error:
            "this upload link is wrong or has expired (each works 10 minutes): ask for a new one with file_upload_url",
          code: "denied",
          trace,
        },
        403,
      )

    const request = yield* HttpServerRequest
    const who = yield* viewerOf(link.env !== "", url.host)

    if (who.readonly || request.headers["x-openbelt-readonly"] === "1") {
      return json(
        {
          error:
            "check_app is read-only (readonly: true): this upload was blocked and nothing was saved",
          code: "check_readonly",
          trace,
        },
        423,
      )
    }

    if (who.env !== undefined && who.env !== link.env) {
      return json(
        {
          error: `a check of preview environment "${who.env}" cannot upload into "${own}"'s ${link.env === "" ? "live" : `"${link.env}"`} files`,
          code: "live_from_preview",
          trace,
        },
        403,
      )
    }

    return yield* files(workspace.id, record.id, own, own, undefined, link.env, link.by, trace, {
      id: link.id,
      count: link.count,
    })
  })

  const appSignedIconRoute = Effect.fnUntraced(function* (
    workspace: Workspace,
    own: string,
    sizeText: string,
    url: URL,
  ) {
    const holder = workspaces.getByName(workspace.id)
    const record = yield* holder.app(own)

    if (record === null) return undefined

    const about = yield* holder.panelAbout(record.id, record.owner)

    const info: AppPwaInfo = {
      slug: record.name,
      title: about.entry?.title ?? null,
      description: record.description,
      color:
        about.color !== null && /^#[0-9a-f]{6}$/.test(about.color)
          ? about.color
          : colorOfName(record.name),
      iconName: about.entry?.icon ?? null,
      workspace: workspace.name,
    }

    if (
      !(yield* session.verifyIconToken(url.searchParams.get("t"), url.host, appIconVersion(info)))
    )
      return undefined

    const size = Match.value(sizeText).pipe(
      Match.when("180", () => 180 as const),
      Match.when("192", () => 192 as const),
      Match.orElse(() => 512 as const),
    )

    return HttpServerResponse.uint8Array(appIconPng(info, size), {
      contentType: "image/png",
      headers: { "cache-control": "private, max-age=3600" },
    })
  })

  const appPwaRoute = Effect.fnUntraced(function* (
    workspace: Workspace,
    workspaceOrigin: string,
    own: string,
    url: URL,
    path: string,
    appIconMatch: RegExpExecArray | null,
    trace: string,
  ) {
    if (path === "/_app")
      return htmlOf(outsideFrame(url), {
        headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" },
      })

    if (
      path === "/_install" ||
      path === "/_pwa/manifest.webmanifest" ||
      path === "/_pwa/desktop.json" ||
      appIconMatch !== null
    ) {
      const who = yield* viewerOf(false, url.host)
      const refusal = yield* admit(workspace, who, path !== "/_install", trace)

      if (refusal !== undefined) return refusal

      const viewer = who.checked ? null : who.viewer
      const holder = workspaces.getByName(workspace.id)
      const panel = yield* holder.panelOf(own, viewer)

      if (panel === null)
        return path === "/_install"
          ? HttpServerResponse.text("Not found.\n", { status: 404 })
          : json({ error: `there's no app "${own}"`, code: "missing", trace }, 404)

      if (panel.hidden)
        return path === "/_install"
          ? htmlOf(refusedPage(`${own} is private`, privateApp(own, workspace.name), trace), {
              status: 403,
              headers: WORKSPACE_PAGE,
            })
          : json({ error: privateApp(own, workspace.name), code: "private", trace }, 403)

      const about = yield* holder.panelAbout(panel.record.id, panel.record.owner)

      const info: AppPwaInfo = {
        slug: panel.record.name,
        title: about.entry?.title ?? null,
        description: panel.record.description,
        color:
          about.color !== null && /^#[0-9a-f]{6}$/.test(about.color)
            ? about.color
            : colorOfName(panel.record.name),
        iconName: about.entry?.icon ?? null,
        workspace: workspace.name,
      }

      if (path === "/_pwa/manifest.webmanifest")
        return HttpServerResponse.text(
          appManifestJson(info, yield* apps.getByName(panel.record.id).ownManifest()),
          {
            contentType: "application/manifest+json",
            headers: { "cache-control": "private, no-cache" },
          },
        )

      if (path === "/_pwa/desktop.json") {
        const meta = yield* apps.getByName(panel.record.id).desktopMeta()
        const iconV = appIconVersion(info)

        return HttpServerResponse.jsonUnsafe(
          {
            slug: info.slug,
            name: appDisplayName(info.slug, info.title),
            description: info.description,
            workspace: info.workspace,
            origin: url.origin,
            version: meta.version,
            updatedBy: meta.updatedBy,
            iconVersion: iconV,
            iconUrl: `${url.origin}/_pwa/icon-512.png?v=${iconV}`,
            color: info.color,
            desktop: meta.desktop,
          },
          { headers: { "cache-control": "private, no-cache" } },
        )
      }

      if (appIconMatch !== null) {
        const size = Match.value(appIconMatch[1]).pipe(
          Match.when("180", () => 180 as const),
          Match.when("192", () => 192 as const),
          Match.orElse(() => 512 as const),
        )

        const matched = url.searchParams.get("v") === appIconVersion(info)

        return HttpServerResponse.uint8Array(appIconPng(info, size), {
          contentType: "image/png",
          headers: {
            "cache-control": matched
              ? "private, max-age=31536000, immutable"
              : "private, max-age=86400",
          },
        })
      }

      const meta = yield* apps.getByName(panel.record.id).desktopMeta()

      const savedTheme =
        viewer === null ? "system" : ((yield* apex.theme(viewer.email)) ?? "system")

      const iconToken = yield* session.iconToken(
        url.host,
        appIconVersion(info),
        Date.now() + 3_600_000,
      )

      return htmlOf(
        appInstallPage(
          info,
          frameUrl(workspaceOrigin, panel.record.name),
          savedTheme,
          iconToken,
          meta,
        ),
        { headers: WORKSPACE_PAGE },
      )
    }

    return undefined
  })

  return {
    publicRoute,
    signedFileRoute,
    signedUploadRoute,
    appSignedIconRoute,
    appPwaRoute,
  }
}
