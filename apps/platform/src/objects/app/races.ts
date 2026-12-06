import type { AppConfig } from "@openbelt/model"
import { functionsRunIn } from "./capabilities.ts"
import { functionPath } from "./functions-protocol.ts"

const READS = "get|list"

const WRITES = "set|update|delete"

/**
 * The collections `code` calls one of `methods` on: `collection("plans").set(` or `const plans = db.collection("plans")`
 * then `plans.set(`. A text scan: a collection named by a variable, or reached through a helper, isn't seen.
 */
const touched = (code: string, methods: string): ReadonlySet<string> => {
  const names = new Set<string>()

  for (const m of code.matchAll(
    new RegExp(
      `collection\\(\\s*["'\`]([^"'\`]+)["'\`]\\s*\\)\\s*\\.\\s*(?:${methods})\\s*\\(`,
      "g",
    ),
  ))
    names.add(m[1] ?? "")

  for (const [, bound = "", name = ""] of code.matchAll(
    /(?:const|let|var)\s+([\w$]+)\s*=\s*[\w$.]*collection\(\s*["'`]([^"'`]+)["'`]\s*\)/g,
  ))
    if (
      new RegExp(
        `(?<![\\w$.])${bound.replaceAll("$", "\\$")}\\s*\\.\\s*(?:${methods})\\s*\\(`,
      ).test(code)
    )
      names.add(name)

  return names
}

/** A fetch that changes something outside, which makes a run that then meets a changed read fail instead of running again. */
const sendsOut = (code: string) =>
  /\bfetch\s*\(/.test(code) && /\bmethod\s*:\s*["'`](?:POST|PUT|PATCH|DELETE)["'`]/i.test(code)

/**
 * Deploy warnings for a function people call (not a webhook, schedule or trigger, and not run by another function) that
 * reads and writes a collection a webhook writes too, and sends a fetch that changes something outside: when the webhook
 * lands during that fetch, the function can't commit and isn't run again. Writes a function makes through ctx.call commit
 * on their own, so they don't count; a webhook's do, since they are its own. Missed: a fetch whose method is a variable,
 * a connection tool, and what `touched` can't see.
 */
export const webhookRaces = (
  config: AppConfig,
  codes: ReadonlyMap<string, string>,
): ReadonlyArray<string> => {
  const hooks = Object.keys(config.webhooks ?? {})

  if (hooks.length === 0) return []

  const runByOthers = new Set([
    ...hooks,
    ...Object.keys(config.schedules ?? {}),
    ...Object.keys(config.triggers ?? {}),
    ...[...codes.values()].flatMap((code) => [...functionsRunIn(code).keys()]),
  ])

  const writesOf = (fn: string, seen: Set<string> = new Set()): ReadonlySet<string> => {
    const code = codes.get(fn)

    if (code === undefined || seen.has(fn)) return new Set()

    seen.add(fn)

    return new Set([
      ...touched(code, `${WRITES}|add`),
      ...[...functionsRunIn(code)]
        .filter(([, how]) => how === "ctx.call")
        .flatMap(([called]) => [...writesOf(called, seen)]),
    ])
  }

  const hookWrites = hooks.map((hook) => ({ hook, writes: writesOf(hook) }))

  return [...codes].flatMap(([fn, code]) => {
    if (runByOthers.has(fn) || !sendsOut(code)) return []

    const reads = touched(code, READS)

    return [...touched(code, WRITES)]
      .filter((collection) => reads.has(collection))
      .flatMap((collection) => {
        const racing = hookWrites.filter((h) => h.writes.has(collection)).map((h) => h.hook)

        if (racing.length === 0) return []

        const by = racing.map((h) => `"${h}"`).join(" and ")

        return [
          `${functionPath(fn)} reads and writes "${collection}" around a fetch that changes something outside, and the webhook ${by} writes "${collection}" too: when the webhook lands during that fetch (Stripe's often does), "${fn}" fails with a conflict although the outside call worked, because a run that already called out isn't run again. Let the webhook be the only writer of "${collection}", or do the write in a function of its own run with ctx.call before the fetch (docs({ page: "functions", section: "Transactions and retries" }))`,
        ]
      })
  })
}
