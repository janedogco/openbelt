import { Refused } from "@openbelt/model"
import { nextRun } from "@openbelt/model/cron"
import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import { platformPlugins } from "../../../kernel/index.ts"
import { type Config, type Daily, secret } from "./config.ts"
import { createArtifact } from "./artifact.ts"
import { generator, type Transcript } from "./model.ts"
import { readSources } from "./sources.ts"
import { openWorkspace } from "./workspace.ts"

type Artifact = {
  output?: string
  title: string
  action?: string
  html: string
  links: readonly string[]
}

type Completion = { status: string; title: string; action?: string; app?: string; output?: string }

type Run = {
  binding: string
  day: string
  nonce: string
  started: number
  attempt: number
  retryAt: number
  artifact: Artifact | null
  published: { app_id: string; version: string } | null
  usage: { input: number; output: number } | null
  done: boolean
}

const days = {
  daily: "*",
  weekdays: "1-5",
  sun: "0",
  mon: "1",
  tue: "2",
  wed: "3",
  thu: "4",
  fri: "5",
  sat: "6",
}

export function retryRun({ kv }: Runtime.DurableObjectStorage, manual = false) {
  if (manual) {
    const last = kv.get<Run>("manualRun")

    if (last && !last.done) kv.put("manual", last.nonce)

    return
  }

  const run = kv.get<Run>("run")

  if (run && !run.done) kv.put("run", { ...run, retryAt: 0, attempt: Math.min(2, run.attempt) })
}

function files(artifact: Artifact, nonce: string) {
  return [
    { path: "index.html", content: artifact.html + "\n<!-- " + nonce + " -->" },
    { path: "openbelt.json", content: JSON.stringify({ title: artifact.title }) },
  ]
}

export const daily = Effect.fn("automations.daily")(function* (
  config: Config,
  rule: Daily,
  storage: Runtime.DurableObjectStorage,
  paused: () => boolean,
  progress: (name: string, detail?: string) => void,
  capture: (transcript: Transcript) => void,
  manual?: string,
) {
  const { kv } = storage
  const { id, at, model, collection } = rule
  const connection = config.connections[rule.connection]

  if (!connection) return yield* new Refused({ message: "Missing model connection." })
  const binding = JSON.stringify([rule, connection, config.timeZone])

  const clock = new Intl.DateTimeFormat("sv-SE", {
    timeZone: config.timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  })

  const stamp = clock.format(new Date())
  const today = stamp.slice(0, 10)
  const key = manual ? "manualRun" : "run"
  const prev = kv.get<Run>(key)
  const week = days[rule.days ?? "daily"]
  const dow = new Date(today + "T12:00Z").getUTCDay()
  const matches = week === "*" || (week === "1-5" ? dow >= 1 && dow <= 5 : Number(week) === dow)

  const resume =
    prev &&
    !prev.done &&
    (manual ? prev.nonce === manual : prev.attempt < 3) &&
    prev.binding === binding

  const next = () => {
    const now = new Date()

    if (clock.format(now).slice(0, 10) > today) return now.getTime()

    return nextRun(
      Number(at.slice(-2)) + " " + Number(at.slice(0, 2)) + " * * " + week,
      config.timeZone,
      now,
    ).getTime()
  }

  if (!manual && !resume && ((prev && prev.day >= today) || !matches || stamp.slice(-5) < at))
    return { next: next() }

  if (!manual && resume && prev.retryAt > Date.now()) return { next: prev.retryAt }
  const day = resume ? prev.day : today
  const app = id + "-" + (manual ? manual.replaceAll("-", "").slice(0, 18) : day)

  let run: Run = resume
    ? prev
    : {
        binding,
        day,
        nonce: manual ?? crypto.randomUUID(),
        started: Date.now(),
        attempt: 0,
        retryAt: 0,
        artifact: null,
        published: null,
        usage: null,
        done: false,
      }

  const save = (update: Partial<Run>) => {
    run = { ...run, ...update }
    kv.put(key, run)
  }

  save({ usage: null, attempt: run.attempt + 1, retryAt: Date.now() + 60000 })
  const meta = { app, model, attempt: run.attempt }
  Runtime.say("info", "Routine started", meta)

  const publish = Effect.gen(function* () {
    progress("Preparing the run", "Attempt " + run.attempt)
    const workspace = yield* openWorkspace(config, app)

    if (collection) yield* workspace.collection(collection)
    let artifact = run.artifact
    const recent = kv.get<string[][]>("recent") ?? []

    if (!artifact) {
      const ai = platformPlugins.ai()

      if (!ai.enabled) return yield* new Refused({ message: "The AI plugin is disabled." })

      if (paused()) return { status: "paused" }

      const resolve = ai.resolveAgent(
        config.workspaceId,
        workspace.identity.person.email,
        workspace.origin,
        "/connections",
        connection.source === "personal"
          ? {
              provider: connection.provider,
              account: "account" in connection ? connection.account : undefined,
            }
          : undefined,
      )

      const runEffect = Effect.runPromiseWith(yield* Effect.context())

      const generate = generator({
        connection,
        model,
        session: run.nonce,
        capture,
        timeoutMs: rule.output === "app" ? 270000 : 180000,
        secret,
        personal: () => runEffect(resolve),
        usage: (input, output) => {
          run.usage = { input, output }
          Runtime.say("info", "Routine model usage", { ...meta, input, output })
        },
      })

      if (rule.sources?.length)
        progress(
          "Reading sources",
          rule.sources.length === 1 ? "1 URL" : rule.sources.length + " URLs",
        )
      const sources = yield* Runtime.away(readSources(rule.sources ?? []))

      if (paused()) return { status: "paused" }
      progress(rule.output === "app" ? "Building the app" : "Writing the response", model)
      artifact = yield* Runtime.away(
        Effect.tryPromise({
          try: () => createArtifact(rule, day, generate, recent.flat(), sources),
          catch: (e) =>
            e instanceof Refused
              ? e
              : new Refused({ message: "Check model configuration and network access." }),
        }),
      )
      save({ artifact })
    }

    if (paused()) return { status: "paused" }

    if (collection) {
      progress("Publishing " + artifact.title)
      const published = yield* workspace.publish(app, files(artifact, run.nonce), run.published)

      save({ published })
      progress("Adding to collection", artifact.title)
      yield* workspace.assign(collection, app, published.app_id)
    }

    kv.put("recent", [[artifact.title, ...artifact.links.slice(0, 12)], ...recent].slice(0, 30))
    save({ done: true, artifact: null })
    Runtime.say("info", "Routine complete", meta)

    const completed: Completion = {
      status: "complete",
      title: artifact.title,
    }

    if (collection) {
      completed.app = app
      completed.action = artifact.action ?? "Open"
    }

    if (artifact.output) completed.output = artifact.output

    return completed
  })

  const result = yield* publish.pipe(
    Effect.catch((e) => {
      Runtime.say("error", "Routine failed", { ...meta, reason: e.message })

      return Effect.succeed({ status: "failed", reason: e.message })
    }),
  )

  const again = !run.done && run.attempt < 3

  return {
    ...result,
    next: manual
      ? next()
      : again
        ? Math.max(run.retryAt, Date.now() + 1000)
        : day < today
          ? Date.now()
          : next(),
    attempt: run.attempt,
    usage: run.usage,
  }
})
