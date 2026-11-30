import type { Page } from "playwright-core"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { CheckStep } from "@openbelt/model"
import { ROLES, selectorChain } from "./selectors.ts"
import { autoReturn, hiddenWhy, markHoverHost } from "./hints.ts"
import {
  DONE,
  json,
  type Outcome,
  poll,
  Problem,
  quote,
  reason,
  RETRY_MS,
  short,
  within,
} from "./steps-validate.ts"

const EVAL_MS = 5000

const MAX_RESULT = 1500

export const PAGE_LIB = `
  const clean = (s) => String(s == null ? "" : s).trim().replace(/\\s+/g, " ")
  const shown = (el) => {
    if (el.getClientRects().length === 0) return false
    const style = getComputedStyle(el)
    return style.visibility !== "hidden" && style.opacity !== "0"
  }
  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"])
  // A chain of segments (selectors.ts, Segment), each run against what the one before found. Its helpers stay inside, out of
  // the way of the names the steps' own page code declares.
  const find = (() => {
  const ROLES = ${JSON.stringify(ROLES)}
  const textOf = (el) => el.tagName === "INPUT" && (el.type === "button" || el.type === "submit") ? clean(el.value) : clean(el.textContent)
  const shows = (el, text, exact) => !SKIP.has(el.tagName) && (exact ? textOf(el) === text : textOf(el).includes(text))
  const under = (scopes, css) => [...new Set(scopes.flatMap((scope) => [...scope.querySelectorAll(css)]))]
  const innermost = (els, holds) => els.filter((el) => holds(el) && ![...el.children].some(holds))
  const labelOf = (el) => clean(el.getAttribute("aria-label") || (el.labels && el.labels[0] ? el.labels[0].textContent : "") || "")
  const nameOf = (el) => (labelOf(el) || textOf(el) || clean(el.getAttribute("title")) || clean(el.getAttribute("alt"))).toLowerCase()
  return (chain) => chain.reduce((scopes, seg) => {
    if ("nth" in seg) {
      const one = scopes[seg.nth < 0 ? scopes.length + seg.nth : seg.nth]
      return one ? [one] : []
    }
    if ("text" in seg) {
      const text = clean(seg.text)
      return innermost(under(scopes, scopes[0] === document ? "body *" : "*"), (el) => shows(el, text, seg.exact))
    }
    if ("role" in seg) {
      const els = under(scopes, ROLES[seg.role])
      return seg.name === null ? els : els.filter((el) => nameOf(el).includes(clean(seg.name).toLowerCase()))
    }
    if ("label" in seg) return under(scopes, "input,textarea,select,[contenteditable]").filter((el) => labelOf(el).includes(clean(seg.label)))
    if ("placeholder" in seg) return under(scopes, "[placeholder]").filter((el) => clean(el.getAttribute("placeholder")).includes(clean(seg.placeholder)))
    const els = under(scopes, seg.css).filter((el) => seg.has.every((h) => shows(el, clean(h.text), h.exact)))
    return seg.innermost ? els.filter((el) => !els.some((other) => other !== el && el.contains(other))) : els
  }, [document])
  })()
  const pick = (all) => all.find(shown) || all[0] || null
  const field = (el) => el.tagName === "INPUT" || el.tagName === "SELECT" || el.tagName === "TEXTAREA"
  const box = (el) => el.tagName === "INPUT" && (el.type === "checkbox" || el.type === "radio")
  const describe = (el) => el === null ? null : {
    tag: el.tagName.toLowerCase(),
    visible: shown(el),
    text: clean(el instanceof HTMLElement ? el.innerText : el.textContent).slice(0, 500),
    value: field(el) ? String(el.value) : null,
    checked: box(el) ? el.checked : null,
  }
`

/** A selector as the page's find() takes it: its chain, as JSON. Steps are judged before they run, so it reads. */
export const chainOf = (selector: string) => {
  const read = selectorChain(selector)

  return JSON.stringify(
    "chain" in read ? read.chain : [{ css: selector, has: [], innermost: false }],
  )
}

export const inPage = (body: string) => `(() => {${PAGE_LIB}\n${body}\n})()`

export const pageAnswer = <A>(schema: Schema.Codec<A, A>) => {
  const decode = Schema.decodeUnknownOption(Schema.fromJsonString(schema))

  return (raw: string) =>
    Option.getOrThrowWith(decode(raw), () => new Problem("the page's answer couldn't be read"))
}

const Seen = Schema.Struct({
  tag: Schema.String,
  visible: Schema.Boolean,
  text: Schema.String,
  value: Schema.NullOr(Schema.String),
  checked: Schema.NullOr(Schema.Boolean),
})

type Seen = typeof Seen.Type

const Found = Schema.Struct({
  count: Schema.Number,
  shown: Schema.Number,
  element: Schema.NullOr(Seen),
  matchesText: Schema.Boolean,
  includesText: Schema.Boolean,
  attr: Schema.NullOr(Schema.String),
})

type Found = typeof Found.Type

const Invalid = Schema.Struct({ invalid: Schema.String })

const decodeProbe = pageAnswer(Schema.Union([Invalid, Found]))

export const probe = async (
  page: Page,
  selector: string,
  attr?: string,
  want: Pick<CheckStep, "text" | "textIncludes"> = {},
) => {
  const raw = await within(5000, "looking at the page", () =>
    page.evaluate(
      inPage(`
        let all
        try { all = find(${chainOf(selector)}) } catch (e) { return JSON.stringify({ invalid: String(e && e.message || e) }) }
        const el = pick(all)
        const attr = ${json(attr ?? "")}
        const text = el === null ? "" : clean(el instanceof HTMLElement ? el.innerText : el.textContent)
        return JSON.stringify({
          count: all.length,
          shown: all.filter(shown).length,
          element: describe(el),
          matchesText: text === ${json(want.text?.trim().replace(/\s+/g, " ") ?? "")},
          includesText: text.includes(${json(want.textIncludes ?? "")}),
          attr: el !== null && attr !== "" ? el.getAttribute(attr) : null,
        })
      `),
    ),
  )

  const probed = decodeProbe(String(raw))

  if ("invalid" in probed) {
    throw new Problem(
      `${selector} isn't a selector Chrome takes (${probed.invalid}); a selector is CSS, or text=Label`,
    )
  }

  return probed
}

const matches = (found: Found) =>
  found.count === 0
    ? "nothing matches"
    : `${found.count} match${found.count === 1 ? "" : "es"}, ${found.shown === 0 ? "none" : found.shown} shown`

const HOVER_MARK = "data-openbelt-hover"

/**
 * Moves the mouse over what a hover-only control shows on (li:hover .del: its row), as a person would before clicking it.
 * Whether a style rule said what that is.
 */
const hoverHost = async (page: Page, selector: string) => {
  const marked = await within(3000, "finding what shows it", () =>
    page.evaluate(inPage(markHoverHost(chainOf(selector), HOVER_MARK))),
  ).catch(() => false)

  if (marked !== true) return false

  await page.hover(`[${HOVER_MARK}]`, { timeout: 2000 }).catch(() => undefined)
  await page
    .evaluate(`document.querySelector("[${HOVER_MARK}]")?.removeAttribute("${HOVER_MARK}")`)
    .catch(() => undefined)

  return true
}

/**
 * The first visible element selector matches, waiting up to ms for one. A match that only shows on hover is hovered into view
 * first (unless hover is false: a drag's mouse must stay where it is); one still hidden fails with why, when the page says.
 */
export const visibleOne = async (
  page: Page,
  selector: string,
  ms: number,
  stop: AbortSignal,
  hover = true,
) => {
  let hovered = !hover
  let matched = false

  await poll(ms, stop, async () => {
    let found = await probe(page, selector)

    matched = found.count > 0

    if (found.shown === 0 && found.count > 0 && !hovered) {
      hovered = true

      if (await hoverHost(page, selector)) found = await probe(page, selector)
    }

    if (found.shown > 0) return DONE

    return {
      not:
        found.count === 0
          ? `nothing matches ${selector}`
          : `nothing visible matches ${selector}: ${matches(found)}`,
    }
  }).catch(async (cause: unknown) => {
    if (!(cause instanceof Problem) || !matched) throw cause

    const why = String(
      await within(3000, "looking at why it's hidden", () =>
        page.evaluate(inPage(hiddenWhy(chainOf(selector)))),
      ).catch(() => ""),
    )

    throw new Problem(why === "" ? cause.message : `${cause.message}; ${why}`)
  })

  const handle = await within(5000, "finding the element", () =>
    page.evaluateHandle(inPage(`return find(${chainOf(selector)}).find(shown) || null`)),
  )

  const element = handle.asElement()

  if (element === null) throw new Problem(`${selector} disappeared before the step could use it`)

  return element
}

const unmet = (step: CheckStep, found: Found) => {
  const misses: Array<string> = []
  const element = found.element

  if (step.count !== undefined && found.count !== step.count) {
    misses.push(`count ${step.count}, found ${found.count}`)
  }

  if (step.visible === false && (element === null || !element.visible)) {
  } else if (step.visible !== undefined && element?.visible !== step.visible) {
    misses.push(
      element === null
        ? "visible, found nothing matching"
        : step.visible
          ? "visible, found it hidden"
          : "hidden, found it visible",
    )
  }

  const about = (want: string, got: (seen: Seen) => string | undefined) => {
    if (element === null) {
      misses.push(`${want}, found nothing matching`)

      return
    }

    const miss = got(element)

    if (miss !== undefined) misses.push(`${want}, found ${miss}`)
  }

  const { text, textIncludes, value, checked, attr } = step

  if (text !== undefined) {
    const want = text.trim().replace(/\s+/g, " ")

    about(`text ${quote(want)}`, (seen) => (found.matchesText ? undefined : quote(seen.text)))
  }

  if (textIncludes !== undefined) {
    about(`text including ${quote(textIncludes)}`, (seen) =>
      found.includesText ? undefined : quote(seen.text),
    )
  }

  if (value !== undefined && step.action === "expect") {
    about(`value ${quote(value)}`, (seen) =>
      seen.value === value
        ? undefined
        : seen.value === null
          ? `a <${seen.tag}>, which has no value`
          : quote(seen.value),
    )
  }

  if (checked !== undefined) {
    about(checked ? "checked" : "unchecked", (seen) =>
      seen.checked === checked
        ? undefined
        : seen.checked === null
          ? `a <${seen.tag}>, not a checkbox or radio`
          : seen.checked
            ? "it checked"
            : "it unchecked",
    )
  }

  if (attr !== undefined) {
    about(`${attr.name}=${quote(attr.value)}`, () =>
      found.attr === attr.value
        ? undefined
        : found.attr === null
          ? `no ${attr.name} attribute`
          : `${attr.name}=${quote(found.attr)}`,
    )
  }

  return misses
}

export const expect = (
  page: Page,
  step: CheckStep,
  selector: string,
  ms: number,
  stop: AbortSignal,
) =>
  poll(ms, stop, async () => {
    const misses = unmet(step, await probe(page, selector, step.attr?.name, step))

    return misses.length === 0 ? DONE : { not: `expected ${misses.join("; ")} for ${selector}` }
  })

export const waitFor = (
  page: Page,
  selector: string,
  state: NonNullable<CheckStep["state"]>,
  ms: number,
  stop: AbortSignal,
) =>
  poll(ms, stop, async () => {
    const found = await probe(page, selector)

    const reached = {
      visible: found.shown > 0,
      hidden: found.shown === 0,
      attached: found.count > 0,
      detached: found.count === 0,
    }[state]

    return reached ? DONE : { not: `${selector} isn't ${state}: ${matches(found)}` }
  })

const RESULT = "__openbeltCheckResult"

const evalSource = (script: string) => `(async () => {
  const shown = (result) => {
    if (result === undefined) return "undefined"
    if (result instanceof Element) return "<" + result.tagName.toLowerCase() + "> " + JSON.stringify(String(result.innerText || result.textContent || "").trim().slice(0, 200))
    try { return JSON.stringify(result) ?? String(result) } catch { return String(result) }
  }
  let result
  try {
    result = await (async () => {\n${script}\n})()
  } catch (e) {
    const error = { message: String(e && e.message !== undefined ? e.message : e).split("\\n")[0] }
    if (e && typeof e.status === "number") error.status = e.status
    if (e && typeof e.rule === "string") error.rule = e.rule
    if (e && typeof e.code === "string") error.code = e.code
    window.${RESULT} = error
    return JSON.stringify({ threw: error })
  }
  window.${RESULT} = result
  return JSON.stringify({ returned: shown(result) })
})()`

const Evaluation = Schema.Union([
  Schema.Struct({ returned: Schema.String }),
  Schema.Struct({
    threw: Schema.Struct({
      message: Schema.String,
      status: Schema.optionalKey(Schema.Number),
      rule: Schema.optionalKey(Schema.String),
      code: Schema.optionalKey(Schema.String),
    }),
  }),
])

const Evaluated = pageAnswer(Evaluation)

type Thrown = {
  readonly message: string
  readonly status?: number
  readonly rule?: string
  readonly code?: string
}

const thrownLine = (thrown: Thrown) => {
  const said = [
    thrown.status === undefined ? undefined : `status ${thrown.status}`,
    thrown.rule === undefined ? undefined : `rule ${thrown.rule}`,
    thrown.code === undefined ? undefined : `code ${thrown.code}`,
  ].filter((part) => part !== undefined)

  return `${short(thrown.message, 300)}${said.length === 0 ? "" : ` (${said.join(", ")})`}`
}

const assertSource = (expression: string, afterEval: boolean) =>
  `(async () => {${afterEval ? ` const result = window.${RESULT};` : ""} return !!(await (\n${expression}\n)) })()`

export const assertAfter = async (
  page: Page,
  expression: string,
  ms: number,
  afterEval: boolean,
  stop: AbortSignal,
) => {
  const limit = Math.max(ms, 1000) + 1000

  try {
    const syntax = await within(limit, "checking the assert", () =>
      page.evaluate((source) => {
        try {
          // oxlint-disable-next-line no-new, no-implied-eval -- compile in the browser without executing the assertion
          new Function(source)

          return ""
        } catch (error) {
          return error instanceof Error ? error.message : String(error)
        }
      }, `return async () => (\n${expression}\n)`),
    )

    if (syntax !== "") throw new Problem(`isn't a JS expression: SyntaxError: ${syntax}`)

    await poll(ms, stop, async () => {
      try {
        const value = await within(limit, "the assert", () =>
          page.evaluate(assertSource(expression, afterEval)),
        )

        return value === true ? DONE : { not: "was still false" }
      } catch (cause) {
        return { not: `threw: ${reason(cause)}` }
      }
    })
  } catch (cause) {
    throw new Problem(`assert ${json(short(expression.trim(), 120))} ${reason(cause)}`)
  }
}

const decodeJsonString = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.String))

const savedOf = (result: string) => Option.getOrElse(decodeJsonString(result), () => result)

export type Ran = {
  readonly line: string
  readonly saved: string | undefined
  readonly threw: Thrown | undefined
}

export const BLOCKED_STATUS = 423

export type DataRequest = {
  readonly method: string
  readonly path: string
  readonly names: ReadonlyArray<string>
  status: number | null
  rule: string | undefined
  expected: boolean
}

const WRITES = new Set(["POST", "PUT", "PATCH", "DELETE"])

const reaches = (request: DataRequest, path: string) => {
  const wanted = (path.split("?")[0] ?? "").replace(/\/+$/, "")

  return request.names.some((name) => name === wanted || name.startsWith(`${wanted}/`))
}

const lastRequest = (
  requests: () => ReadonlyArray<DataRequest>,
  step: CheckStep,
): Outcome<DataRequest> => {
  const path = step.path
  const matching = requests().filter((r) => path === undefined || reaches(r, path))
  const last = matching.findLast((r) => WRITES.has(r.method)) ?? matching.at(-1)
  const to = path === undefined ? "" : ` to ${path}`

  if (last === undefined) {
    return { not: `the page sent no data request${to} since this person's previous step` }
  }

  if (last.status === null) return { not: `${last.method} ${last.path} wasn't answered` }

  return { done: last }
}

export const expectStatus = async (
  requests: () => ReadonlyArray<DataRequest>,
  step: CheckStep,
  wanted: number,
  stop: AbortSignal,
) => {
  const request = await poll(step.ms ?? RETRY_MS, stop, () => lastRequest(requests, step)).catch(
    (cause: Error) => {
      throw new Problem(`expected ${wanted}, but ${reason(cause)}`)
    },
  )

  const by = request.rule === undefined ? "" : ` (${request.rule})`

  const got =
    request.status === 0
      ? "no answer (the request failed)"
      : request.status === BLOCKED_STATUS
        ? `${BLOCKED_STATUS}: readonly: true blocked it before it reached OpenBelt, so no rule judged it (test rules in a preview, without readonly)`
        : `${request.status}${by}`

  if (request.status !== wanted) {
    throw new Problem(`expected ${wanted} from ${request.method} ${request.path}, got ${got}`)
  }

  request.expected = true

  return ` (${request.method} ${request.path} answered ${got})`
}

export const evalStep = async (page: Page, step: CheckStep): Promise<Ran> => {
  const name = step.save

  const raw = await within((step.ms ?? EVAL_MS) + 1000, "the script", () =>
    page.evaluate(evalSource(autoReturn(step.script ?? ""))),
  ).catch((cause: Error) => {
    throw new Problem(`the script threw: ${reason(cause)}`)
  })

  const evaluated = Evaluated(String(raw))

  if ("threw" in evaluated) {
    const thrown = evaluated.threw

    if (name === undefined && step.assert !== undefined) {
      return { line: ` → threw: ${thrownLine(thrown)}`, saved: undefined, threw: thrown }
    }

    throw new Problem(
      `the script threw: ${thrownLine(thrown)}${
        thrown.status === undefined
          ? ""
          : `; to expect it, add assert: "result.status == ${thrown.status}" to this step, or catch it and follow with { action: "expect", status: ${thrown.status} }`
      }`,
    )
  }

  const result = evaluated.returned

  if (name === undefined)
    return {
      line: ` → ${short(result, MAX_RESULT)}${
        result === "undefined" && !/\breturn\b/.test(step.script ?? "")
          ? " (the script returns nothing: add return to see a value)"
          : ""
      }`,
      saved: undefined,
      threw: undefined,
    }

  if (result === "undefined") {
    throw new Problem(`the script returned nothing to save as ${name}: return the value`)
  }

  return {
    line: ` → ${short(result, MAX_RESULT)} (saved as ${name})`,
    saved: savedOf(result),
    threw: undefined,
  }
}
