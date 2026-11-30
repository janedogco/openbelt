import { DOES, plural } from "../home/index.ts"
import type { ConnectionView } from "@openbelt/model"
import { providerById } from "../../connections/providers.ts"

/**
 * One line on what a connection holds, for its card on Connections' Browse tab: the catalog's `about` when it came from the
 * catalog, else made from its tools ("Repositories, pull requests and issues"), else how many tools it has.
 *
 * From the tools: each tool's name in words, its verb found anywhere in it (`repos_list_for_user`, `ability_list`), the words
 * after "for", "by", "in" or "with" dropped; a read tool with no verb (a GraphQL query field, `countries`) is something you
 * see. The nouns are grouped by their first word and ranked by how many tools use them; a group says its first word alone
 * when a tool is about just that ("move" for `move_list`, `move_ailment_list`), else its commonest phrase ("edge functions").
 * Three at most, in 45 characters. One group says its verbs instead: "See and create invoices".
 */
export const aboutOf = (
  view: Pick<ConnectionView, "connection" | "provider" | "tools" | "toolCount">,
) => {
  const about = view.provider === undefined ? undefined : providerById(view.provider)?.about

  if (about !== undefined) return about

  const made = fromTools(view.connection, view.tools)

  return made !== ""
    ? made
    : view.toolCount === 0
      ? ""
      : `${view.toolCount} tool${view.toolCount === 1 ? "" : "s"}`
}

const QUALIFIERS = new Set(["for", "by", "in", "with", "from", "to", "on", "of"])

const FILLER = new Set(["a", "an", "the", "all", "my", "tool", "info", "details", "data"])

const MOST = 45

/** What a "get me" tool reads is you, not a kind of thing the connection holds. */
const SELF = /^(me|self|whoami|viewer|current user|authenticated user|my profile)$/

const wordsOf = (name: string) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[\s_./-]+/)
    .filter((w) => w !== "")
    .map((w) => w.toLowerCase())

const singular = (word: string) =>
  word.endsWith("ies")
    ? `${word.slice(0, -3)}y`
    : /(ches|shes|xes)$/.test(word)
      ? word.slice(0, -2)
      : word.endsWith("s") && !word.endsWith("ss")
        ? word.slice(0, -1)
        : word

const and = (items: ReadonlyArray<string>) =>
  items.length <= 1
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} and ${items.at(-1) ?? ""}`

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** A tool's verb (in words: "See") and what it acts on ("pull request"), or nothing to say. */
const parse = (tool: string, service: ReadonlySet<string>, readOnly: boolean) => {
  const words = wordsOf(tool).filter((w) => !service.has(w))
  const at = words.findIndex((w) => DOES.has(w))

  if (at === -1) {
    const noun = words.filter((w) => !FILLER.has(w))

    return readOnly && noun.length > 0 ? { verb: "See", noun: noun.join(" ") } : undefined
  }

  const rest = words.filter((_, i) => i !== at)
  const cut = rest.findIndex((w) => QUALIFIERS.has(w))
  const noun = (cut === -1 ? rest : rest.slice(0, cut)).filter((w) => !FILLER.has(w))

  return noun.length === 0 || SELF.test(noun.join(" "))
    ? undefined
    : { verb: DOES.get(words[at] ?? "") ?? "See", noun: noun.join(" ") }
}

type Group = { count: number; first: number; phrases: Map<string, number>; verbs: Array<string> }

const fromTools = (
  connection: string,
  tools: ReadonlyArray<{ readonly tool: string; readonly readOnly: boolean }>,
) => {
  const service = new Set([...wordsOf(connection), "api"])

  const parsed = [...tools.filter((t) => t.readOnly), ...tools.filter((t) => !t.readOnly)].flatMap(
    (t) => {
      const name = t.tool.startsWith(`${connection}.`)
        ? t.tool.slice(connection.length + 1)
        : t.tool

      const said = parse(name, service, t.readOnly)

      return said === undefined ? [] : [said]
    },
  )

  const groups = new Map<string, Group>()

  parsed.forEach(({ verb, noun }, i) => {
    const key = singular(noun.split(" ")[0] ?? noun)
    const group: Group = groups.get(key) ?? { count: 0, first: i, phrases: new Map(), verbs: [] }
    const phrase = noun.includes(" ") ? noun : singular(noun)

    group.count++
    group.phrases.set(phrase, (group.phrases.get(phrase) ?? 0) + 1)
    group.verbs.push(verb)
    groups.set(key, group)
  })

  const ranked = [...groups].toSorted(([, a], [, b]) => b.count - a.count || a.first - b.first)

  const said = ([key, group]: (typeof ranked)[number]) => {
    if (group.phrases.has(key)) return plural(key)

    const [top = key] = [...group.phrases].toSorted(([, a], [, b]) => b - a)[0] ?? []

    return plural(top)
  }

  const [only] = ranked

  if (ranked.length === 1 && only !== undefined) {
    const verbs = [...new Set(only[1].verbs)].map((v, i) => (i === 0 ? v : v.toLowerCase()))

    return sentence(`${and(verbs)} ${said(only)}`)
  }

  let shown = ranked.slice(0, 3).map(said)

  while (shown.length > 1 && and(shown).length > MOST) shown = shown.slice(0, -1)

  return sentence(and(shown))
}
