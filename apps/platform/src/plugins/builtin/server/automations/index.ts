import * as Runtime from "@openbelt/runtime"
import {
  Refused,
  holdsEverything,
  isAutomationProvider,
  type PersonId,
  type WorkspaceName,
  type WorkspaceId,
} from "@openbelt/model"
import * as Effect from "effect/Effect"
import { defineInternal, platformPlugins } from "../../../kernel/index.ts"
import AutomationDO, { install } from "./actor.ts"
import { actorKey, readConfig, type Rule, type Config } from "./config.ts"
import {
  automationsManifest,
  decodeChange,
  decodeEntry,
  decodeList,
  decodeRun,
  decodeAsk,
  decodePlan,
  type Plan,
} from "./manifest.ts"
import { settings } from "./settings.ts"
import { configuration, personal, type Personal, validate, invalid, propose } from "./personal.ts"
import type { WorkspaceManagementHandler, WorkspacePorts } from "../../../contracts/index.ts"
import { migrate } from "./migrate.ts"

const readPersonal = (storage: Runtime.DurableObjectStorage, id: PersonId): Personal => {
  const data = storage.kv.get<Parameters<typeof migrate>[0]>(key(id)) ?? { saved: [], draft: null }
  const upgraded = migrate(data)

  if (upgraded !== data) storage.kv.put(key(id), upgraded)

  return upgraded
}

const key = (id: PersonId) => "automations/" + id

const missing = () => new Refused({ message: "Check the automation ID and action." })

const stale = () => new Refused({ message: "This draft changed. Ask again to start a new one." })

const describe = (rule: Rule, zone: string) =>
  rule.kind === "threshold"
    ? `Turn ${rule.channel} on below ${rule.below} °C and off at ${rule.resetAt} °C or above. Read ${rule.source}/${rule.collection}/${rule.document} and call ${rule.target}.${rule.fn}.`
    : (rule.instructions ??
      `Every day at ${rule.at} (${zone}) with ${rule.model} via ${rule.connection}.`)

export const automationsPlugin = defineInternal({
  id: automationsManifest.id,
  effect: Effect.fn("plugin.automations")(function* (host) {
    const path = Runtime.text("OPENBELT_ROUTINES", "")

    const config = path
      ? yield* Effect.try({
          try: () => readConfig(path),
          catch: () => new Error("Check OPENBELT_ROUTINES, IDs, time zone and model connections."),
        }).pipe(Effect.orDie)
      : undefined

    if (config)
      yield* host.lifecycle.registerBootCheck(() =>
        platformPlugins.profileName() === "self-hosted"
          ? Effect.void
          : Effect.fail("OPENBELT_ROUTINES requires the self-hosted profile."),
      )
    yield* install(config)
    const actors = yield* AutomationDO

    const bind = (c: Config, collectionName: string | null = null) =>
      c.routines.map((rule) => ({
        rule,
        c,
        collectionName,
        actor: actors.getByName(actorKey(c, rule)),
      }))

    if (config) {
      const fixed = bind(config)

      const targets = (app: string, collection: string, document: string) =>
        fixed.filter(
          ({ rule: r }) =>
            r.kind === "threshold" &&
            r.sourceId === app &&
            r.collection === collection &&
            r.document === document,
        )

      const request = (rules: typeof fixed) =>
        Effect.forEach(rules, ({ actor }) => actor.request(), { discard: true })

      yield* host.internal.registerDataObserver({
        ready: request(fixed),
        watches: (...args) => targets(...args).length > 0,
        changed: (...args) => request(targets(...args)),
      })
    }

    const rules = (
      workspace: WorkspaceName,
      workspaceId: WorkspaceId,
      owner: PersonId,
      data: Personal,
    ) => [
      ...(config &&
      config.workspaceId === workspaceId &&
      config.workspace === workspace &&
      config.owner === owner
        ? bind(config)
        : []),
      ...data.saved.flatMap((item) =>
        bind(configuration(item.workspace, workspaceId, owner, item), item.plan.collection || null),
      ),
    ]

    const list = (bound: ReturnType<typeof rules>) =>
      Effect.forEach(
        bound,
        Effect.fnUntraced(function* (binding) {
          const { rule, c, actor } = binding
          const daily = rule.kind === "threshold" ? null : rule

          return {
            id: rule.id,
            kind: rule.kind,
            sources: daily?.sources ?? [],
            output: daily ? (daily.output ?? "text") : null,
            name: daily?.name ?? "",
            timeZone: c.timeZone,
            managed: !!c.managed,
            description: describe(rule, c.timeZone),
            collection: daily?.collection || null,
            collectionName: binding.collectionName,
            at: daily?.at ?? "",
            days: daily?.days ?? "daily",
            provider: daily ? (c.connections[daily.connection]?.provider ?? daily.connection) : "",
            model: daily?.model ?? "",
            ...(yield* actor.view()),
          }
        }),
      )

    yield* host.internal.registerOperations(automationsManifest.operations)
    yield* host.internal.registerSettingsSlot(
      settings(
        Effect.fnUntraced(function* (workspace, owner) {
          const data = yield* personal.getByName(workspace.id).personalAutomations(owner)

          return {
            rows: yield* list(rules(workspace.name, workspace.id, owner, data)),
            draft: data.draft,
          }
        }),
      ),
    )

    const init = (storage: Runtime.DurableObjectStorage) => (ports: WorkspacePorts) => {
      const { workspaceId, people } = ports

      const management: WorkspaceManagementHandler = Effect.fnUntraced(function* ({
        workspace,
        caller,
        held,
        method,
        route,
        text,
        trace,
        origin,
      }) {
        const get = route === "me/automations" && method === "GET"

        const save = route === "me/automations/save" && method === "POST"
        const pause = route === "me/automations/paused" && method === "POST"
        const askRoute = route === "me/automations/ask" && method === "POST"
        const run = route === "me/automations/run" && method === "POST"
        const retry = route === "me/automations/retry" && method === "POST"

        if (!get && !save && !pause && !askRoute && !retry && !run) return undefined
        const owner = caller.id

        if (
          held.apps !== "every" ||
          (!get && !holdsEverything(held)) ||
          (yield* people.find(owner)).status !== "active"
        )
          return yield* new Refused({ message: "Automations require full access to your account." })
        const current = readPersonal(storage, owner)
        const bound = rules(workspace, workspaceId, owner, current)

        if (get) {
          const entry = text
            ? (yield* decodeList(text).pipe(Effect.mapError(missing))).transcript
            : undefined

          if (!entry) return { status: 200, body: { automations: yield* list(bound), trace } }

          if (held.level !== "all")
            return yield* new Refused({
              message: "Reading a transcript requires Everything on all apps.",
            })
          const item = bound.find((b) => b.rule.id === entry.id)

          if (!item) return yield* missing()
          const transcript = yield* item.actor.transcript(entry.updated)

          if (!transcript)
            return yield* new Refused({ message: "Select a recent run with hasTranscript." })

          return { status: 200, body: { transcript, trace } }
        }

        if (pause) {
          const { id, paused } = yield* decodeChange(text).pipe(Effect.mapError(missing))
          const item = bound.find((b) => b.rule.id === id)

          if (!item) return yield* missing()
          yield* item.actor.setPaused(paused)

          return { status: 200, body: { id, paused, trace } }
        }

        if (run) {
          const { id } = yield* decodeRun(text).pipe(Effect.mapError(missing))
          const item = bound.find((b) => b.rule.id === id)

          if (!item || item.rule.kind === "threshold") return yield* missing()
          const started = yield* item.actor.runNow()

          return { status: 200, body: { id, started, trace } }
        }

        if (retry) {
          const { id, updated } = yield* decodeEntry(text).pipe(Effect.mapError(missing))
          const item = bound.find((b) => b.rule.id === id)

          if (!item) return yield* missing()
          yield* item.actor.retry(updated)

          return { status: 200, body: { id, trace } }
        }

        let plan: Plan

        if (askRoute) {
          const ask = yield* decodeAsk(text).pipe(
            Effect.mapError(
              () => new Refused({ message: "Send a request of up to 2,500 characters." }),
            ),
          )

          const draft = ask.draft ? current.draft : null

          if (ask.draft && (!draft || draft.token !== ask.draft || draft.at < Date.now() - 1800000))
            return yield* stale()
          const previous = draft?.plan ?? current.saved.find((s) => s.plan.id === ask.id)?.plan

          if (ask.id && !previous)
            return yield* new Refused({
              message: "Server file automations can only be changed in the server file.",
            })

          if (draft && ["yes", "yes!", "yes."].includes(ask.message.trim().toLowerCase()))
            plan = draft.plan
          else {
            plan = yield* propose(
              ports,
              caller.email,
              origin,
              previous,
              ask.message,
              ask.timeZone || "UTC",
            )

            if (
              JSON.stringify(readPersonal(storage, owner)) !== JSON.stringify(current) ||
              (yield* people.find(owner)).status !== "active"
            )
              return yield* stale()
            const token = crypto.randomUUID()
            storage.kv.put(key(owner), {
              ...current,
              draft: { plan, token, message: ask.message, at: Date.now() },
            })

            return { status: 200, body: { plan, draft: token, trace } }
          }
        } else plan = yield* decodePlan(text).pipe(Effect.mapError(invalid))

        if (!validate(plan)) return yield* invalid()

        if (bound.some((b) => !b.c.managed && b.rule.id === plan.id))
          return yield* new Refused({ message: "This ID belongs to the server file." })
        const previous = current.saved.find((s) => s.plan.id === plan.id)?.plan

        if (previous?.provider === plan.provider && previous.account && !plan.account)
          plan = { ...plan, account: previous.account }
        const rest = current.saved.filter((s) => s.plan.id !== plan.id)

        if (rest.length >= 20)
          return yield* new Refused({ message: "The personal limit is 20 automations." })
        const collection = plan.collection.trim()

        if (!ports.ensureCollection) return yield* invalid()

        const destination = collection
          ? yield* ports.ensureCollection(caller.email, collection)
          : ""

        const item = { workspace, plan, destination, origin }
        const [created] = bind(configuration(workspace, workspaceId, owner, item))

        if (!created) return yield* invalid()
        storage.kv.put(key(owner), { saved: [...rest, item], draft: null })
        yield* created.actor.request()

        return {
          status: 200,
          body: {
            id: plan.id,
            collection: destination || null,
            collectionName: collection || null,
            trace,
          },
        }
      })

      return {
        automationModels: (owner: PersonId) => {
          const current = readPersonal(storage, owner)

          return {
            rows: current.saved.map(({ plan: { id, name, provider, model, account } }) => ({
              id,
              name,
              provider,
              model,
              account,
            })),
            assign: (
              changes: readonly { id: string; account: string; provider: string; model: string }[],
            ) => {
              const saved = [...current.saved]

              for (const change of changes) {
                const index = saved.findIndex((row) => row.plan.id === change.id)
                const row = saved[index]

                if (!row) return false
                const provider = change.provider

                if (!isAutomationProvider(provider)) return false
                saved[index] = {
                  ...row,
                  plan: { ...row.plan, account: change.account, provider, model: change.model },
                }
              }

              if (changes.length)
                storage.kv.put(key(owner), {
                  saved,
                  draft:
                    current.draft && changes.some((x) => x.id === current.draft?.plan.id)
                      ? null
                      : current.draft,
                })

              return true
            },
          }
        },
        members: {
          personalAutomations: (id: PersonId) => Effect.sync(() => readPersonal(storage, id)),
        },
        management,
        onPersonRemoved: (id: PersonId) =>
          Effect.sync(() => {
            storage.kv.delete(key(id))
          }),
      }
    }

    yield* host.internal.registerWorkspaceModule({
      id: host.pluginId,
      memberNames: ["personalAutomations"],
      open: () => Effect.succeed((storage) => Effect.succeed({ initMembers: init(storage) })),
    })
  }),
})
