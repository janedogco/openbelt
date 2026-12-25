import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import type { ListRange } from "./data.ts"
import {
  ANONYMOUS,
  type Actor,
  type AppConfig,
  type BatchWrite,
  collectionProblem,
  type Conflict,
  Denied,
  type Doc,
  docIdProblem,
  envDataset,
  type Json,
  Missing,
  type PublicBlock,
  Refused,
} from "@openbelt/model"
import { exposes } from "../../lib/public.ts"
import type { AppRealtime } from "./realtime.ts"
import { PUBLIC_RULE, UNREADABLE, VISITORS_CANT } from "@openbelt/model/rules"
import type { StoredConfig } from "./versions.ts"
import type { AppBase } from "./context.ts"
import {
  type Asker,
  bodyOf,
  BROWSER_LINES_PER_MINUTE,
  BROWSER_REPEAT_MS,
  browserName,
  CHECK_AGENT,
  type Dataset,
  decodeReport,
  decodeWhere,
  DOC_WRITES,
  failure,
  ifSeqOf,
  jsonBody,
  limitOf,
  LIST_USAGE,
  MAX_REPORT_BYTES,
  meOf,
  MISSING_HEADER,
  PUBLIC_WRITE_OPS,
  publicReads,
  type Reader,
  readerOf,
  respond,
  SEQ_HEADER,
  SocketTag,
  takes,
  type Target,
  toPage,
  webmcpTools,
} from "./shared.ts"

type HttpDataDeps = {
  readonly realtime: AppRealtime
  readonly configOf: (
    env: string | undefined,
  ) => Effect.Effect<StoredConfig, never, Runtime.HoldingTurn>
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
}

export const openHttpDataHandlers = (base: AppBase, deps: HttpDataDeps) => {
  const { config, name, masked, log } = base
  const { hiddenMs } = config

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
    const key = `${from} ${data} ${version ?? ""} ${kind} ${page} ${message} ${at ?? ""}`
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
        ? { writer: ANONYMOUS, rules: "public", testFor: null, groups: [] }
        : {
            writer: asker.writer,
            rules: "apply",
            testFor: asker.testFor ?? null,
            groups: asker.groups,
          }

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
            visitor: VISITORS_CANT.read,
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
            visitor: VISITORS_CANT[needs[0] ?? "update"],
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

    if (id === "_batch" && request.method === "POST") {
      return yield* respond(
        trace,
        Effect.gen(function* () {
          yield* takes(query, [], "adding a batch takes no parameters")

          const body = yield* jsonBody("an array of 1-500 documents to add")

          if (!Array.isArray(body) || body.length === 0 || body.length > 500) {
            return yield* new Refused({
              message:
                "POST /_db/<collection>/_batch takes a JSON array of 1 to 500 documents (all or none)",
            })
          }

          const writes: ReadonlyArray<BatchWrite> = body.map((item) => ({ op: "add", data: item }))
          const docs = yield* deps.writeMany(env, collection, writes, actor, trace)

          return asker.audience === "workspace" ? docs : yield* Effect.forEach(docs, wrote)
        }),
      )
    }

    if (id === undefined) {
      if (request.method === "GET") {
        // The data's seq before this read: every change up to it is in the page. The SDK's watch() reads while its socket opens
        // and compares this with the socket's hello, so a change between the two isn't lost (sdk.ts).
        const seq = data.seq()

        const listed = yield* respond(
          trace,
          Effect.gen(function* () {
            yield* takes(query, ["limit", "cursor", "where", "orderBy", "search"], LIST_USAGE)

            const limit = yield* limitOf(query.get("limit"))
            const rawWhere = query.get("where")
            let where: Readonly<Record<string, Json>> | undefined

            if (rawWhere !== null) {
              const parsed = decodeWhere(rawWhere)

              if (Option.isNone(parsed)) {
                return yield* new Refused({
                  message: 'where must be a JSON object, e.g. where={"status":"open"}',
                })
              }

              where = parsed.value
            }

            const page = yield* deps.list(env, reader, collection, {
              limit,
              cursor: query.get("cursor") ?? undefined,
              where,
              orderBy: query.get("orderBy") ?? undefined,
              search: query.get("search") ?? undefined,
            })

            return { ...page, docs: page.docs.map(shown) }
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

    const viewerEmail = asker.audience === "workspace" ? meOf(asker.writer) : null

    deps.realtime.register(ws, base.workspaceId() ?? "", {
      dataset,
      audience: asker.audience,
      email: viewerEmail,
      name: asker.audience === "workspace" && viewerEmail !== null ? asker.writer.name : null,
    })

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
      JSON.stringify({
        type: "hello",
        binary: true,
        seq: data.seq(),
        version: version ?? null,
        hiddenMs,
      }),
    )

    return response
  })

  return { webmcpRoute, browserLog, db, socket }
}
