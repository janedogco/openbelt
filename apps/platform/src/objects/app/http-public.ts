import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import { sizeOf } from "../../lib/files.ts"
import { contractOf, type Missing, type Refused } from "@openbelt/model"
import { PUBLIC_DATA_SHARE } from "../../lib/rate.ts"
import type { AppBase, AppDataAccess } from "./context.ts"
import type { openHttpDataHandlers } from "./http-data.ts"
import type { openHttpFileHandlers } from "./http-files.ts"
import {
  type Asker,
  decoded,
  failure,
  openerOf,
  overMessage,
  previewOf,
  type Reader,
  readerOf,
  respond,
  type Target,
} from "./shared.ts"

type HttpFileHandlers = ReturnType<typeof openHttpFileHandlers>

type HttpDataHandlers = ReturnType<typeof openHttpDataHandlers>

type HttpPublicDeps = {
  readonly access: () => AppDataAccess
  readonly storageFull: (
    trace: string,
  ) => Effect.Effect<string | undefined, never, Runtime.HoldingTurn>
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
  readonly file: HttpFileHandlers["file"]
  readonly linkPreview: HttpFileHandlers["linkPreview"]
  readonly webmcpRoute: HttpDataHandlers["webmcpRoute"]
  readonly db: HttpDataHandlers["db"]
  readonly socket: HttpDataHandlers["socket"]
  readonly callRoute: (
    target: Target,
    fn: string,
    trace: string,
    asker: Asker,
  ) => Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    never,
    HttpServerRequest | Runtime.HoldingTurn
  >
  readonly httpRoute: (
    target: Target,
    fn: string,
    subpath: string,
    trace: string,
    asker: Asker,
  ) => Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    never,
    HttpServerRequest | Runtime.HoldingTurn
  >
}

export const openHttpPublicHandler = (base: AppBase, deps: HttpPublicDeps) => {
  const { sql, name, log, publicBudget, fullLogged } = base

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
    const cap = base.appLimits.data().bytes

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
      return yield* deps.linkPreview(full === "_og.png", query, "public")

    if (full === "_webmcp")
      return deps.webmcpRoute(stored.config, stored.config.public, false, trace, request.method)

    const target: Target = { kind: "live" }
    const writes = request.method !== "GET" && request.method !== "HEAD"
    const called = /^_fn\/([^/]*)$/.exec(full)
    const httpMatched = /^_http\/([^/]+)(\/.*)?$/.exec(full)
    const route = /^_db\/([^/]+)(?:\/([^/]*))?$/.exec(full)
    const aggregate = /^_aggregates\/([^/]+)$/.exec(full)
    const fn = called === null ? undefined : decoded(called[1] ?? "")
    const httpFn = httpMatched === null ? undefined : decoded(httpMatched[1] ?? "")
    const httpSubpath = httpMatched?.[2] ?? ""

    const grows =
      (route !== null &&
        (request.method === "POST" || request.method === "PUT" || request.method === "PATCH")) ||
      (fn !== undefined && contractOf(stored.config, fn)?.kind !== "query") ||
      (httpFn !== undefined && writes)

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
        ? deps.callRoute(target, fn, trace, asker)
        : httpFn !== undefined
          ? deps.httpRoute(target, httpFn, httpSubpath, trace, asker)
          : route !== null && writes
            ? deps.db(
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

      return yield* deps.socket(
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

      return yield* deps.db(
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

    return yield* deps.file(full, trace, version, "public", openerOf(asker, request))
  })

  return publicFetch
}
