import { faviconResponse } from "../favicon.ts"
import { cappedBody, CUT_OFF, MAX_WRITE_BODY } from "../app.ts"
import {
  appDisplayName,
  appIconPng,
  appIconVersion,
  appInstallPage,
  appManifestJson,
  type AppPwaInfo,
} from "../app-pwa.ts"
import { EDGE_SECONDS, edgeKept } from "../cdn.ts"
import { colorOfName } from "../colors.ts"
import { fileHeaders, fileNameOf, fileUrlValid, uploadLinkOf, uploadTypeOf } from "../files.ts"
import { publicFrame } from "../frame.ts"
import { APP_SEPARATOR, appOrigin, frameUrl, isPagePath } from "../hosts.ts"
import { crossOrigin, htmlOf, json, WORKSPACE_PAGE } from "../http.ts"
import {
  AUTO_UPDATE_HEADER,
  isSlug,
  OUTSIDE_CHECK_HEADER,
  outsideCheck,
  privateApp,
  TEST_PEOPLE_LIVE,
  THEME_HEADER,
  type Workspace,
  type WorkspaceId,
} from "../model.ts"
import {
  ADDRESS_HEADER,
  asksFramed,
  type Audience,
  AUDIENCE_HEADER,
  FRAMED_HEADER,
  publicLabel,
  publicNameOf,
} from "../public.ts"
import * as Runtime from "../runtime/index.ts"
import { SDK_JS, SDK_VERSION } from "../sdk.ts"
import { COOKIE, GATEWAY_HEADERS } from "../session.ts"
import { refusedPage } from "../settings.ts"
import { deleteUpload, storeUpload } from "../uploads.ts"
import { AI_ROUTE, openGatewayAppTools, TOOLS_ROUTE } from "./app-tools.ts"
import {
  decodeWorkspaceName,
  type GatewayContext,
  HOOK_ROUTE,
  LINK_PREVIEWER,
  outsideFrame,
  refererEnv,
  refused,
  SHARED_ROUTE,
} from "./context.ts"
import * as Effect from "effect/Effect"
import * as Headers from "effect/http/Headers"
import { fromWeb, HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Match from "effect/Match"
import * as Option from "effect/Option"

const DATA_ROUTE = /^(?:_preview\/[^/]+\/)?_(db|ws|log|fn|files|aggregates|changes)(?:\/|$)/

const LOG_ROUTE = /^(?:_preview\/[^/]+\/)?_log$/

const FN_ROUTE = /^(?:_preview\/[^/]+\/)?_fn(?:\/|$)/

export const openGatewayAppHost = (ctx: GatewayContext) => {
  const {
    apps,
    workspaces,
    apex,
    host,
    baseHost,
    secretsKey,
    publicHost,
    uploads,
    session,
    names,
    embeddingOf,
    publicAppOf,
    workspaceExists,
    viewerOf,
    admit,
  } = ctx

  const { pageTools, pageAi } = openGatewayAppTools(ctx)

  const forward = Effect.fnUntraced(function* (
    id: string,
    path: string,
    said: Headers.Headers,
    audience: Audience,
  ) {
    const request = yield* HttpServerRequest

    const headers = Headers.merge(
      Headers.removeMany(request.headers, GATEWAY_HEADERS),
      Headers.set(Headers.set(said, "x-openbelt-path", path), AUDIENCE_HEADER, audience),
    )

    if (request.method === "GET" || request.method === "HEAD")
      return yield* apps.getByName(id).fetch(request.modify({ headers }))

    const body = yield* cappedBody(request, MAX_WRITE_BODY)

    if (body.kind === "cut")
      return json({ error: CUT_OFF, code: "invalid", trace: said["x-openbelt-trace"] ?? "" }, 400)

    const url = new URL(request.originalUrl, `http://${request.headers["host"] ?? host}`)

    if (request.headers["x-forwarded-proto"] === "https") url.protocol = "https:"

    const sent = Headers.removeMany(headers, ["content-length", "transfer-encoding"])

    return yield* apps.getByName(id).fetch(
      fromWeb(
        new Request(url.href, {
          method: request.method,
          headers: body.kind === "over" ? Headers.set(sent, "x-openbelt-body", "over") : sent,
          body: body.kind === "over" ? null : body.bytes,
        }),
      ),
    )
  })

  const serve = Effect.fn("gateway.serve")(function* (
    workspace: Workspace,
    name: string,
    caller: string,
    path: string,
    origin: string,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const isData = SHARED_ROUTE.test(path)
    const isLog = LOG_ROUTE.test(path)
    const env = /^_preview\/([^/]+)/.exec(path)?.[1]

    if (path === "_preview" || (path.startsWith("_preview/") && env === undefined))
      return HttpServerResponse.text("Not found.\n", { status: 404 })

    const writes = (isData || isLog) && request.method !== "GET" && request.method !== "HEAD"
    const onHost = new URL(origin).host

    const {
      viewer: who,
      person,
      checked,
      checkedBy,
      readonly: sessionReadonly,
      env: sessionEnv,
      scope: sessionScope,
    } = yield* viewerOf(env !== undefined, onHost)

    if (
      sessionScope !== null &&
      !(sessionScope.kind === "shot"
        ? sessionScope.app === name ||
          (yield* workspaces.getByName(workspace.id).panelOf(name, null))?.view !== "private"
        : sessionScope.apps.includes(name))
    ) {
      return HttpServerResponse.setHeader(
        json(
          {
            error:
              sessionScope.kind === "shot"
                ? `a gallery picture of "${sessionScope.app}" shows only it and the apps that aren't private, so not "${name}"`
                : outsideCheck(sessionScope.apps, name),
            code: "not_allowed",
            trace,
          },
          403,
        ),
        OUTSIDE_CHECK_HEADER,
        name,
      )
    }

    const crossed =
      DATA_ROUTE.test(path) ||
      request.headers["upgrade"] !== undefined ||
      /^(?:_preview\/[^/]*\/)+_/.test(path)
        ? crossOrigin(request.headers, origin)
        : undefined

    if (sessionEnv !== undefined && env !== undefined && env !== sessionEnv) {
      return json(
        {
          error: `this check session is scoped to preview "${sessionEnv}", so it cannot reach preview "${env}"`,
          code: "not_allowed",
          trace,
        },
        403,
      )
    }

    if (writes && crossed === undefined && sessionReadonly && !FN_ROUTE.test(path)) {
      return json(
        {
          error:
            "check_app is read-only (readonly: true): this write was blocked and nothing was saved",
          code: "check_readonly",
          trace,
        },
        423,
      )
    }

    if (
      writes &&
      crossed === undefined &&
      sessionEnv !== undefined &&
      env === undefined &&
      !FN_ROUTE.test(path)
    ) {
      return json(
        {
          error: `a check of preview environment "${sessionEnv}" cannot change "${name}"'s live data or files`,
          code: "live_from_preview",
          trace,
        },
        403,
      )
    }

    if (writes && crossed === undefined && person !== null && env === undefined) {
      return json(
        {
          error: `${person.email} is a test person, so this write to the live app was refused and nothing was saved: ${TEST_PEOPLE_LIVE}`,
          code: "live_from_preview",
          hint: TEST_PEOPLE_LIVE,
          trace,
        },
        403,
      )
    }

    const { admission, record, envMissing, inEnv, hidden } = yield* workspaces
      .getByName(workspace.id)
      .route(
        name,
        env,
        writes && crossed === undefined && !sessionReadonly
          ? (who?.email ?? "anonymous")
          : undefined,
        who,
        checked,
        caller,
      )

    const refusal = refused(
      workspace.name,
      admission,
      DATA_ROUTE.test(path) || name !== caller,
      trace,
    )

    if (refusal !== undefined) {
      yield* Effect.logInfo(
        `refused ${who?.email ?? "a signed-out visitor"}: ${admission.kind}`,
      ).pipe(Effect.annotateLogs({ trace, workspace: workspace.id, app: name }))

      return refusal
    }

    if (record === null) {
      const message = `there's no app "${name}" in ${workspace.name}`

      return isData || name !== caller
        ? json(
            { error: `${message}: db.apps() lists the workspace's apps`, code: "missing", trace },
            404,
          )
        : HttpServerResponse.text(`There's no app "${name}" in ${workspace.name}.\n`, {
            status: 404,
          })
    }

    // Private from this viewer, from its own pages and from another app's (db.app(name)) alike.
    if (hidden) {
      const message = privateApp(name, workspace.name)

      return DATA_ROUTE.test(path) || name !== caller
        ? json({ error: message, code: "private", trace }, 403)
        : htmlOf(refusedPage(`${name} is private`, message, trace), {
            status: 403,
            headers: { "cache-control": "no-store" },
          })
    }

    if (crossed !== undefined) {
      const message = `a page of another origin (${crossed}) called "${name}"'s ${path.replace(/^_preview\/[^/]+\//, "")} on ${origin}, so it was refused and nothing was read or changed. A page reaches OpenBelt's data only through its own app's host, which is how OpenBelt knows which app it is: from another app's pages, use db.app("${name}") (docs/sdk.md).`

      yield* apps.getByName(record.id).note("warn", trace, `refused ${request.method}: ${message}`)

      return json({ error: message, code: "cross_origin", trace }, 403)
    }

    if (envMissing) {
      const message = `there's no preview environment "${env}" in ${workspace.name}: it was never deployed into, or it was deleted after 7 days without deploys or writes. app_info({ app: "${name}" }) lists the environments it's in; deploy_app({ app: "${name}", preview: "${env}", ... }) makes it.`

      return isData || name !== caller
        ? json({ error: message, code: "missing", trace }, 404)
        : htmlOf(
            refusedPage(
              `No preview called "${env ?? ""}"`,
              "It may have expired. Open the live app, or ask your agent for a new preview link.",
              trace,
              { href: "/", text: "Open the live app" },
              message.charAt(0).toUpperCase() + message.slice(1),
            ),
            { status: 404 },
          )
    }

    let said = Headers.fromInput({ "x-openbelt-trace": trace, "x-openbelt-caller": caller })
    const from = refererEnv(request.headers["referer"], origin) ?? sessionEnv

    if (from !== undefined) said = Headers.set(said, "x-openbelt-caller-env", from)

    if (who !== null) {
      said = Headers.set(said, "x-openbelt-viewer", who.email)
      said = Headers.set(said, "x-openbelt-viewer-name", encodeURIComponent(who.name))
    }

    // A page a browser opens shows the person's theme and auto-update preference before it paints (reporter.ts): asked only then, never for its files and data.
    const dest = request.headers["sec-fetch-dest"]

    if (who !== null && request.method === "GET" && (dest === "document" || dest === "iframe")) {
      const [theme, autoUpdate] = yield* Effect.all([
        apex.theme(who.email),
        workspaces.getByName(workspace.id).autoUpdate(who.email, record.id),
      ])

      said = Headers.set(said, THEME_HEADER, theme ?? "system")
      said = Headers.set(said, AUTO_UPDATE_HEADER, autoUpdate ? "1" : "0")
    }

    if (admission.kind === "member")
      said = Headers.set(said, "x-openbelt-viewer-groups", admission.person.groups.join(","))

    if (person !== null && who !== null) {
      said = Headers.set(
        said,
        "x-openbelt-viewer-groups",
        inEnv ? (person.groups ?? []).join(",") : "",
      )

      if (checkedBy !== null && checkedBy !== "")
        said = Headers.set(said, "x-openbelt-viewer-for", checkedBy)
    }

    if (sessionReadonly || request.headers["x-openbelt-readonly"] === "1")
      said = Headers.set(said, "x-openbelt-readonly", "1")

    const filePath = /^(?:_preview\/[^/]+\/)?_files(?:\/([A-Za-z0-9-]+))?$/.exec(path)

    if (filePath !== null) {
      if (
        request.method !== "GET" &&
        request.method !== "HEAD" &&
        env === undefined &&
        from !== undefined
      )
        return json(
          {
            error: `a page in preview environment "${from}" cannot upload or delete "${name}"'s live files`,
            code: "live_from_preview",
            trace,
          },
          403,
        )

      return yield* files(
        workspace.id,
        record.id,
        name,
        caller,
        filePath[1],
        env ?? "",
        who?.email ?? "anonymous",
        trace,
      )
    }

    return yield* forward(record.id, path, said, "workspace")
  })

  /**
   * A stored file's bytes (GET, HEAD, with Range): from the store alone, no object woken. `maxAge` (seconds) caps how long it is cached,
   * for a signed url that stops working sooner than a page's url does.
   */
  const download = Effect.fn("gateway.download")(function* (
    key: string,
    id: string,
    appId: string,
    trace: string,
    maxAge?: number,
  ) {
    const request = yield* HttpServerRequest

    // A whole-file GET asks the store once (its type and size come with the bytes); HEAD and ranges look the file up first.
    const whole = request.method === "GET" && (request.headers["range"] ?? "") === ""

    const found = yield* Effect.tryPromise((): Promise<Runtime.Stored | Runtime.Opened | null> =>
      whole ? Runtime.fileStore.open(key) : Runtime.fileStore.head(key),
    ).pipe(
      Effect.catch((failed) =>
        Effect.gen(function* () {
          Runtime.recordFileStoreError(whole ? "open" : "head")
          yield* apps
            .getByName(appId)
            .note(
              "error",
              trace,
              `file read failed: ${id}: the file store (${Runtime.fileStore.kind}) said ${failed.cause instanceof Error ? failed.cause.message : String(failed.cause)}`,
            )

          return "unreadable" as const
        }),
      ),
    )

    if (found === "unreadable")
      return json(
        { error: `the file store couldn't be read for ${id}: try again`, code: "storage", trace },
        502,
      )

    if (found === null) {
      yield* apps
        .getByName(appId)
        .note(
          "warn",
          trace,
          `file not found: ${id} (deleted, never stored, or another app's: a file's url works on its own app's host)`,
        )

      return json({ error: `there's no file ${id} in this app`, code: "missing", trace }, 404)
    }

    const served = fileHeaders(id, found.type)

    const headers =
      maxAge === undefined
        ? served
        : { ...served, "cache-control": `private, max-age=${Math.max(0, maxAge)}` }

    const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers["range"] ?? "")

    if (range !== null && found.size > 0) {
      const [, from = "", to = ""] = range
      const start = from === "" ? Math.max(0, found.size - Number(to)) : Number(from)

      const end = from === "" || to === "" ? found.size - 1 : Math.min(Number(to), found.size - 1)

      if (start > end || start >= found.size)
        return HttpServerResponse.empty({
          status: 416,
          headers: { "content-range": `bytes */${found.size}` },
        })

      if (request.method === "GET") Runtime.recordFileDownload(end - start + 1)

      return HttpServerResponse.fromWeb(
        new Response(request.method === "HEAD" ? null : Runtime.fileStore.read(key, start, end), {
          status: 206,
          headers: {
            ...headers,
            "content-range": `bytes ${start}-${end}/${found.size}`,
            "content-length": String(end - start + 1),
          },
        }),
      )
    }

    if (request.method === "GET") Runtime.recordFileDownload(found.size)

    return HttpServerResponse.fromWeb(
      new Response(
        request.method === "HEAD"
          ? null
          : "body" in found
            ? found.body
            : Runtime.fileStore.read(key, 0, found.size - 1),
        {
          headers: { ...headers, "content-length": String(found.size) },
        },
      ),
    )
  })

  /**
   * An app's files: POST /_files streams the body to the file store (files.ts) here in the gateway, never through an object;
   * WorkspaceDO holds the workspace's room for it first, AppDO keeps its record. GET and HEAD ask AppDO which environment the file is
   * in, then answer from the store.
   */
  const files = Effect.fn("gateway.files")(function* (
    workspaceId: WorkspaceId,
    appId: string,
    appName: string,
    caller: string,
    id: string | undefined,
    env: string,
    author: string,
    trace: string,
    /** The upload link it came through (file_upload_url), which stores so many files. */
    link?: { readonly id: string; readonly count: number },
  ) {
    const request = yield* HttpServerRequest
    const sent = request.source instanceof Request ? request.source.body : null

    yield* Effect.annotateCurrentSpan({
      "file.method": request.method,
      "file.store": Runtime.fileStore.kind,
    })

    if (request.method !== "GET" && request.method !== "HEAD" && caller !== appName)
      return json(
        {
          error: `${caller}'s pages read "${appName}"'s files (GET /a/${appName}/_files/<id>), but upload and delete them only on "${appName}"'s own pages`,
          code: "not_writable",
          trace,
        },
        403,
      )

    // Off (OPENBELT_UPLOADS): nothing new is stored or deleted; a file already stored is still read.
    if (!uploads && request.method !== "GET" && request.method !== "HEAD")
      return json(
        {
          error:
            "This OpenBelt doesn't take uploads: keep what the app needs in documents (db.collection), or link to files hosted elsewhere",
          code: "uploads_off",
          trace,
        },
        403,
      )

    if (request.method === "POST" && id === undefined) {
      const named = request.headers["x-openbelt-file-name"]

      const stored = yield* storeUpload(apps, workspaces, {
        workspaceId,
        appId,
        appName,
        env,
        author,
        trace,
        name: fileNameOf(named),
        type: uploadTypeOf(request.headers["content-type"], fileNameOf(named)),
        length: Number(request.headers["content-length"] ?? NaN),
        body: sent,
        link,
      })

      return stored.ok
        ? json(stored.file, 201)
        : HttpServerResponse.setHeaders(
            json({ error: stored.error, code: stored.code, trace }, stored.status),
            stored.headers,
          )
    }

    if ((request.method === "GET" || request.method === "HEAD") && id !== undefined) {
      // A file is read only at its own environment's path: a preview's never at the live path, a live one never in a preview.
      // One with no record at all goes on to the store, which says it isn't there.
      const stored = yield* apps.getByName(appId).fileEnv(id)

      if (stored !== null && stored !== env)
        return json({ error: `there's no file ${id} in this app`, code: "missing", trace }, 404)

      return yield* download(`${workspaceId}/${appId}/${id}`, id, appId, trace)
    }

    if (request.method === "DELETE" && id !== undefined) {
      const removed = yield* deleteUpload(apps, workspaces, {
        workspaceId,
        appId,
        id,
        by: author,
        trace,
        env,
      })

      if (removed.kind === "missing")
        return json({ error: `there's no file ${id} in this app`, code: "missing", trace }, 404)

      if (removed.kind === "theirs")
        return json(
          {
            error: `only ${removed.author}, who uploaded this file, can delete it (you're ${author}): show the delete button only on a person's own files (the file's record says who: put its document's author beside it)`,
            code: "denied",
            rule: "files.delete",
            hint: "only whoever uploaded a file deletes it",
            trace,
          },
          403,
        )

      return HttpServerResponse.empty({ status: 204 })
    }

    return json(
      {
        error: "files: POST /_files with the file as the body, GET or DELETE /_files/<id>",
        code: "invalid",
        trace,
      },
      405,
    )
  })

  /** /a/<app>/_...: the app's gallery picture, or the app's own routes, which are on its host. */
  const appMachinePath = Effect.fn("gateway.appMachinePath")(function* (
    workspace: Workspace,
    workspaceOrigin: string,
    domainless: boolean,
    name: string,
    rest: string,
    search: string,
    trace: string,
  ) {
    const request = yield* HttpServerRequest

    if (!isSlug(name)) return HttpServerResponse.text("Not found.\n", { status: 404 })

    if (rest === "/_shot") {
      const who = yield* viewerOf(false, new URL(workspaceOrigin).host)
      const refusal = yield* admit(workspace, who, false, trace)

      if (refusal !== undefined) return refusal

      const viewer = who.checked ? null : who.viewer
      const panel = yield* workspaces.getByName(workspace.id).panelOf(name, viewer)

      if (panel === null)
        return HttpServerResponse.text(`There's no app "${name}" in ${workspace.name}.\n`, {
          status: 404,
        })

      if (panel.access === "none")
        return HttpServerResponse.text(`${privateApp(name, workspace.name)}\n`, {
          status: 403,
          headers: { "cache-control": "no-store" },
        })

      return yield* forward(
        panel.record.id,
        "_shot",
        Headers.fromInput({ "x-openbelt-trace": trace }),
        "workspace",
      )
    }

    if (domainless) {
      return HttpServerResponse.text(
        `Apps are served on hosts of their own, <app>--<workspace>.<domain>, and this deploy of OpenBelt has no domain (OPENBELT_HOST), so "${name}" has no host to send you to. Deploy it with OPENBELT_HOST set to a domain whose subdomains all reach it (docs/running.md).\n`,
        { status: 404 },
      )
    }

    const moved = `${appOrigin(workspaceOrigin, name)}${rest}${search}`

    if (request.method === "GET" || request.method === "HEAD")
      return HttpServerResponse.redirect(moved, { status: 302 })

    return json(
      {
        error: `apps are served on hosts of their own: send this ${request.method} to ${moved} (from a page, db.app("${name}") does it for you)`,
        code: "missing",
        trace,
      },
      404,
    )
  })

  const onAppHost = Effect.fn("gateway.appHost")(function* (
    workspace: Workspace,
    own: string,
    workspaceOrigin: string,
    origin: string,
    path: string,
    search: string,
    trace: string,
  ) {
    const other = /^\/a\/([^/]+)(\/.*)?$/.exec(path)
    const request = yield* HttpServerRequest
    const onHost = new URL(origin).host
    const opened = yield* session.open(request.cookies[COOKIE], onHost)
    const target = other?.[1] ?? own

    // check_app reaches only the apps its sessions name (mcp.ts checkApp), and a gallery picture its app and the apps that aren't
    // private, which any member opens (shots.ts): any other app (this host's, or /a/<app>/ on it) refuses.
    if (
      opened !== null &&
      opened.kind !== "person" &&
      !(opened.kind === "shot"
        ? opened.app === target ||
          (yield* workspaces.getByName(workspace.id).panelOf(target, null))?.view !== "private"
        : opened.apps.includes(target))
    )
      return HttpServerResponse.setHeader(
        json(
          {
            error:
              opened.kind === "shot"
                ? `a gallery picture of "${opened.app}" shows only it and the apps that aren't private, so not "${target}"`
                : outsideCheck(opened.apps, target),
            code: "not_allowed",
            trace,
          },
          403,
        ),
        OUTSIDE_CHECK_HEADER,
        target,
      )

    // An app an agent limited to some apps deployed last reads only those: its pages can't carry another app's data to it.
    if (other !== null && target !== own) {
      const reach = yield* workspaces.getByName(workspace.id).crossRead(own, target)

      if (reach !== undefined)
        return json(
          {
            error: `${own} was last deployed by an agent that may use only ${reach === "yours" ? "its owner's apps" : reach.join(", ") || "no apps"}, so its pages can't read "${target}": its owner deploys it again with every app, or adds "${target}" to that agent in Settings, Agents and has it deploy again`,
            code: "not_allowed",
            trace,
          },
          403,
        )
    }

    if (TOOLS_ROUTE.test(path.slice(1)))
      return yield* pageTools(workspace, own, path.slice(1), origin, workspaceOrigin, trace)

    if (AI_ROUTE.test(path.slice(1)))
      return yield* pageAi(workspace, own, path.slice(1), origin, workspaceOrigin, trace)

    if (/^\/(?:_preview\/[^/]*\/)?_hook(?:\/|$)/.test(path)) {
      const hookEnv = /^\/_preview\/([^/]+)\//.exec(path)?.[1]
      const who = yield* viewerOf(hookEnv !== undefined, onHost)

      if (who.readonly || request.headers["x-openbelt-readonly"] === "1") {
        return json(
          {
            error:
              "check_app is read-only (readonly: true): webhook calls are blocked and nothing ran",
            code: "check_readonly",
            trace,
          },
          423,
        )
      }

      if (who.env !== undefined && hookEnv !== who.env) {
        return json(
          {
            error: `a check of preview environment "${who.env}" cannot invoke "${own}"'s ${hookEnv === undefined ? "live" : `"${hookEnv}"`} webhooks`,
            code: "live_from_preview",
            trace,
          },
          403,
        )
      }

      if (!HOOK_ROUTE.test(path)) return HttpServerResponse.text("Not found.\n", { status: 404 })

      if (request.method !== "POST")
        return json({ error: "POST deliveries to /_hook/<fn>", code: "method", trace }, 405)

      const holder = workspaces.getByName(workspace.id)

      if (!who.checked && (yield* holder.trialUnclaimed()))
        return json({ error: "Not found", code: "missing", trace }, 404)

      const record = yield* holder.app(own)

      if (record === null) return json({ error: "Not found", code: "missing", trace }, 404)

      return yield* forward(
        record.id,
        path.slice(1),
        Headers.fromInput({ "x-openbelt-trace": trace }),
        "workspace",
      )
    }

    if (other === null) return yield* serve(workspace, own, own, path.slice(1), origin, trace)

    const [, name = "", rest = "/"] = other
    const below = rest.slice(1)

    if (!isSlug(name)) return HttpServerResponse.text("Not found.\n", { status: 404 })

    if (SHARED_ROUTE.test(below)) return yield* serve(workspace, name, own, below, origin, trace)

    const to =
      name === own ? `/${below}${search}` : `${appOrigin(workspaceOrigin, name)}/${below}${search}`

    return HttpServerResponse.redirect(to, { status: 301 })
  })

  /** What the public host forwards to a published app: its data, functions, socket and aggregates (each then judged by the app). */
  const PUBLIC_ROUTE = /^_(db\/[^/]+(\/[^/]+)?|fn\/[^/]+|ws|webmcp|aggregates\/[^/]+)$/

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

      if (panel.access === "none")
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
        return HttpServerResponse.text(appManifestJson(info), {
          contentType: "application/manifest+json",
          headers: { "cache-control": "private, no-cache" },
        })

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
    forward,
    appMachinePath,
    onAppHost,
    publicRoute,
    signedFileRoute,
    signedUploadRoute,
    appSignedIconRoute,
    appPwaRoute,
  }
}
