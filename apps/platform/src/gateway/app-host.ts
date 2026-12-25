import { cappedBody, CUT_OFF, MAX_WRITE_BODY } from "../objects/app/index.ts"
import { fileHeaders, fileNameOf, uploadTypeOf } from "../lib/files.ts"
import { appOrigin } from "@openbelt/model/hosts"
import { clientAddress, crossOrigin, htmlOf, json } from "../lib/http.ts"
import { isLoopback, overLimit } from "../lib/rate.ts"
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
} from "@openbelt/model"
import { type Audience, AUDIENCE_HEADER, NOT_SAVED_HEADER } from "../lib/public.ts"
import * as Runtime from "@openbelt/runtime"
import { COOKIE, GATEWAY_HEADERS } from "../auth/session.ts"
import { refusedPage } from "../web/pages/index.ts"
import { deleteUpload, storeUpload } from "../objects/app/uploads.ts"
import type { AiGatewayHandle, ConnectionsGatewayHandle } from "../plugins/contracts/index.ts"
import { serveExternalBlobIfTagged } from "./app-blobs.ts"
import { openGatewayAppPublic } from "./app-public.ts"
import { type GatewayContext, HOOK_ROUTE, refererEnv, refused, SHARED_ROUTE } from "./context.ts"
import * as Effect from "effect/Effect"
import * as Headers from "effect/http/Headers"
import { fromWeb, HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"

const DATA_ROUTE = /^(?:_preview\/[^/]+\/)?_(db|ws|log|fn|files|aggregates|changes)(?:\/|$)/

const LOG_ROUTE = /^(?:_preview\/[^/]+\/)?_log$/

const FN_ROUTE = /^(?:_preview\/[^/]+\/)?_(?:fn|http)(?:\/|$)/

const HTTP_ROUTE = /^(?:_preview\/[^/]+\/)?_http(?:\/|$)/

const TOOLS_ROUTE = /^(?:_preview\/([^/]+)\/)?_tools(\/call)?$/

const AI_ROUTE = /^(?:_preview\/([^/]+)\/)?_ai\/(status|step)$/

type DeferredRateLimit = {
  readonly write: boolean
  readonly forwarded: boolean
  readonly trusted: boolean
  readonly remote: string | undefined
}

export const openGatewayAppHost = (
  ctx: GatewayContext,
  routes: {
    readonly aiGateway: AiGatewayHandle
    readonly connectionsRoutes: ConnectionsGatewayHandle
  },
) => {
  const { apps, workspaces, apex, host, uploads, session, viewerOf, admit, refusedOverLimit } = ctx
  const { aiGateway, connectionsRoutes } = routes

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

    if (request.method === "GET" || request.method === "HEAD") {
      const response = yield* apps.getByName(id).fetch(request.modify({ headers }))

      if (response.status === 404 && response.headers[NOT_SAVED_HEADER] === "1") {
        return htmlOf(
          refusedPage(
            "Not saved yet",
            "This app only exists as a draft and hasn't been saved yet.",
            said["x-openbelt-trace"] ?? "",
          ),
          { status: 404 },
        )
      }

      const trace = said["x-openbelt-trace"] ?? ""

      return yield* serveExternalBlobIfTagged(
        response,
        (message) => apps.getByName(id).note("error", trace, message),
        trace,
      )
    }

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
    rateLimit?: DeferredRateLimit,
  ) {
    const request = yield* HttpServerRequest
    const isData = SHARED_ROUTE.test(path)
    const isLog = LOG_ROUTE.test(path)
    const isHttp = HTTP_ROUTE.test(path)
    const env = /^_preview\/([^/]+)/.exec(path)?.[1]

    if (path === "_preview" || (path.startsWith("_preview/") && env === undefined))
      return HttpServerResponse.text("Not found.\n", { status: 404 })

    const writes =
      (isData || isLog || isHttp) && request.method !== "GET" && request.method !== "HEAD"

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

    const isHttpWrite = isHttp && !["GET", "HEAD", "OPTIONS"].includes(request.method)

    const crossed =
      DATA_ROUTE.test(path) ||
      isHttpWrite ||
      request.headers["upgrade"] !== undefined ||
      (!isHttp && /^(?:_preview\/[^/]*\/)+_/.test(path))
        ? crossOrigin(request.headers, origin)
        : undefined

    if (
      env !== undefined &&
      ((sessionEnv !== undefined && env !== sessionEnv) ||
        (sessionScope?.kind === "shot" && sessionEnv !== env))
    ) {
      return json(
        {
          error:
            sessionEnv === undefined
              ? `this gallery picture session cannot reach preview "${env}"`
              : `this check session is scoped to preview "${sessionEnv}", so it cannot reach preview "${env}"`,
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

    const { admission, over, record, envMissing, inEnv, hidden } = yield* workspaces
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
        rateLimit?.write,
      )

    if (rateLimit !== undefined) {
      const member = admission.kind === "member" ? admission.person : undefined

      yield* Runtime.aboutRequest({ person: member?.email })

      const limited =
        member === undefined
          ? rateLimit.forwarded || !isLoopback(rateLimit.remote)
            ? overLimit(
                clientAddress(rateLimit.trusted ? request.headers : {}, rateLimit.remote),
                rateLimit.write,
              )
            : undefined
          : (over ?? undefined)

      if (limited !== undefined)
        return yield* refusedOverLimit(
          member === undefined
            ? clientAddress(rateLimit.trusted ? request.headers : {}, rateLimit.remote)
            : "person",
          limited,
          `/${path}`,
          trace,
        )
    }

    const refusal = refused(
      workspace.name,
      admission,
      DATA_ROUTE.test(path) || isHttp || name !== caller,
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

      return isData || isHttp || name !== caller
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

      return DATA_ROUTE.test(path) || isHttp || name !== caller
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

      return isData || isHttp || name !== caller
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

      if (panel.hidden)
        return HttpServerResponse.text(`${privateApp(name, workspace.name)}\n`, {
          status: 403,
          headers: { "cache-control": "no-store" },
        })

      return yield* forward(
        panel.record.id,
        "_shot",
        Headers.fromInput({ "x-openbelt-trace": trace, "x-openbelt-origin": workspaceOrigin }),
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
    rateLimit?: DeferredRateLimit,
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
      const env = /^\/_preview\/([^/]+)\//.exec(other[2] ?? "")?.[1]
      const reach = yield* workspaces.getByName(workspace.id).crossRead(own, target, env)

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
      return (
        (yield* connectionsRoutes.routeAppTools(
          workspace,
          own,
          path.slice(1),
          origin,
          workspaceOrigin,
          trace,
        )) ?? HttpServerResponse.text("Not found.\n", { status: 404 })
      )

    if (AI_ROUTE.test(path.slice(1)))
      return (
        (yield* aiGateway.routeAppAi(
          workspace,
          own,
          path.slice(1),
          origin,
          workspaceOrigin,
          trace,
        )) ?? HttpServerResponse.text("Not found.\n", { status: 404 })
      )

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

    if (other === null)
      return yield* serve(workspace, own, own, path.slice(1), origin, trace, rateLimit)

    const [, name = "", rest = "/"] = other
    const below = rest.slice(1)

    if (!isSlug(name)) return HttpServerResponse.text("Not found.\n", { status: 404 })

    if (SHARED_ROUTE.test(below)) return yield* serve(workspace, name, own, below, origin, trace)

    const to =
      name === own ? `/${below}${search}` : `${appOrigin(workspaceOrigin, name)}/${below}${search}`

    return HttpServerResponse.redirect(to, { status: 301 })
  })

  const appPublic = openGatewayAppPublic(ctx, { forward, download, files })

  return {
    forward,
    appMachinePath,
    onAppHost,
    ...appPublic,
  }
}
