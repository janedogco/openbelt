// Built-in Cloudflare CDN purger plugin (priority 50). Purges edge copies of a public app host
// when OPENBELT_CDN_TOKEN and OPENBELT_CDN_ZONE are configured; returns undefined when unconfigured
// so external purgers or fallbacks can handle the purge cleanly.
import * as Effect from "effect/Effect"
import * as Redacted from "effect/Redacted"
import { exchange, firstWords } from "../../../../lib/outbound.ts"
import { EDGE_SECONDS } from "../../../contracts/cdn.ts"
import { define } from "../../../kernel/host.ts"

const TIMEOUT_MS = 5_000

export const cdnCloudflarePlugin = define({
  id: "cdn-cloudflare",
  effect: (host) =>
    Effect.asVoid(
      host.cdn.registerPurger({
        id: "cloudflare",
        priority: 50,
        canPurge: (config) => config.kind === "cloudflare",
        purge: Effect.fn("CdnCloudflare.purge")(function* ({ host: targetHost, config }) {
          if (config.kind !== "cloudflare") return undefined

          const refused = yield* exchange(
            {
              kind: "cdn",
              method: "POST",
              url: `${config.api}/zones/${config.zone}/purge_cache`,
              headers: {
                authorization: `Bearer ${Redacted.value(config.token)}`,
                "content-type": "application/json",
              },
              body: JSON.stringify({ hosts: [targetHost] }),
              timeoutMs: TIMEOUT_MS,
            },
            (answer) =>
              answer.status === 200
                ? Effect.succeed(undefined)
                : Effect.map(firstWords(answer), (words) => `${answer.status}: ${words}`),
          ).pipe(Effect.catch((error) => Effect.succeed(String(error))))

          if (refused !== undefined) {
            yield* Effect.logWarning(
              `cdn: the purge of ${targetHost} didn't take (its files at the edge are at most ${EDGE_SECONDS} s old): ${refused}`,
            )

            return false
          }

          return true
        }),
      }),
    ),
})
