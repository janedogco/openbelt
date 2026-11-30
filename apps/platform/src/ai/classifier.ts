import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import {
  APP_CATEGORIES,
  AUTO_TAGS,
  type AppCategory,
  isAppCategory,
  normalizeTags,
} from "@openbelt/model/categories"

const CF_DEFAULT_API = "https://api.cloudflare.com/client/v4"

const CF_DEFAULT_MODEL = "@cf/cloudflare/clef"

const CLASSIFIER_TIMEOUT_MS = 12_000

const TAG_THRESHOLD = 0.45

const MAX_AUTO_TAGS = 6

export const CLASSIFIER_CONFIG = Config.all({
  mode: Config.Literals(["auto", "cloudflare", "ai", "clef", "off"], "OPENBELT_CLASSIFIER").pipe(
    Config.withDefault("auto" as const),
  ),
  cfAccount: Config.String("OPENBELT_CLASSIFIER_CF_ACCOUNT").pipe(Config.withDefault("")),
  cfToken: Config.Redacted("OPENBELT_CLASSIFIER_CF_TOKEN").pipe(Config.option),
  cfModel: Config.String("OPENBELT_CLASSIFIER_CF_MODEL").pipe(Config.withDefault(CF_DEFAULT_MODEL)),
  cfApi: Config.String("OPENBELT_CLASSIFIER_CF_API").pipe(Config.withDefault(CF_DEFAULT_API)),
  url: Config.String("OPENBELT_CLASSIFIER_URL").pipe(Config.withDefault("")),
  token: Config.Redacted("OPENBELT_CLASSIFIER_TOKEN").pipe(Config.option),
})

export type ClassifierConfig = Config.Success<typeof CLASSIFIER_CONFIG>

export type ClassifyInput = {
  readonly name: string
  readonly title: string | null
  readonly description: string
  readonly collections: ReadonlyArray<{ readonly name: string; readonly about: string | null }>
  readonly functions: ReadonlyArray<{ readonly name: string; readonly about: string }>
  readonly skills: ReadonlyArray<{ readonly name: string; readonly about: string }>
  readonly tools: ReadonlyArray<string>
  readonly snippet: string | null
}

type ClassifyOutput = {
  readonly category: AppCategory | null
  readonly tags: ReadonlyArray<string>
}

export type AiFallbackAuth = {
  readonly apiKey: string
  readonly baseUrl: string
  readonly model: string
}

type ResolvedBackend =
  | { readonly kind: "off" }
  | {
      readonly kind: "clef"
      readonly url: string
      readonly token: string | null
      readonly model: string
      readonly provider: "cloudflare" | "clef"
    }
  | { readonly kind: "ai"; readonly auth: AiFallbackAuth }

const clefModelName = (slug: string): string => slug.split("/").at(-1) || "clef"

const resolveBackend = (
  cfg: ClassifierConfig,
  aiFallback: AiFallbackAuth | null,
): ResolvedBackend => {
  const cfAccount = cfg.cfAccount.trim()
  const cfToken = Option.isSome(cfg.cfToken) ? Redacted.value(cfg.cfToken.value).trim() : ""
  const cfApi = cfg.cfApi.trim().replace(/\/+$/, "") || CF_DEFAULT_API
  const cfModel = cfg.cfModel.trim() || CF_DEFAULT_MODEL
  const clefUrl = cfg.url.trim()
  const clefToken = Option.isSome(cfg.token) ? Redacted.value(cfg.token.value).trim() : ""

  if (cfg.mode === "off") return { kind: "off" }

  if (cfg.mode === "cloudflare") {
    if (cfAccount === "" || cfToken === "") return { kind: "off" }

    return {
      kind: "clef",
      url: `${cfApi}/accounts/${encodeURIComponent(cfAccount)}/ai/run/${cfModel}`,
      token: cfToken,
      model: clefModelName(cfModel),
      provider: "cloudflare",
    }
  }

  if (cfg.mode === "clef") {
    if (clefUrl === "") return { kind: "off" }

    return {
      kind: "clef",
      url: clefUrl,
      token: clefToken === "" ? null : clefToken,
      model: clefModelName(cfModel),
      provider: "clef",
    }
  }

  if (cfg.mode === "ai") {
    return aiFallback === null ? { kind: "off" } : { kind: "ai", auth: aiFallback }
  }

  // auto: prefer Cloudflare Clef -> custom Clef URL -> existing AI key -> off
  if (cfAccount !== "" && cfToken !== "") {
    return {
      kind: "clef",
      url: `${cfApi}/accounts/${encodeURIComponent(cfAccount)}/ai/run/${cfModel}`,
      token: cfToken,
      model: clefModelName(cfModel),
      provider: "cloudflare",
    }
  }

  if (clefUrl !== "") {
    return {
      kind: "clef",
      url: clefUrl,
      token: clefToken === "" ? null : clefToken,
      model: clefModelName(cfModel),
      provider: "clef",
    }
  }

  if (aiFallback !== null) return { kind: "ai", auth: aiFallback }

  return { kind: "off" }
}

/** Whether any server-side classification backend is active for this workspace. */
export const classifierAvailable = (
  cfg: ClassifierConfig,
  aiFallback: AiFallbackAuth | null,
): boolean => resolveBackend(cfg, aiFallback).kind !== "off"

const buildStateText = (input: ClassifyInput): string => {
  const lines: Array<string> = [`App slug: ${input.name}`]

  if (input.title !== null && input.title !== "" && input.title !== input.name)
    lines.push(`Title: ${input.title}`)

  if (input.description.trim() !== "") lines.push(`Description: ${input.description.trim()}`)

  if (input.collections.length > 0) {
    const summary = input.collections
      .slice(0, 8)
      .map((c) => (c.about ? `${c.name} (${c.about.slice(0, 80)})` : c.name))
      .join("; ")

    lines.push(`Collections: ${summary}`)
  }

  if (input.functions.length > 0) {
    const summary = input.functions
      .slice(0, 8)
      .map((f) => (f.about ? `${f.name} (${f.about.slice(0, 80)})` : f.name))
      .join("; ")

    lines.push(`Functions: ${summary}`)
  }

  if (input.skills.length > 0) {
    const summary = input.skills
      .slice(0, 6)
      .map((s) => (s.about ? `${s.name} (${s.about.slice(0, 80)})` : s.name))
      .join("; ")

    lines.push(`Skills: ${summary}`)
  }

  if (input.tools.length > 0) lines.push(`Connected tools: ${input.tools.slice(0, 8).join(", ")}`)

  if (input.snippet !== null && input.snippet.trim() !== "")
    lines.push(`Page preview text: ${input.snippet.trim().slice(0, 320)}`)

  return lines.join("\n")
}

type ClefState = {
  app: string
  title?: string
  description?: string
  collections?: ReadonlyArray<string>
  functions?: ReadonlyArray<string>
  skills?: ReadonlyArray<string>
  tools?: ReadonlyArray<string>
  page_text?: string
}

const buildStateObject = (input: ClassifyInput): ClefState => {
  const state: ClefState = { app: input.name }

  if (input.title !== null && input.title !== "" && input.title !== input.name)
    state.title = input.title

  if (input.description.trim() !== "") state.description = input.description.trim()

  if (input.collections.length > 0) {
    state.collections = input.collections
      .slice(0, 8)
      .map((c) => (c.about ? `${c.name}: ${c.about.slice(0, 80)}` : c.name))
  }

  if (input.functions.length > 0) {
    state.functions = input.functions
      .slice(0, 8)
      .map((f) => (f.about ? `${f.name}: ${f.about.slice(0, 80)}` : f.name))
  }

  if (input.skills.length > 0) {
    state.skills = input.skills
      .slice(0, 6)
      .map((s) => (s.about ? `${s.name}: ${s.about.slice(0, 80)}` : s.name))
  }

  if (input.tools.length > 0) state.tools = input.tools.slice(0, 8)

  if (input.snippet !== null && input.snippet.trim() !== "")
    state.page_text = input.snippet.trim().slice(0, 320)

  return state
}

type ClefQuestion =
  | {
      readonly type: "choice"
      readonly instructions: string
      readonly criteria: Readonly<Record<string, string>>
    }
  | {
      readonly type: "noul"
      readonly instructions: string
    }

const CLEF_QUESTIONS = {
  category: {
    type: "choice" as const,
    instructions:
      "Pick the single best primary category for this web app based on its main purpose.",
    criteria: Object.fromEntries(APP_CATEGORIES.map((c) => [c.id, `${c.label}: ${c.criteria}`])),
  },
  ...Object.fromEntries(
    AUTO_TAGS.map((t): readonly [string, ClefQuestion] => [
      `tag_${t.id.replaceAll("-", "_")}`,
      {
        type: "noul",
        instructions: `Does this app clearly match the tag '${t.id}'? (${t.criteria})`,
      },
    ]),
  ),
} satisfies Readonly<Record<string, ClefQuestion>>

const ClefAnswer = Schema.Struct({
  choice: Schema.optionalKey(Schema.NullOr(Schema.String)),
  probabilities: Schema.optionalKey(Schema.Record(Schema.String, Schema.Number)),
  noul: Schema.optionalKey(Schema.Number),
  probability: Schema.optionalKey(Schema.Number),
})

const ClefAnswersMap = Schema.Record(Schema.String, ClefAnswer)

const ClefBody = Schema.Struct({
  answers: Schema.optionalKey(ClefAnswersMap),
  result: Schema.optionalKey(
    Schema.Struct({
      answers: Schema.optionalKey(ClefAnswersMap),
    }),
  ),
})

type ClefBodyType = typeof ClefBody.Type

const decodeClefBody = Schema.decodeUnknownOption(ClefBody)

const parseClefResults = (body: ClefBodyType): ClassifyOutput | null => {
  const answers = body.result?.answers ?? body.answers

  if (answers === undefined) return null

  let category: AppCategory | null = null
  const catAns = answers["category"]

  if (catAns !== undefined) {
    if (catAns.choice !== undefined && catAns.choice !== null && isAppCategory(catAns.choice)) {
      category = catAns.choice
    } else if (catAns.probabilities !== undefined) {
      let bestId: AppCategory | null = null
      let bestProb = -1

      for (const [k, p] of Object.entries(catAns.probabilities)) {
        if (isAppCategory(k) && p > bestProb) {
          bestProb = p
          bestId = k
        }
      }

      category = bestId
    }
  }

  const scoredTags: Array<{ readonly id: string; readonly p: number }> = []

  for (const tag of AUTO_TAGS) {
    const key = `tag_${tag.id.replaceAll("-", "_")}`
    const ans = answers[key]

    if (ans === undefined) continue

    const prob = ans.noul ?? ans.probability ?? 0

    if (prob >= TAG_THRESHOLD) scoredTags.push({ id: tag.id, p: prob })
  }

  const tags = normalizeTags(
    scoredTags
      .toSorted((a, b) => b.p - a.p)
      .slice(0, MAX_AUTO_TAGS)
      .map((t) => t.id),
  )

  return { category, tags }
}

const AiChatChoice = Schema.Struct({
  choices: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        message: Schema.optionalKey(
          Schema.Struct({
            content: Schema.optionalKey(Schema.NullOr(Schema.String)),
          }),
        ),
      }),
    ),
  ),
})

const AiJsonAnswer = Schema.fromJsonString(
  Schema.Struct({
    category: Schema.optionalKey(Schema.NullOr(Schema.String)),
    tags: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
)

const decodeAiChoice = Schema.decodeUnknownOption(AiChatChoice)

const decodeAiAnswer = Schema.decodeUnknownOption(AiJsonAnswer)

const callClef = async (
  url: string,
  token: string | null,
  model: string,
  state: ClefState,
): Promise<
  { readonly ok: true; readonly out: ClassifyOutput } | { readonly ok: false; readonly why: string }
> => {
  const headers = new Headers({ "content-type": "application/json" })

  if (token !== null) headers.set("authorization", `Bearer ${token}`)

  const response = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model,
      state,
      questions: CLEF_QUESTIONS,
    }),
    signal: AbortSignal.timeout(CLASSIFIER_TIMEOUT_MS),
  })

  if (!response.ok) {
    const snippet = (await response.text().catch(() => "")).slice(0, 200)

    return { ok: false, why: `HTTP ${response.status}${snippet === "" ? "" : `: ${snippet}`}` }
  }

  const body: unknown = await response.json().catch(() => null)
  const decoded = decodeClefBody(body)
  const parsed = Option.isSome(decoded) ? parseClefResults(decoded.value) : null

  return parsed === null
    ? { ok: false, why: "response did not contain Clef results" }
    : { ok: true, out: parsed }
}

const callAi = async (
  auth: AiFallbackAuth,
  stateText: string,
): Promise<
  { readonly ok: true; readonly out: ClassifyOutput } | { readonly ok: false; readonly why: string }
> => {
  const base = auth.baseUrl.replace(/\/+$/, "")
  const endpoint = base.endsWith("/chat/completions") ? base : `${base}/chat/completions`

  const categoriesLine = APP_CATEGORIES.map((c) => `- ${c.id}: ${c.criteria}`).join("\n")
  const tagsLine = AUTO_TAGS.map((t) => t.id).join(", ")

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${auth.apiKey}`,
    },
    body: JSON.stringify({
      model: auth.model,
      temperature: 0,
      max_tokens: 120,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content: `Classify the web app into exactly one category and 0-4 short lowercase search tags. Respond ONLY with JSON: {"category":"<id>","tags":["..."]}.\nCategories:\n${categoriesLine}\nPreferred tags: ${tagsLine}`,
        },
        { role: "user", content: stateText },
      ],
    }),
    signal: AbortSignal.timeout(CLASSIFIER_TIMEOUT_MS),
  })

  if (!response.ok) {
    const snippet = (await response.text().catch(() => "")).slice(0, 200)

    return { ok: false, why: `HTTP ${response.status}${snippet === "" ? "" : `: ${snippet}`}` }
  }

  const body: unknown = await response.json().catch(() => null)
  const choice = decodeAiChoice(body)
  const content = Option.isSome(choice) ? (choice.value.choices?.[0]?.message?.content ?? "") : ""

  const jsonText = content
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")

  const parsed = decodeAiAnswer(jsonText)

  if (Option.isNone(parsed)) return { ok: false, why: "AI response was not valid JSON" }

  const rawCat = parsed.value.category ?? null
  const category = rawCat !== null && isAppCategory(rawCat) ? rawCat : null
  const tags = normalizeTags(parsed.value.tags ?? [])

  return { ok: true, out: { category, tags } }
}

/** Run the configured server classifier for one app. Returns null on off or transient failure (logs warning, never dies). */
export const classifyApp = Effect.fn("Classifier.classify")(function* (
  cfg: ClassifierConfig,
  aiFallback: AiFallbackAuth | null,
  input: ClassifyInput,
) {
  const backend = resolveBackend(cfg, aiFallback)

  if (backend.kind === "off") return null

  const outcome = yield* Effect.result(
    Effect.tryPromise({
      try: () =>
        backend.kind === "clef"
          ? callClef(backend.url, backend.token, backend.model, buildStateObject(input))
          : callAi(backend.auth, buildStateText(input)),
      catch: (error) => (error instanceof Error ? error.message : String(error)),
    }),
  )

  if (Result.isFailure(outcome)) {
    yield* Effect.logWarning(
      `classifier: ${backend.kind} failed for ${input.name}: ${outcome.failure}`,
    )

    return null
  }

  if (!outcome.success.ok) {
    yield* Effect.logWarning(
      `classifier: ${backend.kind} refused ${input.name}: ${outcome.success.why}`,
    )

    return null
  }

  return outcome.success.out
})
