/**
 * check_app's arguments as their writer meant them, before the parameters judge them. Each rule is a shape agents sent that was
 * refused or silently misread (dogfood rounds, prod logs). Every rewrite, and every key nothing reads, is said in notes, so a
 * check never quietly runs something other than what was sent.
 */
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

/** Arguments, or one step, as sent: JSON fields by name. */
const FieldsSchema = Schema.Record(Schema.String, Schema.Json)

export type Fields = typeof FieldsSchema.Type

type Json = Schema.Json

/** The arguments to judge, and what was read differently; or why they can't be read. */
export type Read =
  | { readonly args: Fields; readonly notes: ReadonlyArray<string> }
  | { readonly refused: string }

const asFields = Schema.decodeUnknownOption(FieldsSchema)

const asText = Schema.decodeUnknownOption(Schema.String)

const asNumber = Schema.decodeUnknownOption(Schema.Number)

const asList = Schema.decodeUnknownOption(Schema.Array(Schema.Json))

const listInText = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Schema.Json)))

const booleanInText = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Boolean))

/** Actions agents name that check_app calls something else. */
const ACTIONS = new Map([
  ["waitFor", "wait"],
  ["waitForSelector", "wait"],
  ["sleep", "wait"],
  ["pause", "wait"],
  ["delay", "wait"],
  ["navigate", "goto"],
  ["visit", "goto"],
  ["open", "goto"],
  ["evaluate", "eval"],
  ["assert", "eval"],
  ["tap", "click"],
  ["selectOption", "select"],
])

/** What to say for an action check_app has no counterpart for. */
const NO_ACTION = new Map([
  ["fillForm", "fill, once per field"],
  ["submit", 'click on the submit button, or press with value "Enter"'],
  ["clear", 'fill with value ""'],
  ["keyboard", 'press with value, e.g. "Enter"'],
  ["dblclick", "click (there is no double-click)"],
])

/** Expect fields from Playwright's matchers, as check_app names them, and how their value reads. */
const EXPECTS: ReadonlyArray<readonly [string, string, (value: Json) => Json]> = [
  ["contains", "textIncludes", (value) => value],
  ["toContain", "textIncludes", (value) => value],
  ["toContainText", "textIncludes", (value) => value],
  ["includes", "textIncludes", (value) => value],
  ["textContains", "textIncludes", (value) => value],
  ["toHaveText", "text", (value) => value],
  ["equals", "text", (value) => value],
  ["toHaveCount", "count", (value) => value],
  ["toHaveValue", "value", (value) => value],
  ["toBeVisible", "visible", (value) => value !== false],
  ["toBeHidden", "visible", (value) => value === false],
  ["hidden", "visible", (value) => value !== true],
  ["toBeChecked", "checked", (value) => value !== false],
]

const CHECKS = ["text", "textIncludes", "value", "count", "visible", "checked", "attr", "status"]

/** What a key nothing reads most likely meant, for its note. */
const MEANT = new Map([
  ["url", "path"],
  ["href", "path"],
  ["viewport", "width"],
  ["mobile", "width: 390"],
  ["user", "as"],
  ["users", "people"],
  ["person", "as"],
  ["expression", "assert, or script on an eval"],
  ["condition", "assert"],
  ["label", "value"],
  ["target", "to (drag) or selector"],
  ["locator", "selector"],
  ["element", "selector"],
  ["css", "selector"],
  ["textExcludes", "an eval with assert, e.g. \"!document.body.innerText.includes('x')\""],
])

const ABSOLUTE = /^[a-z][a-z0-9+.-]*:|^\/\//i

const textOf = (value: Json | undefined) => Option.getOrUndefined(asText(value))

/** A whole number, sent as one or as its digits. */
const numberOf = (value: Json | undefined) => {
  const text = textOf(value)?.trim()

  return text !== undefined && /^\d+$/.test(text)
    ? Number(text)
    : Option.getOrUndefined(asNumber(value))
}

const ignoredNote = (where: string, key: string) => {
  const meant = MEANT.get(key)

  return `${where}ignored ${key}${meant === undefined ? "" : `; did you mean ${meant}?`}`
}

/** A JSON value sent as text ("[...]", "true", "390") where check_app takes the value itself; undefined if it isn't one. */
const TOP_TYPES: ReadonlyArray<readonly [string, (text: string) => Json | undefined]> = [
  ["steps", (text) => Option.getOrUndefined(listInText(text))],
  ["people", (text) => Option.getOrUndefined(listInText(text))],
  ["width", (text) => (/^\d+$/.test(text.trim()) ? Number(text) : undefined)],
  ["screenshot", (text) => Option.getOrUndefined(booleanInText(text))],
  ["readonly", (text) => Option.getOrUndefined(booleanInText(text))],
  ["public", (text) => Option.getOrUndefined(booleanInText(text))],
]

/** One step as meant: its fields under the names check_app reads, each rewrite noted. "screenshot" for a screenshot step. */
const stepAsMeant = (given: Fields, which: string, notes: Array<string>) => {
  const f = new Map<string, Json>()
  const said = (what: string) => notes.push(`${which}: ${what}`)

  for (const [key, value] of Object.entries(given)) {
    if (key.trim() !== key) said(`read "${key}" as ${key.trim()}`)

    f.set(key.trim(), value)
  }

  // { fill: { selector, value } }: the action's own fields under its name.
  const nested = f.has("action")
    ? undefined
    : [...f].find(([, value]) => Option.isSome(asFields(value)))

  if (nested !== undefined) {
    f.delete(nested[0])
    f.set("action", nested[0])

    for (const [key, value] of Object.entries(Option.getOrElse(asFields(nested[1]), () => ({})))) {
      f.set(key, value)
    }
  }

  const named = textOf(f.get("action"))

  if (named === "screenshot") return "screenshot"

  const alias = named === undefined ? undefined : ACTIONS.get(named)

  const move = (from: string, to: string) => {
    const value = f.get(from)

    if (value === undefined || f.has(to)) return

    f.set(to, value)
    f.delete(from)
    said(`read ${from} as ${to}`)
  }

  if (named !== undefined && alias !== undefined) {
    const action = named === "open" && f.has("selector") ? "click" : alias

    f.set("action", action)
    said(`read action ${named} as ${action}`)

    if (named === "assert" && !f.has("assert")) {
      const condition =
        f.get("expression") ?? f.get("condition") ?? f.get("value") ?? f.get("script")

      const script = textOf(condition)

      if (script !== undefined && /\breturn\b/.test(script)) {
        f.set("script", script)
        f.set("assert", "result")
      } else {
        f.set("assert", condition ?? null)
        f.set("script", "return null")
      }

      for (const key of ["expression", "condition", "value"]) f.delete(key)
    }

    if (action === "wait" && !f.has("ms") && !f.has("selector")) {
      const ms =
        numberOf(f.get("duration")) ?? numberOf(f.get("value")) ?? numberOf(f.get("timeout"))

      if (ms !== undefined) {
        f.set("ms", ms)

        for (const key of ["duration", "value", "timeout"]) f.delete(key)
      }
    }
  }

  for (const key of ["timeout", "duration", "timeoutMs"]) {
    const ms = numberOf(f.get(key))

    if (ms === undefined) continue

    if (!f.has("ms")) {
      f.set("ms", ms)
      said(`read ${key} as ms`)
    }

    f.delete(key)
  }

  const action = textOf(f.get("action"))

  if (action === "goto") for (const key of ["path", "url", "href"]) move(key, "value")

  if (action === "press") for (const key of ["key", "keys"]) move(key, "value")

  if (action === "select") for (const key of ["label", "option"]) move(key, "value")

  if (action === "wait") move("until", "assert")

  const clickText = textOf(f.get("text"))

  if (
    (action === "click" || action === "hover" || action === "check" || action === "uncheck") &&
    !f.has("selector") &&
    clickText !== undefined
  ) {
    f.set("selector", `text=${clickText}`)
    f.delete("text")
    said(`read text as selector "text=${clickText}"`)
  }

  const state = f.get("state")

  if (
    action === "wait" &&
    (f.has("text") || f.has("textIncludes")) &&
    state !== "hidden" &&
    state !== "detached"
  ) {
    f.set("action", "expect")
    f.delete("state")
    said("read a wait for text as an expect (it retries until the text is there, for ms)")
  }

  if (f.get("action") === "expect") expectAsMeant(f, said)

  if (f.get("action") === "eval" && !f.has("script")) {
    const script = textOf(f.get("expression")) ?? textOf(f.get("code")) ?? textOf(f.get("js"))

    if (script !== undefined || f.has("assert")) {
      f.set("script", script ?? "return null")

      for (const key of ["expression", "code", "js"]) f.delete(key)
    }
  }

  return f
}

const expectAsMeant = (f: Map<string, Json>, said: (what: string) => void) => {
  for (const [from, to, as] of EXPECTS) {
    const value = f.get(from)

    if (value !== undefined && !f.has(to)) {
      f.set(to, as(value))
      f.delete(from)
      said(`read ${from} as ${to}: ${JSON.stringify(f.get(to))}`)
    }
  }

  const state = f.get("state")

  if (state === "visible" || state === "hidden") {
    if (!f.has("visible")) f.set("visible", state === "visible")

    f.delete("state")
    said(`read state as visible: ${JSON.stringify(f.get("visible"))}`)
  }

  if (!f.has("selector") && !f.has("status")) {
    const text = f.get("text")

    if (text !== undefined && !f.has("textIncludes")) {
      f.set("textIncludes", text)
      f.delete("text")
    }

    if (f.has("textIncludes")) {
      f.set("selector", "body")
      said("no selector: expected textIncludes in the whole page (body)")
    }
  }

  if (f.has("selector") && !CHECKS.some((key) => f.has(key))) {
    f.set("visible", true)
    said("nothing to expect: expected the element to be visible")
  }
}

/** Why a step's action can't run, naming what to send instead. */
const actionProblem = (
  action: string | undefined,
  which: string,
  actions: ReadonlyArray<string>,
) => {
  if (action === undefined) {
    return `${which} has no action: each step is { action, ... }, e.g. { "action": "click", "selector": "#save" }; actions are ${actions.join(", ")}`
  }

  if (actions.includes(action)) return undefined

  const hint = NO_ACTION.get(action)

  return `${which}: "${action}" isn't an action${hint === undefined ? "" : `: use ${hint}`}. Actions are ${actions.join(", ")}`
}

/**
 * check_app's arguments as meant. topKeys and stepKeys are the fields the parameters take (a key outside them is dropped, with
 * a note); shorthand reads { click: "#x" } steps first.
 */
export const readCheckArgs = (
  sent: Fields,
  topKeys: ReadonlyArray<string>,
  stepKeys: ReadonlyArray<string>,
  actions: ReadonlyArray<string>,
  shorthand: (step: Fields) => Fields,
): Read => {
  const notes: Array<string> = []
  const f = new Map<string, Json>(Object.entries(sent))

  for (const [key, parse] of TOP_TYPES) {
    const text = textOf(f.get(key))
    const value = text === undefined ? undefined : parse(text)

    if (value !== undefined) {
      f.set(key, value)
      notes.push(`read ${key} sent as text as its JSON value`)
    }
  }

  const app = textOf(f.get("app"))

  if (app !== undefined && ABSOLUTE.test(app.trim())) {
    return {
      refused: `app is the app's name, like "tasks", not a URL: app_info or search gives it. A page inside the app goes in path ("admin.html"), a preview environment in preview ("qa")`,
    }
  }

  if (app !== undefined && /[A-Z]/.test(app) && /^[a-z0-9-]+$/i.test(app.trim())) {
    f.set("app", app.trim().toLowerCase())
    notes.push(`read app "${app}" as "${app.trim().toLowerCase()}"`)
  }

  const url = textOf(f.get("url"))

  if (url !== undefined && !f.has("path")) {
    if (ABSOLUTE.test(url)) {
      return {
        refused: `url is the page's address; check_app takes path, a page inside the app ("admin.html?tab=2"), with app and preview naming which app and environment`,
      }
    }

    f.set("path", url)
    f.delete("url")
    notes.push("read url as path")
  }

  for (const key of ["env", "environment"]) {
    const env = textOf(f.get(key))

    if (env !== undefined && !f.has("preview")) {
      f.set("preview", env)
      f.delete(key)
      notes.push(`read ${key} as preview`)
    }
  }

  const people = Option.getOrUndefined(asList(f.get("people")))
  const as = textOf(f.get("as"))

  if (people !== undefined && as !== undefined) {
    const nameOf = (person: Json) =>
      textOf(person) ??
      Option.match(asFields(person), { onNone: () => undefined, onSome: (p) => textOf(p["name"]) })

    const first = people.some((person) => nameOf(person) === as)
      ? people.filter((person) => nameOf(person) === as)
      : [as]

    const together = [...first, ...people.filter((person) => nameOf(person) !== as)]

    f.set("people", together)
    f.delete("as")
    notes.push(
      `read people and as together as people: ${JSON.stringify(together)}, ${as} first (steps without as run as ${as})`,
    )
  }

  const steps = Option.getOrUndefined(asList(f.get("steps")))

  if (steps !== undefined) {
    const read: Array<Json> = []
    let shot = false

    for (const [index, given] of steps.entries()) {
      const which = `step ${index + 1}`
      const fields = Option.getOrUndefined(asFields(given))

      if (fields === undefined) {
        const text = textOf(given)

        if (text !== undefined) {
          return {
            refused: `${which} is the text ${JSON.stringify(text.slice(0, 60))}: each step is an object, e.g. { "action": "click", "selector": "text=Add" }`,
          }
        }

        read.push(given)
        continue
      }

      const step = stepAsMeant(shorthand(fields), which, notes)

      if (step === "screenshot") {
        shot = true
        notes.push(`${which}: screenshot isn't a step; took one after the steps (screenshot: true)`)
        continue
      }

      const action = textOf(step.get("action"))
      const problem = actionProblem(action, which, actions)

      if (problem !== undefined) return { refused: problem }

      for (const key of step.keys()) {
        if (stepKeys.includes(key)) continue

        notes.push(ignoredNote(`step ${read.length + 1} (${action ?? ""}): `, key))
        step.delete(key)
      }

      read.push(Object.fromEntries(step))
    }

    f.set("steps", read)

    if (shot && !f.has("screenshot")) f.set("screenshot", true)
  }

  for (const key of f.keys()) {
    if (topKeys.includes(key)) continue

    notes.push(ignoredNote("", key))
    f.delete(key)
  }

  return { args: Object.fromEntries(f), notes }
}
