import widgetPreview from "./widget-preview.html" with { type: "text" }
import type * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Result from "effect/Result"
import { type ListRange, MAX_LIMIT } from "./data.ts"
import { type Caller, FUNCTION_LIMITS } from "./functions.ts"
import type { CallbackParams } from "./hooks.ts"
import { filterRequestHeaders, HTTP_ROUTE_LIMITS } from "./http-routes.ts"
import {
  ANONYMOUS,
  type Actor,
  type BatchWrite,
  type ChangePage,
  collectionProblem,
  type CollectionSummary,
  type Conflict,
  type Denied,
  type Doc,
  envProblem,
  type Missing,
  type Refused,
  type RunAuthority,
  type ScheduleView,
} from "@openbelt/model"
import type { AppRealtime } from "./realtime.ts"
import { settingsOf, type StoredConfig } from "./versions.ts"
import type { AppBase, AppDataAccess, AppLive, AppShots } from "./context.ts"
import { openHttpDataHandlers } from "./http-data.ts"
import { openHttpFileHandlers } from "./http-files.ts"
import { openHttpPublicHandler } from "./http-public.ts"
import {
  type Asker,
  askerOf,
  bodyOf,
  type CardText,
  CHANGES_DEFAULT_LIMIT,
  CHANGES_WAIT_MAX_S,
  CUT_OFF,
  DATA_ROUTE,
  type Dataset,
  decodeInput,
  decoded,
  type Delivered,
  failure,
  type HttpOutcome,
  type HttpRunSpec,
  infoOf,
  isFunctionName,
  joinHint,
  meOf,
  noPublicFunction,
  openerOf,
  type Outcome,
  previewOf,
  type Reader,
  readerOf,
  respond,
  RETRY_AFTER_S,
  type RunSpec,
  SocketTag,
  type Target,
} from "./shared.ts"

export type HttpHandlersDeps = {
  readonly access: () => AppDataAccess
  readonly shots: () => AppShots
  readonly watched: () => AppLive
  readonly realtime: AppRealtime
  readonly cardText: () => Effect.Effect<CardText | undefined, never, Runtime.HoldingTurn>
  readonly configOf: (
    env: string | undefined,
  ) => Effect.Effect<StoredConfig, never, Runtime.HoldingTurn>
  readonly readAggregate: (
    env: string | undefined,
    aggregateName: string,
    reader: Reader,
  ) => Effect.Effect<
    {
      readonly result: {
        readonly count: number
        readonly value: number
        readonly approximate: boolean
      }
      readonly collection: string
    },
    Refused | Missing,
    Runtime.HoldingTurn
  >
  readonly mayRead: (
    env: string | undefined,
    reader: Reader,
    doc: Doc,
  ) => Effect.Effect<boolean, never, Runtime.HoldingTurn>
  readonly list: (
    env: string | undefined,
    reader: Reader | null,
    collection: string,
    range: ListRange,
  ) => Effect.Effect<
    { readonly docs: Array<Doc>; readonly cursor: string | null },
    Refused,
    Runtime.HoldingTurn
  >
  readonly summaries: (
    data: Dataset,
    version?: string,
  ) => Effect.Effect<Array<CollectionSummary>, never, Runtime.HoldingTurn>
  readonly schedules: () => Effect.Effect<ReadonlyArray<ScheduleView>, never, Runtime.HoldingTurn>
  readonly changesFor: (
    env: string | undefined,
    ask: {
      readonly collection: string
      readonly since: number | undefined
      readonly waitMs: number
      readonly limit: number
      readonly waiterId?: string | undefined
      readonly viewer?: string | null | undefined
      readonly via?: string | undefined
    },
    reader: Reader | null,
  ) => Effect.Effect<ChangePage, Denied, Runtime.HoldingTurn>
  readonly writeOne: (
    env: string | undefined,
    collection: string,
    one: BatchWrite,
    actor: Actor,
    trace: string,
  ) => Effect.Effect<Doc, Refused | Denied | Missing | Conflict, Runtime.HoldingTurn>
  readonly writeMany: (
    env: string | undefined,
    collection: string,
    writes: ReadonlyArray<BatchWrite>,
    actor: Actor,
    trace: string,
  ) => Effect.Effect<Array<Doc>, Refused | Denied | Missing | Conflict, Runtime.HoldingTurn>
  readonly writeProblem: (
    target: Target,
    collection: string,
  ) => Effect.Effect<
    { readonly code: "live_from_preview" | "not_writable"; readonly message: string } | undefined,
    never,
    HttpServerRequest | Runtime.HoldingTurn
  >
  readonly storageFull: (
    trace: string,
  ) => Effect.Effect<string | undefined, never, Runtime.HoldingTurn>
  readonly publicOrigin: (
    fn: string,
  ) => Effect.Effect<RunAuthority | undefined, never, Runtime.HoldingTurn>
  readonly execute: (spec: RunSpec) => Effect.Effect<Outcome, Missing, Runtime.HoldingTurn>
  readonly executeHttp: (
    spec: HttpRunSpec,
  ) => Effect.Effect<HttpOutcome, never, Runtime.HoldingTurn>
  readonly deliver: (delivery: {
    readonly preview: { readonly env: string; readonly version: string } | undefined
    readonly fn: string
    readonly bytes: Uint8Array<ArrayBuffer>
    readonly headers: Readonly<Record<string, string | undefined>>
    readonly token: string | undefined
    readonly callback: CallbackParams | undefined
    readonly trace: string
  }) => Effect.Effect<Delivered, never, Runtime.HoldingTurn>
}

export const openHttpHandlers = (base: AppBase, deps: HttpHandlersDeps) => {
  const { name, envVersion } = base
  const { file, shot, linkPreview } = openHttpFileHandlers(base, deps)
  const { webmcpRoute, browserLog, db, socket } = openHttpDataHandlers(base, deps)

  const callRoute = Effect.fnUntraced(function* (
    target: Target,
    fn: string,
    trace: string,
    asker: Asker,
  ) {
    const request = yield* HttpServerRequest
    const here = name()
    const usage = `db.fn("${fn}", input) from /sdk.js POSTs the input as JSON`

    if (request.method !== "POST") return failure(405, "method", usage, trace)

    const shown = fn.slice(0, 60)

    if (!isFunctionName(fn)) {
      return failure(
        404,
        "missing",
        `"${shown}" isn't a function name: 1-40 lowercase letters, digits, "_" and "-", starting with a letter`,
        trace,
      )
    }

    // A form can't send JSON, so a page of another origin can't post one here without a preflight.
    if (!(request.headers["content-type"] ?? "").startsWith("application/json"))
      return failure(415, "invalid", usage, trace)

    const from = target.kind === "outside" ? target.env : request.headers["x-openbelt-caller-env"]

    const query = request.headers["x-openbelt-kind"] === "query"

    if (target.kind !== "env" && from !== undefined && !query) {
      return failure(
        403,
        "live_from_preview",
        `a page in preview environment "${from}" never runs "${here}"'s live functions, which may change live data. To test them, ${joinHint(here, from)}`,
        trace,
      )
    }

    const tooBig = `a function's input is one JSON value, at most ${FUNCTION_LIMITS.inputBytes / 1000} KB`

    const bytes = yield* bodyOf(request, FUNCTION_LIMITS.inputBytes)

    if (bytes.kind === "over") return failure(413, "invalid", tooBig, trace)

    if (bytes.kind === "cut") return failure(400, "invalid", CUT_OFF, trace)

    const text = new TextDecoder().decode(bytes.bytes)
    const input = text === "" ? Option.some(null) : decodeInput(text)

    if (Option.isNone(input)) return failure(400, "invalid", tooBig, trace)

    const caller = request.headers["x-openbelt-caller"]

    const via =
      asker.audience === "public" || caller === undefined || caller === here
        ? "page"
        : `app:${caller}`

    const person: Caller | null =
      asker.audience === "public" || asker.writer === ANONYMOUS
        ? null
        : { email: asker.writer.author, name: asker.writer.name, groups: asker.groups }

    const viewer: Caller | null =
      person === null || asker.audience === "public" || asker.testFor === undefined
        ? person
        : { ...person, testFor: asker.testFor }

    const origin = asker.audience === "public" ? yield* deps.publicOrigin(fn) : undefined

    if (asker.audience === "public" && origin === undefined)
      return failure(404, "missing", noPublicFunction(fn), trace)

    const env = target.kind === "env" ? target.env : undefined
    const key = request.headers["x-openbelt-key"]

    if (key !== undefined && (key === "" || key.length > 200))
      return failure(400, "invalid", "db.fn's key is 1-200 characters", trace)

    const outcome = yield* Effect.result(
      deps.execute({
        env,
        fn,
        input: input.value,
        origin,
        caller: viewer,
        via,
        trace,
        key,
        expect: query ? "query" : undefined,
        readonly: request.headers["x-openbelt-readonly"] === "1",
      }),
    )

    if (Result.isFailure(outcome)) return failure(404, "missing", outcome.failure.message, trace)

    const ran = outcome.success

    if (!ran.ok) {
      if (ran.kind === "bad_input") return failure(400, "bad_input", ran.error, trace)

      if (ran.kind === "check_readonly") return failure(423, "check_readonly", ran.error, trace)

      if (ran.kind === "not_callable") return failure(403, "not_callable", ran.error, trace)

      if (ran.kind === "kind" || ran.kind === "signed_out_key")
        return failure(400, "invalid", ran.error, trace)

      if (ran.kind === "busy")
        return HttpServerResponse.setHeader(
          failure(503, "busy", ran.error, trace),
          "retry-after",
          String(RETRY_AFTER_S),
        )

      if (ran.code === "needs_token" || ran.code === "needs_consent") {
        const core =
          ran.url === undefined
            ? { error: ran.error, code: ran.code, trace }
            : { error: ran.error, code: ran.code, url: ran.url, trace }

        const payload = ran.tool === undefined ? core : { ...core, tool: ran.tool }

        return HttpServerResponse.jsonUnsafe(payload, {
          status: 401,
          headers: { "cache-control": "no-store", "x-openbelt-trace": trace },
        })
      }

      return failure(500, "function_failed", `function ${fn} failed: ${ran.error}`, trace)
    }

    return HttpServerResponse.jsonUnsafe(ran.result, {
      headers: {
        "x-openbelt-run": ran.run,
        "x-openbelt-replayed": String(ran.replayed),
      },
    })
  })

  const httpRoute = Effect.fnUntraced(function* (
    target: Target,
    fn: string,
    subpath: string,
    trace: string,
    asker: Asker,
  ) {
    const request = yield* HttpServerRequest
    const here = name()
    const shown = fn.slice(0, 60)

    if (!isFunctionName(fn)) {
      return failure(
        404,
        "missing",
        `"${shown}" isn't a function name: 1-40 lowercase letters, digits, "_" and "-", starting with a letter`,
        trace,
      )
    }

    const from = target.kind === "outside" ? target.env : request.headers["x-openbelt-caller-env"]

    if (target.kind !== "env" && from !== undefined) {
      return failure(
        403,
        "live_from_preview",
        `a page in preview environment "${from}" never runs "${here}"'s live HTTP routes, which may change live data. To test them, ${joinHint(here, from)}`,
        trace,
      )
    }

    const originAuthority = asker.audience === "public" ? yield* deps.publicOrigin(fn) : undefined

    if (asker.audience === "public" && originAuthority === undefined)
      return failure(404, "missing", noPublicFunction(fn), trace)

    let bodyBase64: string | null = null

    if (request.method !== "GET" && request.method !== "HEAD") {
      const bytes = yield* bodyOf(request, HTTP_ROUTE_LIMITS.requestBodyBytes)

      if (bytes.kind === "over")
        return failure(
          413,
          "invalid",
          `an HTTP route's request body is at most ${HTTP_ROUTE_LIMITS.requestBodyBytes / 1000} KB`,
          trace,
        )

      if (bytes.kind === "cut") return failure(400, "invalid", CUT_OFF, trace)

      if (bytes.bytes.byteLength > 0) bodyBase64 = bytes.bytes.toBase64()
    }

    const person: Caller | null =
      asker.audience === "public" || asker.writer === ANONYMOUS
        ? null
        : { email: asker.writer.author, name: asker.writer.name, groups: asker.groups }

    const viewer: Caller | null =
      person === null || asker.audience === "public" || asker.testFor === undefined
        ? person
        : { ...person, testFor: asker.testFor }

    const baseUrl = URL.canParse(request.originalUrl)
      ? new URL(request.originalUrl)
      : new URL(`http://${request.headers["host"] ?? "app.openbelt.local"}`)

    if (request.headers["x-forwarded-proto"] === "https") baseUrl.protocol = "https:"

    const reqUrl = new URL(request.url, baseUrl.origin)
    const env = target.kind === "env" ? target.env : undefined

    const outcome = yield* deps.executeHttp({
      env,
      fn,
      subpath,
      url: reqUrl.href,
      origin: reqUrl.origin,
      method: request.method,
      headers: filterRequestHeaders(request.headers),
      bodyBase64,
      audience: asker.audience,
      originAuthority,
      caller: viewer,
      trace,
      readonly: request.headers["x-openbelt-readonly"] === "1",
    })

    if (!outcome.ok) {
      if (outcome.code === "busy" && outcome.retryAfter !== undefined)
        return HttpServerResponse.setHeader(
          failure(503, "busy", outcome.error, trace),
          "retry-after",
          String(outcome.retryAfter),
        )

      if (outcome.code === "needs_token" || outcome.code === "needs_consent") {
        const core =
          outcome.url === undefined
            ? { error: outcome.error, code: outcome.code, trace }
            : { error: outcome.error, code: outcome.code, url: outcome.url, trace }

        const payload = outcome.tool === undefined ? core : { ...core, tool: outcome.tool }

        return HttpServerResponse.jsonUnsafe(payload, {
          status: 401,
          headers: { "cache-control": "no-store", "x-openbelt-trace": trace },
        })
      }

      const resp = failure(outcome.status, outcome.code, outcome.error, trace)

      return outcome.allow === undefined
        ? resp
        : HttpServerResponse.setHeader(resp, "allow", outcome.allow)
    }

    return outcome.response
  })

  const hookRoute = Effect.fnUntraced(function* (
    preview: { readonly env: string; readonly version: string } | undefined,
    fn: string,
    token: string | undefined,
    trace: string,
  ) {
    const request = yield* HttpServerRequest

    if (request.headers["x-openbelt-readonly"] === "1")
      return failure(
        423,
        "check_readonly",
        "check_app is read-only (readonly: true): webhook calls are blocked and nothing ran",
        trace,
      )

    if (request.method !== "POST")
      return failure(405, "method", `POST deliveries to /_hook/${fn}`, trace)

    const bytes = yield* bodyOf(request, FUNCTION_LIMITS.inputBytes)

    if (bytes.kind === "over")
      return failure(
        413,
        "invalid",
        `a delivery is at most ${FUNCTION_LIMITS.inputBytes / 1000} KB`,
        trace,
      )

    if (bytes.kind === "cut") return failure(400, "invalid", CUT_OFF, trace)

    const reqUrl = new URL(request.url, "http://openbelt.internal")
    const cbSig = reqUrl.searchParams.get("sig")
    const cbExpires = reqUrl.searchParams.get("expires")
    const cbKey = reqUrl.searchParams.get("key")

    const callback: CallbackParams | undefined =
      cbSig !== null || cbExpires !== null
        ? { key: cbKey, expires: cbExpires, sig: cbSig }
        : undefined

    const got = yield* deps.deliver({
      preview,
      fn,
      bytes: bytes.bytes,
      headers: request.headers,
      token,
      callback,
      trace,
    })

    const answered = HttpServerResponse.jsonUnsafe(got.body, {
      status: got.status,
      headers: { "x-openbelt-trace": trace, "x-openbelt-replayed": String(got.replayed) },
    })

    // A 503 ran nothing (busy, restarting, an openbelt.json this server can't read): senders that retry wait this long.
    const response =
      got.status === 503
        ? HttpServerResponse.setHeader(answered, "retry-after", String(RETRY_AFTER_S))
        : answered

    return got.run === null
      ? response
      : HttpServerResponse.setHeader(response, "x-openbelt-run", got.run)
  })

  const publicFetch = openHttpPublicHandler(base, {
    access: deps.access,
    storageFull: deps.storageFull,
    readAggregate: deps.readAggregate,
    file,
    linkPreview,
    webmcpRoute,
    db,
    socket,
    callRoute,
    httpRoute,
  })

  const fetch = Effect.gen(function* () {
    const { versions, dataOf } = deps.access()
    const request = yield* HttpServerRequest
    const trace = request.headers["x-openbelt-trace"] ?? "-"
    const full = request.headers["x-openbelt-path"] ?? ""
    const query = new URL(request.url, "http://app").searchParams
    const asker = askerOf(request.headers)

    if (asker.audience === "public") return yield* publicFetch(full, query, trace, asker)

    const under = previewOf(full)

    if (under === undefined && (full === "_preview" || full.startsWith("_preview/")))
      return HttpServerResponse.text("Not found.\n", { status: 404 })

    if (under !== undefined && under.rest === undefined) {
      return HttpServerResponse.redirect(
        `${encodeURIComponent(under.env)}/${query.size > 0 ? `?${query.toString()}` : ""}`,
        { status: 301 },
      )
    }

    const path = under === undefined ? full : (under.rest ?? "/").slice(1)
    const there = under === undefined ? undefined : yield* envVersion(under.env)

    const target: Target =
      under === undefined
        ? { kind: "live" }
        : there === undefined
          ? { kind: "outside", env: under.env }
          : { kind: "env", env: under.env, version: there }

    if (target.kind === "outside" && !DATA_ROUTE.test(path)) {
      const problem = envProblem(target.env)

      return HttpServerResponse.text(
        problem === undefined
          ? `"${name()}" isn't deployed into preview environment "${target.env}". Its live app is at / on this host. To try it in "${target.env}", ${joinHint(name(), target.env)}\n`
          : `${problem}\n`,
        { status: 404 },
      )
    }

    const env = target.kind === "env" ? target.env : undefined
    const data = yield* dataOf(env)
    const version = target.kind === "env" ? target.version : versions.liveName()

    const callerOrigin = request.headers["x-openbelt-origin"]

    if (path === "_shot" && target.kind === "live") return yield* shot(query, callerOrigin)

    if ((path === "_og" || path === "_og.png") && target.kind === "live")
      return yield* linkPreview(path === "_og.png", query, "workspace", callerOrigin)

    if (path === "_widget-preview") {
      const files = version === undefined ? undefined : (yield* versions.get(version))?.files
      const source = files?.has("widget.json") ? "static" : "query"

      if (source === "query" && !files?.has("functions/widget.js"))
        return failure(
          404,
          "missing",
          "Add widget.json or functions/widget.js to preview an iPhone widget",
          trace,
        )

      return HttpServerResponse.text(widgetPreview.replace("WIDGET_SOURCE", source), {
        contentType: "text/html; charset=utf-8",
        headers: {
          "cache-control": "no-store",
          "content-security-policy":
            "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self'; base-uri 'none'",
        },
      })
    }

    if (path === "_log") {
      return yield* browserLog(env === undefined ? "live" : `preview ${env}`, trace)
    }

    if (path === "_changes") {
      if (request.method !== "GET")
        return failure(
          405,
          "method",
          "read changes with GET /_changes?collection=<name>&since=<cursor>&wait=<seconds>",
          trace,
        )

      const collection = query.get("collection") ?? ""
      const problem = collectionProblem(collection)

      if (problem !== undefined) return failure(400, "invalid", problem, trace)

      const number = (key: string, min: number, max: number) => {
        const raw = query.get(key)

        if (raw === null || raw === "") return undefined

        const n = Number(raw)

        return Number.isInteger(n) && n >= min && n <= max ? n : Number.NaN
      }

      const since = number("since", 0, Number.MAX_SAFE_INTEGER)
      const wait = number("wait", 0, CHANGES_WAIT_MAX_S)
      const limit = number("limit", 1, MAX_LIMIT)

      if ([since, wait, limit].some((n) => Number.isNaN(n)))
        return failure(
          400,
          "invalid",
          `since is a cursor (a whole number, from the last answer), wait is 0-${CHANGES_WAIT_MAX_S} seconds and limit 1-${MAX_LIMIT}`,
          trace,
        )

      const caller = request.headers["x-openbelt-caller"]
      const via = caller === undefined || caller === name() ? "page" : `app:${caller}`

      return yield* respond(
        trace,
        deps.changesFor(
          env,
          {
            collection,
            since,
            waitMs: (wait ?? 0) * 1000,
            limit: limit ?? CHANGES_DEFAULT_LIMIT,
            viewer: meOf(asker.writer),
            via,
          },
          readerOf(asker),
        ),
      )
    }

    if (path === "_ws") {
      const since = Number(query.get("since") ?? "NaN")

      return yield* socket(
        env,
        data,
        Number.isInteger(since) ? since : undefined,
        version,
        query.get("batch") === "1",
        asker,
      )
    }

    const aggregateRoute = /^_aggregates\/([^/]+)$/.exec(path)

    if (aggregateRoute !== null) {
      if (request.method !== "GET" && request.method !== "HEAD")
        return failure(405, "method", "read aggregates with GET /_aggregates/<name>", trace)
      const aggregateName = decoded(aggregateRoute[1] ?? "")
      const problem = collectionProblem(aggregateName)

      if (problem !== undefined) return failure(400, "invalid", problem, trace)

      return yield* respond(
        trace,
        deps
          .readAggregate(env, aggregateName, readerOf(asker))
          .pipe(Effect.map((value) => value.result)),
      )
    }

    if (path === "_schedules" || path === "_schedules/") {
      if (request.method !== "GET") {
        return failure(
          405,
          "method",
          "GET /_schedules lists the app's live schedules and their last run",
          trace,
        )
      }

      return HttpServerResponse.jsonUnsafe(yield* deps.schedules())
    }

    if (path === "_db" || path === "_db/") {
      if (request.method !== "GET") {
        return failure(
          405,
          "method",
          "GET /_db lists the collections; /_db/<collection> adds",
          trace,
        )
      }

      return HttpServerResponse.jsonUnsafe(
        yield* deps.summaries(data, target.kind === "env" ? target.version : undefined),
      )
    }

    const hooked = /^_hook\/([^/]+)(?:\/([^/]+))?$/.exec(path)

    if (hooked !== null) {
      if (target.kind === "outside")
        return failure(
          404,
          "missing",
          `"${name()}" isn't deployed into preview environment "${target.env}", so it has no webhooks there: ${joinHint(name(), target.env)}`,
          trace,
        )

      return yield* hookRoute(
        target.kind === "env" ? target : undefined,
        decoded(hooked[1] ?? ""),
        hooked[2] === undefined ? undefined : decoded(hooked[2]),
        trace,
      )
    }

    if (path === "_webmcp")
      return webmcpRoute(
        settingsOf(yield* versions.config(version)),
        null,
        target.kind === "outside",
        trace,
        request.method,
      )

    const called = /^_fn\/([^/]*)$/.exec(path)

    if (called !== null) return yield* callRoute(target, decoded(called[1] ?? ""), trace, asker)

    if (path === "_http" || path === "_http/")
      return failure(404, "missing", "name an HTTP route: /_http/<function>", trace)

    const httpMatched = /^_http\/([^/]+)(\/.*)?$/.exec(path)

    if (httpMatched !== null)
      return yield* httpRoute(
        target,
        decoded(httpMatched[1] ?? ""),
        httpMatched[2] ?? "",
        trace,
        asker,
      )

    const route = /^_db\/([^/]*)(?:\/([^/]*))?$/.exec(path)

    if (route !== null) {
      const [, collection = "", id] = route

      if (request.method === "POST" || request.method === "PUT" || request.method === "PATCH") {
        const over = yield* deps.storageFull(trace)

        if (over !== undefined) return failure(507, "storage_full", over, trace)
      }

      return yield* db(
        target,
        data,
        decoded(collection),
        id === undefined ? undefined : decoded(id),
        query,
        trace,
        asker,
      )
    }

    return yield* file(
      path,
      trace,
      version,
      "workspace",
      target.kind === "live" ? openerOf(asker, request) : undefined,
    )
  })

  const webSocketMessage = Effect.fn(function* (ws: Runtime.Socket, message: string | ArrayBuffer) {
    if (!Predicate.isString(message)) return

    const tag = yield* ws.getAttachment(SocketTag).pipe(Effect.option)

    if (Option.isNone(tag)) return

    yield* deps.watched().message(ws, infoOf(tag.value), message)
  })

  const webSocketClose = Effect.fn(function* (ws: Runtime.Socket, code: number, reason: string) {
    deps.realtime.handler.onClose(ws)
    yield* deps.watched().closed(ws)
    // 1005 (no code given) and 1006 (dropped) can't be sent back: answer a plain close.
    yield* ws.close(code === 1005 || code === 1006 ? 1000 : code, reason)
  })

  return {
    fetch,
    webSocketMessage,
    webSocketClose,
  }
}
