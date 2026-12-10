import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import type {
  AiFallbackAuth,
  ClassifierConfig,
  ClassifyInput,
  ContentClassifierPlugin,
} from "../plugins/contracts/index.ts"
import { platformPlugins } from "../plugins/kernel/index.ts"

export type { AiFallbackAuth, ClassifyInput }

const OFF_CONFIG: ClassifierConfig = {
  mode: "off",
  cfAccount: "",
  cfToken: Option.none(),
  cfModel: "",
  cfApi: "",
  url: "",
  token: Option.none(),
}

let cachedClassifier: ContentClassifierPlugin | undefined

let cachedConfig: ClassifierConfig = OFF_CONFIG

/** Resolve the active classifier and its matching config, reloading automatically when the active classifier changes. */
const activeClassifier = Effect.fn("Classifier.active")(function* () {
  const classifier = platformPlugins.classifier()

  if (cachedClassifier === classifier) return { classifier, cfg: cachedConfig }

  const loaded = yield* Effect.suspend(() => classifier.loadConfig()).pipe(
    Effect.map((cfg) => ({ ok: true as const, cfg })),
    Effect.catchCause((cause) =>
      Effect.logWarning(
        `classifier ${classifier.id} loadConfig failed: ${Cause.pretty(cause)}`,
      ).pipe(Effect.as({ ok: false as const, cfg: OFF_CONFIG })),
    ),
  )

  if (loaded.ok) {
    cachedClassifier = classifier
    cachedConfig = loaded.cfg
  }

  return { classifier, cfg: loaded.cfg }
})

/** Whether any server-side classification backend is active for this workspace. */
export const classifierAvailable = Effect.fn("Classifier.available")(function* (
  aiFallback: AiFallbackAuth | null,
): Effect.fn.Return<boolean> {
  const { classifier, cfg } = yield* activeClassifier()

  try {
    return classifier.available(cfg, aiFallback)
  } catch (err) {
    yield* Effect.logWarning(
      `classifier ${classifier.id} available check failed: ${err instanceof Error ? err.message : String(err)}`,
    )

    return false
  }
})

/** Run the configured server classifier for one app. Returns null on off or transient failure (logs warning, never dies). */
export const classifyApp = Effect.fn("Classifier.classify")(function* (
  aiFallback: AiFallbackAuth | null,
  input: ClassifyInput,
) {
  const { classifier, cfg } = yield* activeClassifier()

  return yield* Effect.suspend(() => classifier.classify(cfg, aiFallback, input)).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(`classifier ${classifier.id} classify failed: ${Cause.pretty(cause)}`).pipe(
        Effect.as(null),
      ),
    ),
  )
})
