import * as Runtime from "../runtime/index.ts"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Result from "effect/Result"
import { aboutOf, cardTags, nameOfSlug } from "../cards.ts"
import { MAX_LIMIT } from "../data.ts"
import { sizeOf } from "../files.ts"
import { type Caller, FUNCTION_LIMITS } from "../functions.ts"
import { appUrl } from "../hosts.ts"
import {
  ANONYMOUS,
  type Actor,
  type AppConfig,
  type BatchWrite,
  type ChangePage,
  collectionProblem,
  type CollectionSummary,
  type Conflict,
  contractOf,
  Denied,
  type Doc,
  docIdProblem,
  envDataset,
  envProblem,
  Missing,
  type PublicBlock,
  type Refused,
  type RunAuthority,
} from "../model.ts"
import { type Audience, exposes, publicUrl } from "../public.ts"
import { PUBLIC_DATA_SHARE } from "../rate.ts"
import { INSERTED_HEADER, PAGE_TAGS_VERSION, withPageStyle, withReporter } from "../reporter.ts"
import { PUBLIC_RULE, UNREADABLE } from "../rules.ts"
import type { Opener } from "../usage.ts"
import { fromLaterOpenBelt, settingsOf, type StoredConfig } from "../versions.ts"
import type { AppBase, AppDataAccess, AppLive, AppShots } from "./context.ts"
import {
  type Asker,
  askerOf,
  autoUpdateOf,
  bodyOf,
  BROWSER_LINES_PER_MINUTE,
  BROWSER_REPEAT_MS,
  browserName,
  CHANGES_DEFAULT_LIMIT,
  CHANGES_WAIT_MAX_S,
  CHECK_AGENT,
  contentType,
  CUT_OFF,
  DATA_ROUTE,
  type Dataset,
  decodeInput,
  decodeReport,
  decoded,
  type Delivered,
  DOC_WRITES,
  failure,
  ifSeqOf,
  infoOf,
  isFunctionName,
  joinHint,
  jsonBody,
  limitOf,
  LIST_USAGE,
  lists,
  MAX_REPORT_BYTES,
  meOf,
  MISSING_HEADER,
  navigates,
  noPublicFunction,
  openerOf,
  opensPage,
  type Outcome,
  overMessage,
  previewOf,
  PUBLIC_WRITE_OPS,
  publicHides,
  publicReads,
  type Reader,
  readerOf,
  respond,
  RETRY_AFTER_S,
  type RunSpec,
  SEQ_HEADER,
  servedAt,
  SocketTag,
  takes,
  type Target,
  themeOf,
  toPage,
  webmcpTools,
  type CardText,
} from "./shared.ts"

export type HttpHandlersDeps = {
  readonly access: () => AppDataAccess
  readonly shots: () => AppShots
  readonly watched: () => AppLive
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
  readonly readable: (
    env: string | undefined,
    reader: Reader,
    docs: ReadonlyArray<Doc>,
  ) => Effect.Effect<Array<Doc>, never, Runtime.HoldingTurn>
  readonly summaries: (
    data: Dataset,
    version?: string,
  ) => Effect.Effect<Array<CollectionSummary>, never, Runtime.HoldingTurn>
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
  readonly deliver: (delivery: {
    readonly preview: { readonly env: string; readonly version: string } | undefined
    readonly fn: string
    readonly bytes: Uint8Array<ArrayBuffer>
    readonly headers: Readonly<Record<string, string | undefined>>
    readonly token: string | undefined
    readonly trace: string
  }) => Effect.Effect<Delivered, never, Runtime.HoldingTurn>
}

export const openHttpHandlers = (base: AppBase, deps: HttpHandlersDeps) => {
  const { sql, config, name, masked, log, pageOpened, envVersion, publicBudget, fullLogged } = base

  const { publicHost, hiddenMs } = config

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

    const got = yield* deps.deliver({
      preview,
      fn,
      bytes: bytes.bytes,
      headers: request.headers,
      token,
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

  /**
   * A file of the live version for anyone on the public host: how the app works inside (openbelt.json, skills/, functions/) isn't
   * theirs, the page gets no error reporter (the public host takes no /_log), and a miss isn't written to the app's log.
   */
  const publicFile = Effect.fnUntraced(function* (
    manifest: NonNullable<Effect.Success<ReturnType<AppDataAccess["versions"]["get"]>>>,
    path: string,
    filename: string,
    opener: Opener | undefined,
  ) {
    const { versions } = deps.access()
    const request = yield* HttpServerRequest

    const served = publicHides(filename)
      ? undefined
      : servedAt(path, (f) => !publicHides(f) && manifest.files.has(f), navigates(request))

    const entry = served === undefined ? undefined : manifest.files.get(served.file)
    const bytes = entry === undefined ? undefined : yield* versions.body(entry.hash)

    if (served === undefined || entry === undefined || bytes === undefined)
      return HttpServerResponse.text("Not found.\n", { status: 404 })

    const type = contentType(served.file)
    const page = opensPage(type, request)
    const baseHref = served.base

    if (opener !== undefined && page) yield* pageOpened(opener)

    const headers = {
      "cache-control": "no-cache",
      "x-openbelt-version": manifest.version,
      vary: "Sec-Fetch-Dest",
    }

    return page
      ? HttpServerResponse.uint8Array(
          new TextEncoder().encode(withPageStyle(new TextDecoder().decode(bytes), baseHref)),
          {
            contentType: type,
            headers: {
              ...headers,
              etag: `"${entry.hash}-page${(baseHref ?? "").length / 3}-${PAGE_TAGS_VERSION}"`,
            },
          },
        )
      : HttpServerResponse.uint8Array(bytes, {
          contentType: type,
          headers: { ...headers, etag: `"${entry.hash}"` },
        })
  })

  const file = Effect.fnUntraced(function* (
    path: string,
    trace: string,
    version: string | undefined,
    audience: Audience,
    opener: Opener | undefined,
  ) {
    const { versions } = deps.access()
    const manifest = version === undefined ? undefined : yield* versions.get(version)

    if (manifest === undefined) {
      return HttpServerResponse.text("This app has no deployed version yet.\n", {
        status: 404,
      })
    }

    const filename = path === "" || path.endsWith("/") ? `${path}index.html` : path

    if (audience === "public") return yield* publicFile(manifest, path, filename, opener)
    const openbelt = yield* versions.config(manifest.version)
    const request = yield* HttpServerRequest

    const hiddenFunctionFile = (filePath: string) => {
      const fn = /^functions\/([^/]+)\.js$/.exec(filePath)?.[1]

      if (fn !== undefined && openbelt.kind === "read" && lists(openbelt.config, fn))
        return { kind: "listed" as const, fn, filePath }

      if (filePath.startsWith("functions/") && fromLaterOpenBelt(openbelt))
        return { kind: "later" as const, filePath }

      return undefined
    }

    const served = servedAt(path, (f) => manifest.files.has(f), navigates(request))
    const blocked = hiddenFunctionFile(served?.file ?? filename)

    if (blocked?.kind === "listed") {
      return HttpServerResponse.text(
        `Not found: ${blocked.filePath} is the function "${blocked.fn}", which runs on OpenBelt: pages call it with db.fn("${blocked.fn}", input) from /sdk.js\n`,
        { status: 404 },
      )
    }

    if (blocked?.kind === "later") {
      yield* log(
        "warn",
        trace,
        `404 ${blocked.filePath}: functions/ under a later OpenBelt's openbelt.json`,
      )

      return HttpServerResponse.text(
        `Not found: ${blocked.filePath}: this app's openbelt.json is a later OpenBelt's, and its functions/ files may be server code, which is never served. Deploy the app again to serve functions/ as files.\n`,
        { status: 404 },
      )
    }

    const entry = served === undefined ? undefined : manifest.files.get(served.file)

    if (entry === undefined) {
      yield* log("warn", trace, `404 ${filename} (version ${manifest.version})`)

      return HttpServerResponse.text(`Not found: ${filename}\n`, { status: 404 })
    }

    const bytes = yield* versions.body(entry.hash)

    if (bytes === undefined) {
      yield* log(
        "error",
        trace,
        `version ${manifest.version} lists ${filename} but its bytes are missing`,
      )

      return HttpServerResponse.text("Internal error: a file of this version is missing\n", {
        status: 500,
      })
    }

    const type = contentType(served?.file ?? filename)

    const shown = {
      theme: themeOf(request),
      autoUpdate: autoUpdateOf(request),
      base: served?.base ?? null,
    }

    if (opener !== undefined && opensPage(type, request)) yield* pageOpened(opener)

    const page = opensPage(type, request)
      ? withReporter(new TextDecoder().decode(bytes), manifest.version, shown)
      : undefined

    const headers = {
      "cache-control": "no-cache",
      "x-openbelt-version": manifest.version,
      vary: "Sec-Fetch-Dest",
      etag: `"${entry.hash}"`,
    }

    if (page === undefined)
      return HttpServerResponse.uint8Array(bytes, { contentType: type, headers })

    const { line, column, length } = page.inserted

    return HttpServerResponse.uint8Array(new TextEncoder().encode(page.html), {
      contentType: type,
      headers: {
        ...headers,
        [INSERTED_HEADER]: `${line}:${column}:${length}`,
        // What OpenBelt adds stays last: a page's ETag from before a change to it (sdk-preload) is then the same with another end.
        etag: `"${entry.hash}-${manifest.version}-${shown.theme}-${shown.autoUpdate ? 1 : 0}-${(shown.base ?? "").length / 3}-${PAGE_TAGS_VERSION}"`,
      },
    })
  })

  const overPublicBudget = Effect.fnUntraced(function* (
    path: string,
    trace: string,
    address: string | undefined,
  ) {
    const over = publicBudget.charge(address)

    if (over === undefined) return undefined

    Runtime.recordRefused("rate", "public")

    const minute = Math.floor(Date.now() / 60_000)

    if (fullLogged.get(`public-rate ${over.whose}`) !== minute) {
      fullLogged.set(`public-rate ${over.whose}`, minute)
      yield* log(
        "warn",
        trace,
        `refused /${path} from the public host (and others this minute): ${overMessage(over)}`,
      )
    }

    return HttpServerResponse.jsonUnsafe(
      {
        error: `${overMessage(over)}; try again in ${over.retryAfter} s`,
        code: "rate_limited",
        trace,
      },
      { status: 429, headers: { "retry-after": String(over.retryAfter) } },
    )
  })

  /** Past OPENBELT_PUBLIC_DATA_SHARE of its data cap, an app takes no new or changed documents from the public host. */
  const overPublicShare = Effect.fnUntraced(function* (trace: string) {
    const cap = Runtime.dataLimits.app

    if (cap === 0) return undefined

    const [row] = yield* (yield* sql.exec<{ n: number }>(
      "SELECT (page_count - freelist_count) * page_size AS n FROM pragma_page_count(), pragma_freelist_count(), pragma_page_size()",
    )).toArray()

    const bytes = row?.n ?? 0
    const share = Math.floor((cap * PUBLIC_DATA_SHARE) / 100)

    if (bytes < share) return undefined

    Runtime.recordRefused("storage", "public")

    const message = `"${name()}" holds ${sizeOf(bytes)}, past the ${PUBLIC_DATA_SHARE}% of its ${sizeOf(cap)} data cap that the public host may fill (OPENBELT_PUBLIC_DATA_SHARE). Nothing was written; its members still can. Delete documents it no longer needs to take writes from the public host again.`

    const minute = Math.floor(Date.now() / 60_000)

    if (fullLogged.get("public-share") !== minute) {
      fullLogged.set("public-share", minute)
      yield* log(
        "warn",
        trace,
        `a write from the public host was refused (and others this minute): ${message}`,
      )
    }

    return failure(507, "storage_full", message, trace)
  })

  /** GET /_webmcp: the functions a page may call, as WebMCP tools (webmcpTools). */
  const webmcpRoute = (
    appConfig: AppConfig,
    published: PublicBlock | null,
    outside: boolean,
    trace: string,
    method: string,
  ) =>
    method === "GET" || method === "HEAD"
      ? HttpServerResponse.jsonUnsafe(webmcpTools(appConfig, name(), published, outside))
      : failure(405, "method", "GET /_webmcp lists the functions this page may call", trace)

  const reports = { minute: 0, count: 0, last: new Map<string, number>() }

  const browserLog = Effect.fnUntraced(function* (data: string, trace: string) {
    const request = yield* HttpServerRequest
    const body = yield* bodyOf(request, MAX_REPORT_BYTES)

    if (request.headers["x-openbelt-readonly"] === "1")
      return failure(
        423,
        "check_readonly",
        "check_app is read-only (readonly: true): browser logs are blocked",
        trace,
      )

    if (request.method !== "POST") {
      return failure(
        405,
        "method",
        "POST a report: the page's error reporter does this for you",
        trace,
      )
    }

    const report =
      body.kind === "read" ? decodeReport(new TextDecoder().decode(body.bytes)) : Option.none()

    if (Option.isNone(report)) {
      return failure(
        400,
        "invalid",
        `a report is JSON {kind, message, page, at?, version?, trace?}, under ${MAX_REPORT_BYTES} bytes`,
        trace,
      )
    }

    const { kind, message, page, at, version } = report.value
    const now = Date.now()
    const minute = Math.floor(now / 60_000)
    // A check's report doesn't hide the same error from a person's browser, nor the other way round.
    const from = CHECK_AGENT.test(request.headers["user-agent"] ?? "") ? "check" : "page"
    const key = `${from} ${kind} ${page} ${message} ${at ?? ""}`
    const seen = reports.last.get(key)

    if (minute !== reports.minute) {
      reports.minute = minute
      reports.count = 0
    }

    if (
      reports.count >= BROWSER_LINES_PER_MINUTE ||
      (seen !== undefined && now - seen < BROWSER_REPEAT_MS)
    ) {
      return HttpServerResponse.empty({ status: 204 })
    }

    reports.count += 1
    reports.last.set(key, now)

    if (reports.last.size > 500) reports.last.clear()

    const agent = request.headers["user-agent"] ?? ""

    const sdkTrace = /^[a-z0-9]{1,40}$/.test(report.value.trace ?? "")
      ? report.value.trace
      : undefined

    const where = at === undefined || at === "" ? "" : ` (${at.slice(0, 200)})`

    const served = /^[a-z0-9]{1,40}$/.test(version ?? "") ? version : "unknown"

    yield* log(
      "error",
      CHECK_AGENT.exec(agent)?.[1] ?? sdkTrace ?? trace,
      `browser error on ${page.slice(0, 200)}: ${message.slice(0, 1000)}${where} (${browserName(agent)}, version ${served}, ${data})`,
    )

    return HttpServerResponse.empty({ status: 204 })
  })

  const db = Effect.fnUntraced(function* (
    target: Target,
    data: Dataset,
    collection: string,
    id: string | undefined,
    query: URLSearchParams,
    trace: string,
    asker: Asker,
  ) {
    const request = yield* HttpServerRequest

    const actor: Actor =
      asker.audience === "public"
        ? { writer: ANONYMOUS, rules: "public", testFor: null }
        : { writer: asker.writer, rules: "apply", testFor: asker.testFor ?? null }

    const reader = readerOf(asker)
    const shown = asker.audience === "public" ? masked : <D extends Doc>(doc: D) => doc
    const env = target.kind === "env" ? target.env : undefined

    // What a write answers: on the public host, the document only when anyone may read it there (the list and the rules), else
    // its id and seq, so an op listed without "read" never shows what was written over or deleted.
    const wrote = Effect.fnUntraced(function* (doc: Doc) {
      if (asker.audience === "workspace") return doc

      return (yield* deps.mayRead(env, reader, doc)) ? masked(doc) : { id: doc.id, seq: doc.seq }
    })

    const problem =
      collectionProblem(collection) ?? (id === undefined ? undefined : docIdProblem(id))

    if (problem !== undefined) return failure(400, "invalid", problem, trace)

    const openbelt = yield* deps.configOf(env)

    if (openbelt.kind === "unreadable") {
      yield* log("warn", trace, `refused ${request.method} ${collection}: ${openbelt.problem}`)

      return yield* respond(
        trace,
        Effect.fail(
          new Denied({
            message: openbelt.problem,
            rule: UNREADABLE,
            hint: "deploy the app again (deploy_app) so this OpenBelt can read its openbelt.json",
          }),
        ),
      )
    }

    if (
      asker.audience === "public" &&
      (request.method === "GET" || request.method === "HEAD") &&
      !publicReads(openbelt, collection)
    ) {
      return yield* respond(
        trace,
        Effect.fail(
          new Denied({
            message: `denied by ${PUBLIC_RULE}: it doesn't list "read" for ${collection}`,
            rule: PUBLIC_RULE,
            hint: 'openbelt.json "public".collections lists what anyone may do in each collection; nothing else is reachable from the public host',
          }),
        ),
      )
    }

    const published = openbelt.config.public

    const needs = PUBLIC_WRITE_OPS.get(request.method) ?? []

    // Before any document is looked up: an op the list doesn't name is refused the same whether the id exists or not.
    if (
      asker.audience === "public" &&
      needs.length > 0 &&
      (published === undefined || !needs.some((op) => exposes(published, collection, op)))
    ) {
      return yield* respond(
        trace,
        Effect.fail(
          new Denied({
            message: `denied by ${PUBLIC_RULE}: it doesn't list ${needs.map((op) => `"${op}"`).join(" or ")} for ${collection}`,
            rule: PUBLIC_RULE,
            hint: 'openbelt.json "public".collections lists what anyone may do in each collection; nothing else is reachable from the public host',
          }),
        ),
      )
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      const refused = yield* deps.writeProblem(target, collection)

      if (refused !== undefined) {
        yield* log("warn", trace, `refused ${request.method} ${collection}: ${refused.message}`)

        return failure(403, refused.code, refused.message, trace)
      }
    }

    if (id === undefined) {
      if (request.method === "GET") {
        // The data's seq before this read: every change up to it is in the page. The SDK's watch() reads while its socket opens
        // and compares this with the socket's hello, so a change between the two isn't lost (sdk.ts).
        const seq = data.seq()

        const listed = yield* respond(
          trace,
          Effect.gen(function* () {
            yield* takes(query, ["limit", "cursor"], LIST_USAGE)

            const limit = yield* limitOf(query.get("limit"))

            const page = yield* data.list(collection, {
              limit,
              cursor: query.get("cursor") ?? undefined,
            })

            return { ...page, docs: (yield* deps.readable(env, reader, page.docs)).map(shown) }
          }),
        )

        return listed.status === 200
          ? HttpServerResponse.setHeader(listed, SEQ_HEADER, String(seq))
          : listed
      }

      if (request.method === "POST") {
        return yield* respond(
          trace,
          Effect.gen(function* () {
            yield* takes(query, [], "adding takes no parameters")

            const doc = yield* jsonBody("the document to add")

            return yield* wrote(
              yield* deps.writeOne(env, collection, { op: "add", data: doc }, actor, trace),
            )
          }),
        )
      }

      return failure(
        405,
        "method",
        `use GET to list or POST to add; /_db/${collection}/<id> reads and changes one document`,
        trace,
      )
    }

    if (request.method === "GET") {
      const missingIsNull = request.headers[MISSING_HEADER] === "null"

      return yield* respond(
        trace,
        Effect.gen(function* () {
          yield* takes(query, [], "reading one document takes no parameters")

          const stored = yield* data.get(collection, id)

          const doc =
            stored !== null && (yield* deps.mayRead(env, reader, stored)) ? shown(stored) : null

          if (doc === null && !missingIsNull) {
            return yield* new Missing({
              message: `there's no document "${id}" in ${collection}`,
            })
          }

          return doc
        }),
      ).pipe(
        Effect.map((response) =>
          missingIsNull ? HttpServerResponse.setHeader(response, MISSING_HEADER, "null") : response,
        ),
      )
    }

    const change = DOC_WRITES.get(request.method)

    if (change !== undefined) {
      return yield* respond(
        trace,
        Effect.gen(function* () {
          yield* takes(query, ["ifSeq"], change.usage)

          const ifSeq = yield* ifSeqOf(query.get("ifSeq"))
          const body = change.body === undefined ? null : yield* jsonBody(change.body)

          return yield* wrote(
            yield* deps.writeOne(env, collection, change.write(id, ifSeq, body), actor, trace),
          )
        }),
      )
    }

    return failure(405, "method", "use GET, PUT, PATCH or DELETE on a document", trace)
  })

  const socket = Effect.fnUntraced(function* (
    env: string | undefined,
    data: Dataset,
    since: number | undefined,
    version: string | undefined,
    batching: boolean,
    asker: Asker,
  ) {
    const request = yield* HttpServerRequest
    const dataset = env === undefined ? "live" : envDataset(env)
    const reader = readerOf(asker)
    const caller = request.headers["x-openbelt-caller"]

    const via =
      asker.audience === "public" || caller === undefined || caller === name()
        ? "page"
        : `app:${caller}`

    const [response, ws] = yield* Runtime.upgrade({ batching })

    yield* ws
      .setAttachment(
        SocketTag,
        asker.audience === "public"
          ? {
              dataset,
              audience: "public",
              viewer: null,
              via,
              watching: [],
              env: null,
              address: asker.address ?? null,
            }
          : {
              dataset,
              audience: "workspace",
              viewer: meOf(asker.writer),
              name: asker.writer.name,
              groups: asker.groups,
              via,
              watching: [],
              env: env ?? null,
            },
      )
      .pipe(Effect.orDie)

    if (since !== undefined && since < data.resetAt()) {
      yield* ws.send(JSON.stringify({ type: "reload", version: null }))

      return response
    }

    if (since !== undefined) {
      yield* data.replay(since, (change) =>
        Effect.flatMap(deps.mayRead(env, reader, change.doc), (ok) => {
          const out = toPage(change)

          return ok
            ? ws.send(
                JSON.stringify({
                  type: "change",
                  ...out,
                  doc: asker.audience === "public" ? masked(out.doc) : out.doc,
                }),
              )
            : Effect.void
        }),
      )
    }

    yield* ws.send(
      JSON.stringify({ type: "hello", seq: data.seq(), version: version ?? null, hiddenMs }),
    )

    return response
  })

  // The home page asks for the pictures of the cards it shows, and only those: one with none (or not tried for a while) is booked
  // again here, and one of an older format (light only, or 800×500) is taken again as pictures are taken now.
  const shot = Effect.fnUntraced(function* (query: URLSearchParams) {
    const shots = deps.shots()
    const taken = yield* shots.get()

    if (taken === undefined) yield* shots.missing()
    else yield* shots.outdated()

    if (taken === undefined) {
      return HttpServerResponse.text(`${name()} has no picture yet.\n`, {
        status: 404,
        headers: { "cache-control": "no-store" },
      })
    }

    const dark = query.get("theme") === "dark" ? taken.dark : undefined

    return HttpServerResponse.uint8Array(dark ?? taken.image, {
      contentType: "image/webp",
      headers: {
        "x-openbelt-theme": dark === undefined ? "light" : "dark",
        "cache-control":
          query.get("v") === taken.at ? "private, max-age=31536000, immutable" : "no-cache",
        "x-openbelt-version": taken.version,
        "x-openbelt-taken": taken.at,
      },
    })
  })

  // A link previewer (Slack, iMessage, X), which never signs in. On the workspace host: the app's own card and line if openbelt.json
  // says "card": "public", else the workspace's private one. On the public host the app is anyone's already, so always its own, and
  // never the private one. The gateway sends it here (_og for a page, _og.png for the image).
  const linkPreview = Effect.fnUntraced(function* (
    image: boolean,
    query: URLSearchParams,
    audience: Audience,
  ) {
    const { versions } = deps.access()
    const shots = deps.shots()
    const taken = yield* shots.get()
    const text = yield* deps.cardText()

    // No card yet, or one of an older version (a live switch that booked no picture): take one.
    if (taken?.cards === undefined || taken.version !== versions.liveName()) yield* shots.missing()
    else yield* shots.outdated()

    const own = audience === "public" || text?.config.card === "public"
    // Only a card drawn from the live version: one from an older (maybe private) version shows what that one had.
    const shown = own && taken?.version === versions.liveName()

    if (image) {
      const cards = taken?.cards

      if (cards === undefined || taken === undefined || (audience === "public" && !shown))
        return HttpServerResponse.text(`${name()} has no link preview card yet.\n`, {
          status: 404,
          headers: { "cache-control": "no-store" },
        })

      return HttpServerResponse.uint8Array(shown ? cards.card : cards.private, {
        contentType: "image/jpeg",
        headers: {
          "cache-control":
            query.get("v") === `${taken.at}${shown ? "" : "-p"}`
              ? "public, max-age=31536000, immutable"
              : "public, max-age=300",
        },
      })
    }

    const workspace = text?.workspace ?? ""

    const url =
      text === undefined
        ? ""
        : audience === "public"
          ? publicUrl(text.origin, name(), workspace, publicHost)
          : appUrl(text.origin, name())

    const title = text?.config.title ?? taken?.cards?.title ?? nameOfSlug(name())
    // The app's own words: on the public host always, on the workspace host only beside its own card.
    const words = audience === "public" || shown

    return HttpServerResponse.text(
      cardTags({
        url,
        title: words ? title : `An app in ${workspace}`,
        description: words
          ? aboutOf(title, text?.description ?? "")
          : `Sign in with your ${workspace} account to open it.`,
        image:
          taken?.cards === undefined || url === "" || (audience === "public" && !shown)
            ? null
            : `${url}_og.png?v=${encodeURIComponent(`${taken.at}${shown ? "" : "-p"}`)}`,
      }),
      {
        contentType: "text/html; charset=utf-8",
        headers: { "cache-control": "public, max-age=300" },
      },
    )
  })

  /**
   * The public host's requests (gateway.ts publicRoute), from anyone, who is nobody: the live version's files and what its openbelt.json
   * "public" names, only while it has one. Never a preview, the browser's log, uploads or OpenBelt's own routes.
   */
  const publicFetch = Effect.fnUntraced(function* (
    full: string,
    query: URLSearchParams,
    trace: string,
    asker: Asker,
  ) {
    const { live, versions } = deps.access()
    const request = yield* HttpServerRequest
    const version = versions.liveName()
    const stored = yield* versions.config()

    if (
      version === undefined ||
      stored.kind !== "read" ||
      stored.config.public === undefined ||
      previewOf(full) !== undefined
    )
      return HttpServerResponse.text("Not found.\n", { status: 404 })

    if (full === "_og" || full === "_og.png")
      return yield* linkPreview(full === "_og.png", query, "public")

    if (full === "_webmcp")
      return webmcpRoute(stored.config, stored.config.public, false, trace, request.method)

    const target: Target = { kind: "live" }
    const writes = request.method !== "GET" && request.method !== "HEAD"
    const called = /^_fn\/([^/]*)$/.exec(full)
    const route = /^_db\/([^/]+)(?:\/([^/]*))?$/.exec(full)
    const aggregate = /^_aggregates\/([^/]+)$/.exec(full)
    const fn = called === null ? undefined : decoded(called[1] ?? "")

    const grows =
      (route !== null &&
        (request.method === "POST" || request.method === "PUT" || request.method === "PATCH")) ||
      (fn !== undefined && contractOf(stored.config, fn)?.kind !== "query")

    if (grows) {
      const capped = yield* deps.storageFull(trace)

      if (capped !== undefined) return failure(507, "storage_full", capped, trace)

      const share = yield* overPublicShare(trace)

      if (share !== undefined) return share
    }

    if (route !== null && writes && request.headers["x-openbelt-readonly"] === "1")
      return failure(
        423,
        "check_readonly",
        "check_app is read-only (readonly: true): this write was blocked and nothing was saved",
        trace,
      )

    const charged =
      fn !== undefined
        ? callRoute(target, fn, trace, asker)
        : route !== null && writes
          ? db(
              target,
              live,
              decoded(route[1] ?? ""),
              route[2] === undefined ? undefined : decoded(route[2]),
              query,
              trace,
              asker,
            )
          : undefined

    if (charged !== undefined) {
      const address = asker.audience === "public" ? asker.address : undefined
      const over = yield* overPublicBudget(full, trace, address)

      if (over !== undefined) return over

      const answer = yield* charged

      // Refused before any work was done (no such function, an op or collection "public" doesn't list, the rules, a bad body): free.
      // A 423 (check_readonly) comes after the function ran, so it counts.
      if (answer.status >= 400 && answer.status < 500 && answer.status !== 423)
        publicBudget.refund(address)

      return answer
    }

    if (full === "_ws") {
      const since = Number(query.get("since") ?? "NaN")

      return yield* socket(
        undefined,
        live,
        Number.isInteger(since) ? since : undefined,
        version,
        query.get("batch") === "1",
        asker,
      )
    }

    if (aggregate !== null && request.method === "GET")
      return yield* respond(
        trace,
        deps
          .readAggregate(undefined, decoded(aggregate[1] ?? ""), readerOf(asker))
          .pipe(Effect.map((value) => value.result)),
      )

    if (route !== null) {
      const [, collection = "", id] = route

      return yield* db(
        target,
        live,
        decoded(collection),
        id === undefined ? undefined : decoded(id),
        query,
        trace,
        asker,
      )
    }

    if (full.startsWith("_")) return HttpServerResponse.text("Not found.\n", { status: 404 })

    return yield* file(full, trace, version, "public", openerOf(asker, request))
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

    if (path === "_shot" && target.kind === "live") return yield* shot(query)

    if ((path === "_og" || path === "_og.png") && target.kind === "live")
      return yield* linkPreview(path === "_og.png", query, "workspace")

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
