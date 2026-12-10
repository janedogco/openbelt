// A CDN in front of the public host (docs/running.md, "Public apps behind a CDN"): a public app's files, its /sdk.js and the page the
// OpenBelt bar frames (public.ts FRAMED_QUERY) are kept at the edge for EDGE_SECONDS (CDN-Cache-Control; browsers still ask each time, by
// Cache-Control), and each time the app goes live its public name is purged, so a deploy shows at once. The purge is dispatched through
// registered CDN purger plugins (default: built-in cdn-cloudflare@50 when OPENBELT_CDN_TOKEN and OPENBELT_CDN_ZONE are set); external
// plugins can register higher-priority purgers via host.cdn.registerPurger / host.onCdnPurger without configuring Cloudflare.
import * as Runtime from "@openbelt/runtime"
import * as Cause from "effect/Cause"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import type { HttpServerResponse } from "effect/http"
import { EDGE_SECONDS, type CdnPurgerConfig } from "../plugins/contracts/index.ts"
import { platformPlugins } from "../plugins/kernel/index.ts"

export { EDGE_SECONDS }

const PURGE_TIMEOUT = "10 seconds"

export type Purger = CdnPurgerConfig

export const PURGER = Config.all({
  token: Config.Redacted("OPENBELT_CDN_TOKEN").pipe(Config.option),
  zone: Config.String("OPENBELT_CDN_ZONE").pipe(Config.withDefault("")),
  api: Config.String("OPENBELT_CDN_API").pipe(
    Config.withDefault("https://api.cloudflare.com/client/v4"),
  ),
}).pipe(
  Config.map(({ token, zone, api }): Purger => {
    if (Option.isNone(token) || Redacted.value(token.value) === "") return { kind: "off" }

    if (zone === "")
      throw new Error(
        "OPENBELT_CDN_TOKEN is set but OPENBELT_CDN_ZONE isn't: set it to the Cloudflare zone id of OPENBELT_PUBLIC_HOST",
      )

    return { kind: "cloudflare", token: token.value, zone, api }
  }),
)

/**
 * A public answer the edge may keep: a 200 to a GET or HEAD for one of the app's own files (not /_...). Not a page at its own address,
 * whose answer depends on who asks (a link previewer gets the card, a page open is counted, an old name moves); the page as the bar
 * asks for it (`framed`) is the same for everyone, and is kept.
 */
export const edgeKept = (
  method: string,
  below: string,
  response: HttpServerResponse.HttpServerResponse,
  framed: boolean,
) =>
  (method === "GET" || method === "HEAD") &&
  response.status === 200 &&
  !below.startsWith("_") &&
  (framed || !(response.headers["content-type"] ?? "").startsWith("text/html"))

/** Every copy the edge keeps of `host`'s files dropped via registered CDN purgers. Never fails: a purge that doesn't take leaves files at most EDGE_SECONDS old. */
export const purgeHost = Effect.fn("cdn.purgeHost")(function* (purger: Purger, host: string) {
  const runnable: Array<ReturnType<typeof platformPlugins.cdnPurgers>[number]> = []

  for (const plugin of platformPlugins.cdnPurgers()) {
    if (plugin.canPurge === undefined) {
      runnable.push(plugin)
      continue
    }

    let eligible = false

    try {
      eligible = plugin.canPurge(purger)
    } catch (error) {
      yield* Effect.logWarning(
        `cdn purger ${plugin.id} canPurge threw for ${host}: ${error instanceof Error ? error.message : String(error)}`,
      )
      continue
    }

    if (eligible) runnable.push(plugin)
  }

  if (runnable.length === 0) return

  yield* Runtime.away(
    Effect.gen(function* () {
      for (const plugin of runnable) {
        const result = yield* Effect.suspend(() => plugin.purge({ host, config: purger })).pipe(
          Runtime.holdingTimeout(PURGE_TIMEOUT),
          Effect.map((opt) => (Option.isSome(opt) ? opt.value : ("timeout" as const))),
          Effect.catchCause((cause) =>
            Effect.logWarning(
              `cdn purger ${plugin.id} failed for ${host}: ${Cause.pretty(cause)}`,
            ).pipe(Effect.as(undefined)),
          ),
        )

        if (result === "timeout") {
          yield* Effect.logWarning(
            `cdn purger ${plugin.id} timed out after ${PURGE_TIMEOUT} for ${host}`,
          )
          continue
        }

        if (result !== undefined) return
      }
    }),
  )
})
