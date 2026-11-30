import type { Page, Request } from "playwright-core"
import { type CheckStep, KEYS, MODIFIERS } from "@openbelt/model"
import { selectorProblem } from "./selectors.ts"

export const LOAD_TIMEOUT_MS = 15_000

export const RETRY_MS = 3000

const POLL_MS = 100

export class Problem extends Error {}

export const reason = (cause: unknown) =>
  cause instanceof Problem
    ? cause.message
    : ((cause instanceof Error ? cause.message : String(cause)).split("\n")[0] ?? "")

const seconds = (ms: number) => `${ms / 1000}s`

export const within = async <A>(ms: number, what: string, run: () => Promise<A>) => {
  let timer: ReturnType<typeof setTimeout> | undefined

  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Problem(`${what} took longer than ${seconds(ms)}`)), ms)
  })

  try {
    return await Promise.race([run(), late])
  } catch (cause) {
    throw cause instanceof Problem ? cause : new Problem(reason(cause))
  } finally {
    clearTimeout(timer)
  }
}

/**
 * How long a page must make no new request, with none in flight, to count as settled after a step: a click's fetch starts within
 * a few ms of the click. Before the page is read (an eval, or the report at the end) the wait is longer: a page that navigates
 * a moment after a step (a timer, a redirect) would take the page away mid-read, and a request it makes a moment later belongs
 * in the report. Actions and expects wait for a new page by themselves.
 */
const QUIET_MS = { step: 50, read: 200 } as const

export const settle = (page: Page, before: keyof typeof QUIET_MS = "step") =>
  new Promise<void>((resolve) => {
    const active = new Set<Request>()
    let idle: ReturnType<typeof setTimeout>

    const done = () => {
      clearTimeout(idle)
      clearTimeout(limit)
      page.off("request", started)
      page.off("requestfinished", finished)
      page.off("requestfailed", finished)
      resolve()
    }

    const quiet = () => {
      clearTimeout(idle)

      if (active.size === 0) idle = setTimeout(done, QUIET_MS[before])
    }

    const started = (request: Request) => {
      active.add(request)
      quiet()
    }

    const finished = (request: Request) => {
      active.delete(request)
      quiet()
    }

    const limit = setTimeout(done, 2000)
    page.on("request", started)
    page.on("requestfinished", finished)
    page.on("requestfailed", finished)
    quiet()
  })

/** The color codes Playwright's call log carries for a terminal (ESC [ n m). */
const TERMINAL_STYLE = new RegExp(`${String.fromCharCode(27)}\\[\\d+m`, "g")

/**
 * Why Playwright couldn't act on an element, from its call log: what covers it, or that it isn't visible, stable or enabled. Its
 * first line alone says only that it timed out.
 */
export const blockedBy = (cause: unknown) => {
  const text = cause instanceof Error ? cause.message : String(cause)

  const why = text
    .split("\n")
    .map((line) => line.replaceAll(TERMINAL_STYLE, "").trim().replace(/^-\s*/, ""))
    .findLast((line) =>
      /intercepts pointer events|not visible|not stable|not enabled|outside of the viewport|not attached/.test(
        line,
      ),
    )

  return why ?? reason(cause)
}

export const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms)
  })

export const short = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max)}… (cut at ${max} of ${text.length} characters)` : text

export const json = (value: string | number | boolean) => JSON.stringify(value)

export const quote = (text: string) => json(short(text, 200))

export type Outcome<A> = { readonly done: A } | { readonly not: string }

export const DONE = { done: undefined }

export const poll = async <A>(
  ms: number,
  stop: AbortSignal,
  attempt: () => Outcome<A> | Promise<Outcome<A>>,
) => {
  const deadline = Date.now() + ms

  for (;;) {
    if (stop.aborted) throw new Problem("the check stopped")

    const outcome = await attempt()

    if ("done" in outcome) return outcome.done

    if (Date.now() >= deadline) throw new Problem(`${outcome.not} (after ${seconds(ms)})`)

    await sleep(POLL_MS)
  }
}

/** Whether a chord's key is a letter or digit, which the browser names by the character itself. */
export const isCharKey = (key: string): boolean => /^[A-Za-z0-9]$/.test(key)

export const chordOf = (value: string) => {
  const parts = value === "+" ? ["+"] : value.split("+")
  const key = parts.at(-1) ?? ""
  const modifiers = parts.slice(0, -1).map((part) => MODIFIERS.find((m) => m === part))
  const named = KEYS.find((k) => k === key)

  const char = parts.length === 1 ? key.length === 1 : isCharKey(key)

  if (modifiers.some((m) => m === undefined) || (!char && named === undefined)) return undefined

  return { modifiers: modifiers.filter((m) => m !== undefined), named, key }
}

const OWNERS = {
  to: ["drag"],
  state: ["wait"],
  text: ["expect"],
  textIncludes: ["expect"],
  count: ["expect"],
  visible: ["expect"],
  checked: ["expect"],
  attr: ["expect"],
  script: ["eval"],
  status: ["expect"],
  path: ["expect"],
} as const

const ON_ELEMENTS = [
  "text",
  "textIncludes",
  "value",
  "count",
  "visible",
  "checked",
  "attr",
] as const

const NEEDS_SELECTOR = new Set([
  "click",
  "fill",
  "type",
  "select",
  "check",
  "uncheck",
  "hover",
  "drag",
  "expect",
  "upload",
])

const REQUIRES = [
  ["fill", "value", 'what the field should hold ("" empties it)'],
  ["type", "value", "the text to type"],
  ["select", "value", "the option's value or label"],
  ["drag", "to", "a selector for where to drop it"],
  ["upload", "value", 'the file names to choose, like "photo.png" or "a.pdf:20MB,b.jpg"'],
] as const

const PLACEHOLDER = /\{\{([A-Za-z_][A-Za-z0-9_]*)\}\}/g

const FILLED = [
  "selector",
  "value",
  "to",
  "text",
  "textIncludes",
  "script",
  "assert",
  "path",
] as const

const usedBy = (step: CheckStep) =>
  [...FILLED.map((field) => step[field]), step.attr?.value].flatMap((text) =>
    text === undefined ? [] : [...text.matchAll(PLACEHOLDER)].map((match) => match[1] ?? ""),
  )

export const stepProblem = (step: CheckStep, index: number) => {
  const which = `step ${index + 1} (${step.action})`
  const { action, value } = step
  const selector = step.selector?.replaceAll(PLACEHOLDER, "x")

  for (const [field, owners] of Object.entries(OWNERS)) {
    if (field in step && !owners.some((owner) => owner === action)) {
      return `${which}: ${field} is for ${owners.join(", ")} steps${owners.some((o) => o === "expect") ? `; to assert it, add { action: "expect", selector, ${field} }` : ""}`
    }
  }

  if (step.save !== undefined && action !== "eval" && action !== "expect" && action !== "wait") {
    return `${which}: save is for eval (keeps what the script returns), expect and wait (keep the element's text) steps`
  }

  if (step.save !== undefined && action === "wait" && step.selector === undefined) {
    return `${which}: save on a wait needs selector, the element whose text to keep`
  }

  for (const given of [selector, step.to?.replaceAll(PLACEHOLDER, "x")]) {
    const problem = given === undefined ? undefined : selectorProblem(given)

    if (problem !== undefined) {
      return `${which}: ${problem}. A selector is CSS, as document.querySelectorAll takes it, or text=Label.`
    }
  }

  if (step.path !== undefined && step.status === undefined) {
    return `${which}: path is for an expect with status, the request it's about: add status, e.g. 403`
  }

  if (step.status !== undefined) {
    const mixed = [...ON_ELEMENTS, "selector", "save"].find((field) => field in step)

    if (mixed !== undefined) {
      return `${which}: status checks the page's last data request, not an element: put ${mixed} in an expect step of its own`
    }

    return undefined
  }

  if (NEEDS_SELECTOR.has(action) && selector === undefined) {
    return `${which} needs selector: a CSS selector, or text=Label`
  }

  const required = REQUIRES.find(([owner]) => owner === action)

  if (required !== undefined && step[required[1]] === undefined) {
    return `${which} needs ${required[1]}: ${required[2]}`
  }

  if (
    action === "scroll" &&
    (selector === undefined ? value !== "top" && value !== "bottom" : value !== undefined)
  ) {
    return `${which} needs selector (scroll it into view) or value: "top" or "bottom", not both`
  }

  if (action === "press" && chordOf(value ?? "") === undefined) {
    return `${which} needs value: one of ${KEYS.join(", ")}, or a single character, optionally after modifiers (${MODIFIERS.join(", ")}) joined with +, like "Shift+Enter" or "Control+a"`
  }

  if (action === "goto" && (value === undefined || /^[a-z]+:|^\/\//i.test(value))) {
    return `${which} needs value: a path inside the app, like "admin.html" or "" for its first page, or another app's page in a preview environment ("/a/<app>/_preview/<env>/")`
  }

  if (action === "wait" && step.state !== undefined && selector === undefined) {
    return `${which}: state needs selector, the element to wait for`
  }

  if (
    action === "wait" &&
    selector === undefined &&
    step.ms === undefined &&
    step.assert === undefined
  ) {
    return `${which} needs selector (wait until it's visible, or in state), assert (until it's true) or ms (wait that long)`
  }

  if (
    action === "expect" &&
    step.text === undefined &&
    step.textIncludes === undefined &&
    value === undefined &&
    step.count === undefined &&
    step.visible === undefined &&
    step.checked === undefined &&
    step.attr === undefined
  ) {
    return `${which} needs something to expect: text, textIncludes, value, count, visible, checked or attr; or status (and no selector) for the page's last data request`
  }

  if (action === "eval" && (step.script ?? "").trim() === "") {
    return `${which} needs script: the body of an async function to run in the page, e.g. "return document.title"`
  }

  return undefined
}

export const flowProblem = (steps: ReadonlyArray<CheckStep>, people: ReadonlyArray<string>) => {
  const saved = new Set<string>()

  for (const [index, step] of steps.entries()) {
    const which = `step ${index + 1} (${step.action})`
    const unknown = usedBy(step).find((name) => !saved.has(name))

    if (unknown !== undefined) {
      return `${which} uses {{${unknown}}}, but no step before it saves ${unknown}: add save: "${unknown}" to an earlier eval, expect or wait step`
    }

    if (step.as !== undefined && !people.includes(step.as)) {
      return `${which} has as: "${step.as}", which isn't one of people (${people.join(", ")}): add it to people`
    }

    if (step.save !== undefined) saved.add(step.save)
  }

  return undefined
}

type FilledStep = { -readonly [K in keyof CheckStep]: CheckStep[K] }

export const fillSaved = (step: CheckStep, saved: ReadonlyMap<string, string>): CheckStep => {
  const fill = (text: string) =>
    text.replaceAll(PLACEHOLDER, (whole, name: string) => saved.get(name) ?? whole)

  const filled: FilledStep = { ...step }

  for (const field of FILLED) {
    const text = step[field]

    if (text !== undefined) filled[field] = fill(text)
  }

  if (step.attr !== undefined) {
    filled.attr = { name: step.attr.name, value: fill(step.attr.value) }
  }

  return filled
}

const OTHER_IN_ENV = /^\/a\/[a-z0-9-]+\/_preview\/([a-z0-9-]+)\//

export const gotoUrl = (root: string, value: string) => {
  const current = new URL(root)
  const previewEnv = /^\/_preview\/([^/]+)\//.exec(current.pathname)?.[1]

  const scoped =
    current.pathname !== "/" &&
    (value === current.pathname.slice(0, -1) || value.startsWith(current.pathname))

  const candidate =
    OTHER_IN_ENV.test(value) || scoped
      ? new URL(value, root)
      : new URL(root + value.replace(/^\//, ""))

  if (candidate.origin !== current.origin)
    throw new Problem(`goto "${value}" leaves ${current.origin}`)

  if (previewEnv !== undefined) {
    const otherMatch = OTHER_IN_ENV.exec(candidate.pathname)

    const stays =
      candidate.pathname === current.pathname.slice(0, -1) ||
      candidate.pathname.startsWith(current.pathname) ||
      otherMatch?.[1] === previewEnv

    if (!stays) throw new Problem(`goto "${value}" leaves preview environment "${previewEnv}"`)
  }

  return candidate.toString()
}

export const label = (step: CheckStep) => {
  const named = (name: string, value: string | number | boolean | undefined) =>
    value === undefined ? undefined : `${name}=${json(value)}`

  return [
    step.action,
    step.selector,
    step.value === undefined
      ? undefined
      : step.action === "expect"
        ? `value=${json(step.value)}`
        : json(step.value),
    step.to === undefined ? undefined : `to ${step.to}`,
    step.state,
    named("text", step.text),
    named("textIncludes", step.textIncludes),
    named("count", step.count),
    named("visible", step.visible),
    named("checked", step.checked),
    step.attr === undefined ? undefined : `attr ${step.attr.name}=${json(step.attr.value)}`,
    named("status", step.status),
    named("path", step.path),
    step.script === undefined ? undefined : short(step.script.trim().replace(/\s+/g, " "), 80),
    step.assert === undefined ? undefined : `(assert ${short(step.assert.trim(), 80)})`,
  ]
    .filter((part) => part !== undefined)
    .join(" ")
}
