import { isAutomationProvider, Refused, type Json, holdsEverything } from "@openbelt/model"
import type * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as Option from "effect/Option"
import {
  AiProviderIdSchema,
  aiProviderName,
  findAiProviderMeta,
  type AiRuntimeConfig,
} from "../../../../lib/ai-shared.ts"
import type { WorkspaceManagementHandler, WorkspacePorts } from "../../../contracts/quota.ts"
import type { openWorkspaceAiConnect } from "./workspace-connect.ts"
import { aiProviderManageUrl, WORKSPACE_AI_OWNER } from "./providers.ts"
import { createPlatformPiModels } from "./pi.ts"

type Sql = Runtime.DurableObjectStorage["sql"]

export const accountRows = Effect.fnUntraced(function* (sql: Sql, owner: string) {
  return yield* (yield* sql.exec<{
    position: number
    person: string
    account_id: string
    provider: string
    model: string | null
    label: string | null
    reconnect: number
  }>(
    "SELECT rowid as position,person,account_id,provider,model,label,reconnect FROM ai_credentials WHERE owner=? ORDER BY preferred DESC,rowid",
    owner,
  )).toArray()
})

export function assignedAccount(
  rows: readonly { position: number; account_id: string; provider: string }[],
  provider: string,
) {
  return rows.filter((r) => r.provider === provider).toSorted((a, b) => a.position - b.position)[0]
    ?.account_id
}

export const targetFromReturn = (path: string) => {
  if (!URL.canParse(path, "https://localhost")) return ""
  const url = new URL(path, "https://localhost")

  return url.pathname === "/connections" ? (url.searchParams.get("account") ?? "") : ""
}

export const saveKey = Effect.fnUntraced(function* (
  sql: Sql,
  owner: string,
  provider: string,
  target: string,
) {
  if (owner === WORKSPACE_AI_OWNER) return owner
  const rows = yield* accountRows(sql, owner)

  if (target === "new") return crypto.randomUUID()

  if (target) return rows.find((r) => r.account_id === target && r.provider === provider)?.person

  return rows.find((r) => r.provider === provider)?.person ?? crypto.randomUUID()
})

export const activate = Effect.fnUntraced(function* (
  sql: Sql,
  owner: string,
  key: string,
  target: string,
) {
  yield* sql.exec(
    "UPDATE ai_credentials SET owner=?, account_id=coalesce(account_id,lower(hex(randomblob(16)))),reconnect=0 WHERE person=?",
    owner,
    key,
  )

  if (!target)
    yield* sql.exec("UPDATE ai_credentials SET preferred=(person=?) WHERE owner=?", key, owner)
})

const identifier = Schema.NonEmptyString.check(Schema.isMaxLength(100))

const model = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9.:_/-]{1,100}$/))

const assignment = Schema.Struct({ id: identifier, account: identifier, model })

const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Struct({ action: Schema.Literal("default"), account: identifier }),
      Schema.Struct({ action: Schema.Literal("model"), account: identifier, model }),
      Schema.Struct({ action: Schema.Literal("assign"), ...assignment.fields }),
      Schema.Struct({
        action: Schema.Literal("disconnect"),
        account: identifier,
        replacement: Schema.optionalKey(identifier),
        changes: Schema.Array(assignment),
      }),
    ]),
  ),
)

const invalid = () =>
  new Refused({ message: "Check your accounts and automation choices, then try again." })

const catalogIds = new Map([
  ["opencode", "opencode-go"],
  ["gemini", "google"],
  ["chatgpt", "openai"],
])

const catalog = createPlatformPiModels()

export function accountHandler(
  sql: Sql,
  ports: WorkspacePorts,
  config: AiRuntimeConfig,
  connect: ReturnType<typeof openWorkspaceAiConnect>,
): WorkspaceManagementHandler {
  return Effect.fnUntraced(function* ({ route, caller, method, held, text, trace }) {
    if (route !== "me/ai/accounts") return undefined

    if (!holdsEverything(held) || (yield* ports.people.find(caller.id)).status !== "active")
      return yield* invalid()
    const rows = yield* accountRows(sql, caller.email)
    const jobs = ports.automationModels?.(caller.id)

    const accounts = rows.flatMap((row) => {
      const parsed = Schema.decodeUnknownOption(AiProviderIdSchema)(row.provider)

      if (Option.isNone(parsed)) return []
      const provider = parsed.value

      const current =
        row.model ||
        (provider === "chatgpt"
          ? config.studioModel
          : findAiProviderMeta(provider)?.defaultModels.studio) ||
        ""

      const name = aiProviderName(provider)
      const peers = rows.filter((x) => x.provider === provider)

      const suffix =
        row.label && peers.filter((x) => x.label === row.label).length === 1
          ? row.label
          : row.account_id.slice(0, 5)

      return [
        {
          id: row.account_id,
          provider,
          name: peers.length > 1 ? name + " · " + suffix : name,
          model: current,
          primary: row === rows[0],
          usage: aiProviderManageUrl(provider),
          reconnect: !!row.reconnect || (provider === "chatgpt" && config.chatgpt !== "on"),
          scheduled: isAutomationProvider(provider),
        },
      ]
    })

    const automations = (jobs?.rows ?? []).map((r) => ({
      ...r,
      account: r.account ?? assignedAccount(rows, r.provider) ?? "",
    }))

    if (method === "GET") {
      const models: Record<string, Json> = {}

      for (const a of accounts) {
        const provider = a.provider

        if (models[provider]) continue

        const list = catalog.getModels(catalogIds.get(provider) ?? provider)

        const ids = new Map(
          list
            .filter((m) => provider !== "chatgpt" || m.id.startsWith("gpt-"))
            .map((m) => [m.id, m.name]),
        )

        const defaults =
          provider === "chatgpt"
            ? [config.studioModel]
            : Object.values(findAiProviderMeta(provider)?.defaultModels ?? {})

        for (const m of [
          ...defaults,
          ...accounts.filter((x) => x.provider === provider).map((x) => x.model),
        ])
          if (m && !ids.has(m))
            ids.set(m, m.replace(/^openai\/gpt-/, "GPT-").replace(/-astra$/, " Astra"))
        models[provider] = Array.from(ids, ([id, name]) => ({ id, name }))
      }

      return { status: 200, body: { accounts, automations, models, trace } }
    }

    const parsed = decode(text)

    if (method !== "POST" || Option.isNone(parsed)) return yield* invalid()
    const req = parsed.value
    const account = accounts.find((a) => a.id === req.account)

    if (!account || (account.reconnect && req.action !== "disconnect")) return yield* invalid()

    const prefer = (id: string) =>
      sql.exec("UPDATE ai_credentials SET preferred=(account_id=?) WHERE owner=?", id, caller.email)

    if (req.action === "default") yield* prefer(account.id)
    else if (req.action === "model")
      yield* sql.exec(
        "UPDATE ai_credentials SET model=? WHERE account_id=? AND owner=?",
        req.model,
        account.id,
        caller.email,
      )
    else if (req.action === "assign") {
      if (!account.scheduled || !jobs?.assign([{ ...req, provider: account.provider }]))
        return yield* invalid()
    } else {
      const affected = automations.filter((r) => r.account === account.id)

      const replacement = accounts.find(
        (a) => a.id === req.replacement && !a.reconnect && a !== account,
      )

      if (account.primary && accounts.length > 1 && !replacement) return yield* invalid()

      const changes = req.changes.flatMap((change) => {
        const next = accounts.find(
          (a) => a.id === change.account && a !== account && a.scheduled && !a.reconnect,
        )

        return next ? [{ ...change, provider: next.provider }] : []
      })

      if (
        changes.length !== affected.length ||
        affected.some((r) => !changes.some((x) => x.id === r.id)) ||
        (changes.length && !jobs?.assign(changes))
      )
        return yield* invalid()

      if (account.primary && replacement) yield* prefer(replacement.id)
      yield* connect.aiDisconnectForMember(caller, "personal", account.id)
    }

    return { status: 200, body: { ok: true, trace } }
  })
}
