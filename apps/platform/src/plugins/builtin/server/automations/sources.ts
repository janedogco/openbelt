import { Refused } from "@openbelt/model"
import * as Effect from "effect/Effect"
import { exchange, textUpTo } from "../../../../lib/outbound.ts"
import { REACH, resolvePublic, urlProblem } from "../../../../lib/upstream-egress.ts"

export const readSources = Effect.fn("automations.sources")(function* (urls: readonly string[]) {
  if (!urls.length) return []
  const reach = yield* REACH.pipe(Effect.orDie)

  const results = yield* Effect.forEach(
    urls,
    Effect.fnUntraced(function* (url) {
      if (urlProblem(url, reach, "client"))
        return yield* new Refused({ message: "Use public HTTPS source URLs without credentials." })

      const read = Effect.gen(function* () {
        const at = yield* resolvePublic(url)

        return yield* exchange(
          { kind: "api", url, at, timeoutMs: 10000, headers: { "user-agent": "OpenBelt/1.0" } },
          (answer) =>
            answer.status === 200 ? textUpTo(answer, 1500000) : Effect.succeed(undefined),
        )
      })

      const body = yield* read.pipe(Effect.orElseSucceed(() => undefined))

      return { url, excerpt: body?.trim().slice(0, 16000) || null }
    }),
    { concurrency: 3 },
  )

  if (results.every((r) => !r.excerpt))
    return yield* new Refused({
      message: "No source responded with readable data. Check the URLs and retry.",
    })

  return results
})
