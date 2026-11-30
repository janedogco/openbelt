const PLAIN = new Set([
  "active",
  "active-view-transition",
  "any-link",
  "autofill",
  "checked",
  "default",
  "defined",
  "disabled",
  "empty",
  "enabled",
  "first-child",
  "first-of-type",
  "focus",
  "focus-visible",
  "focus-within",
  "fullscreen",
  "future",
  "host",
  "hover",
  "in-range",
  "indeterminate",
  "invalid",
  "last-child",
  "last-of-type",
  "link",
  "modal",
  "only-child",
  "only-of-type",
  "optional",
  "out-of-range",
  "past",
  "picture-in-picture",
  "placeholder-shown",
  "popover-open",
  "read-only",
  "read-write",
  "required",
  "root",
  "scope",
  "target",
  "user-invalid",
  "user-valid",
  "valid",
  "visited",
  "xr-overlay",
  // CSS2's pseudo-elements, which still take one colon.
  "before",
  "after",
  "first-line",
  "first-letter",
])

const OF_SELECTORS = new Set(["not", "is", "where", "-webkit-any", "host", "host-context"])

const NTH = new Set(["nth-child", "nth-last-child", "nth-of-type", "nth-last-of-type"])

const OF_WORDS = new Set(["lang", "dir", "state"])

const FOREIGN: ReadonlyArray<readonly [ReadonlyArray<string>, string]> = [
  [
    ["text-matches"],
    'use :has-text("Label") or text=Label for the element showing Label, or an expect step with textIncludes',
  ],
  [
    ["hidden"],
    "actions and expect already use the first visible match; to assert it, expect with visible: false",
  ],
  [
    ["nth-match", "eq", "first", "last", "gt", "lt", "even", "odd"],
    "use :nth-child(2), :first-child or :last-child, or a more specific selector",
  ],
  [
    ["near", "left-of", "right-of", "above", "below", "parent", "header", "input", "button"],
    "name the element with an id, a class or an attribute instead",
  ],
  [["selected", "checkbox", "radio"], "use :checked, or [type=checkbox]"],
]

const FOREIGN_HINT = new Map(FOREIGN.flatMap(([names, hint]) => names.map((n) => [n, hint])))

const ESCAPE = String.raw`\\(?:[0-9a-fA-F]{1,6}\s?|[^\n0-9a-fA-F])`

const IDENT = new RegExp(
  String.raw`^(?:--|-?(?:[_a-zA-Z]|[^\0-\x7f]|${ESCAPE}))(?:[\w-]|[^\0-\x7f]|${ESCAPE})*`,
)

const STRING = /^(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')/

const AN_PLUS_B = /^(?:odd|even|[+-]?\d*n(?:\s*[+-]\s*\d+)?|[+-]?\d+)/i

const ATTR_OPERATOR = /^[~|^$*]?=/

class Unreadable {
  constructor(readonly why: string) {}
}

const fail = (why: string): never => {
  throw new Unreadable(why)
}

const read = (source: string) => {
  let at = 0
  let hasDepth = 0

  const rest = () => source.slice(at)

  const near = () => {
    const shown = rest().slice(0, 20)

    return shown === "" ? "at the end" : `at ${JSON.stringify(shown)}`
  }

  const space = () => {
    const skipped = /^\s*/.exec(rest())?.[0].length ?? 0

    at += skipped

    return skipped > 0
  }

  const take = (pattern: RegExp) => {
    const match = pattern.exec(rest())?.[0]

    if (match !== undefined) at += match.length

    return match
  }

  const ident = (what: string) => take(IDENT) ?? fail(`expected ${what} ${near()}`)

  const balanced = () => {
    let depth = 0

    while (at < source.length) {
      const char = source[at]

      if (char === "(") depth++

      if (char === ")") {
        if (depth === 0) return

        depth--
      }

      at++
    }

    fail("a ( is never closed")
  }

  const close = (name: string) => {
    space()

    if (take(/^\)/) === undefined) fail(`:${name}( isn't closed with ) ${near()}`)
  }

  const attribute = () => {
    space()
    ident("an attribute name after [")
    space()

    if (take(ATTR_OPERATOR) !== undefined) {
      space()

      if (take(STRING) === undefined && take(IDENT) === undefined) {
        fail(`an attribute value is a word or a quoted string, ${near()}`)
      }

      space()
      take(/^[iI](?![\w-])/)
      space()
    }

    if (take(/^\]/) === undefined) fail(`expected ] ${near()}`)
  }

  const pseudoElement = () => {
    ident("a pseudo-element name after ::")

    if (take(/^\(/) !== undefined) {
      balanced()
      take(/^\)/)
    }
  }

  const pseudoClass = () => {
    const name = ident("a pseudo-class name after :").toLowerCase()
    const hint = FOREIGN_HINT.get(name)

    if (hint !== undefined) {
      fail(`:${name}${rest().startsWith("(") ? "()" : ""} is from Playwright or jQuery; ${hint}`)
    }

    const call = take(/^\(/) !== undefined

    if (!call) {
      if (!PLAIN.has(name) && !name.startsWith("-webkit-")) {
        fail(
          OF_SELECTORS.has(name) || NTH.has(name) || OF_WORDS.has(name) || name === "has"
            ? `:${name} needs ( ) with its argument`
            : `:${name} isn't a CSS pseudo-class`,
        )
      }

      return
    }

    space()

    if (name === "has" && hasDepth > 0) fail(":has() can't be inside another :has()")

    if ((name === "is" || name === "where") && rest().startsWith(")")) {
      // Forgiving: :is() with nothing in it matches nothing, and is allowed.
    } else if (OF_SELECTORS.has(name) || name === "has") {
      if (name === "has") hasDepth++

      list(name === "has", true)

      if (name === "has") hasDepth--
    } else if (NTH.has(name)) {
      if (take(AN_PLUS_B) === undefined) {
        fail(`:${name}() takes a number, odd, even or an+b like 2n+1, ${near()}`)
      }

      space()

      if (name.endsWith("child") && take(/^of\s/i) !== undefined) list(false, true)
    } else if (OF_WORDS.has(name) || name.startsWith("-webkit-")) {
      const start = at

      balanced()

      if (source.slice(start, at).trim() === "")
        fail(`:${name}() needs its argument, e.g. :lang(en)`)
    } else {
      fail(`:${name}() isn't a CSS pseudo-class`)
    }

    close(name)
  }

  const compound = () => {
    const start = at

    // A namespace prefix: any (*|) or none (|); a named one needs an @namespace a page can't have.
    take(/^\*?\|(?!=)/)

    if (take(/^\*/) === undefined) take(IDENT)

    for (;;) {
      if (take(/^#/) !== undefined)
        ident('an id after # (an id can\'t start with a digit in CSS: use [id="…"])')
      else if (take(/^\./) !== undefined) ident("a class name after .")
      else if (take(/^\[/) !== undefined) attribute()
      else if (take(/^::/) !== undefined) {
        // Chrome takes nothing after a pseudo-element in the same compound.
        pseudoElement()
        break
      } else if (take(/^:/) !== undefined) pseudoClass()
      else break
    }

    if (at === start) fail(`expected a selector ${near()}`)
  }

  const complex = (relative: boolean) => {
    space()

    if (relative && take(/^[>+~]/) !== undefined) space()

    compound()

    for (;;) {
      const spaced = space()

      if (take(/^[>+~]/) !== undefined) {
        space()
        compound()
      } else if (spaced && at < source.length && !/^[,)]/.test(rest())) {
        compound()
      } else {
        return
      }
    }
  }

  const list = (relative: boolean, nested: boolean) => {
    complex(relative)

    while (take(/^,/) !== undefined) complex(relative)

    if (!nested && at < source.length) fail(`unexpected ${near()}`)
  }

  list(false, false)
}

/**
 * One step of a selector chain, run in the page against the elements the step before it found (the page at first): CSS, with
 * text filters on what it matches; the innermost element showing a text; a role, label or placeholder; or the nth of what came
 * before. Playwright's forms (>>, :has-text(), :text(), :text-is(), :visible, role=, label=, placeholder=, nth=) become these.
 */
export type Segment =
  | {
      readonly css: string
      readonly has: ReadonlyArray<{ readonly text: string; readonly exact: boolean }>
      readonly innermost: boolean
    }
  | { readonly text: string; readonly exact: boolean }
  | { readonly role: string; readonly name: string | null }
  | { readonly label: string }
  | { readonly placeholder: string }
  | { readonly nth: number }

/** The roles role= knows, as the elements that have them. */
export const ROLES = {
  button: "button,[role=button],input[type=button],input[type=submit],input[type=reset]",
  link: "a[href],[role=link]",
  textbox:
    "input:not([type]),input[type=text],input[type=email],input[type=search],input[type=password],input[type=tel],input[type=url],input[type=number],textarea,[role=textbox],[contenteditable=true],[contenteditable='']",
  checkbox: "input[type=checkbox],[role=checkbox]",
  radio: "input[type=radio],[role=radio]",
  heading: "h1,h2,h3,h4,h5,h6,[role=heading]",
  listitem: "li,[role=listitem]",
  list: "ul,ol,[role=list]",
  combobox: "select,[role=combobox]",
  option: "option,[role=option]",
  dialog: "dialog,[role=dialog]",
  menu: "[role=menu]",
  menuitem: "[role=menuitem]",
  tab: "[role=tab]",
  tabpanel: "[role=tabpanel]",
  img: "img,[role=img]",
  row: "tr,[role=row]",
  cell: "td,[role=cell]",
  spinbutton: "input[type=number],[role=spinbutton]",
  slider: "input[type=range],[role=slider]",
  switch: "[role=switch]",
} as const satisfies Readonly<Record<string, string>>

const ROLE_NAMES = new Map<string, string>(Object.entries(ROLES))

class Refused {
  constructor(readonly why: string) {}
}

const refuse = (why: string): never => {
  throw new Refused(why)
}

/** source split at each top-level occurrence of a separator: outside quotes, brackets and parentheses. */
const splitTop = (source: string, separator: RegExp) => {
  const parts: Array<string> = []
  let depth = 0
  let quote = ""
  let from = 0

  for (let at = 0; at < source.length; at++) {
    const char = source[at] ?? ""

    if (quote !== "") {
      if (char === "\\") at++
      else if (char === quote) quote = ""

      continue
    }

    if (char === '"' || char === "'") quote = char
    else if (char === "(" || char === "[") depth++
    else if (char === ")" || char === "]") depth--
    else if (depth === 0) {
      const match = separator.exec(source.slice(at))

      if (match?.index === 0) {
        parts.push(source.slice(from, at))
        at += match[0].length - 1
        from = at + 1
      }
    }
  }

  parts.push(source.slice(from))

  return parts
}

/** source up to the ) that closes a ( just before it, skipping quoted text and nested parentheses. */
const untilClose = (source: string) => {
  let depth = 0
  let quote = ""

  for (let at = 0; at < source.length; at++) {
    const char = source[at] ?? ""

    if (quote !== "") {
      if (char === "\\") at++
      else if (char === quote) quote = ""
    } else if (char === '"' || char === "'") quote = char
    else if (char === "(") depth++
    else if (char === ")") {
      if (depth === 0) return source.slice(0, at)

      depth--
    }
  }

  return refuse("a ( is never closed")
}

/** A value as written: quoted ("Add" or 'Add', exact) or bare (Add). */
const unquote = (raw: string) => {
  const text = raw.trim()
  const quoted = /^(["'])([\s\S]*)\1$/.exec(text)

  return quoted === null ? { text, exact: false } : { text: quoted[2] ?? "", exact: true }
}

const CLOSERS = new Map([
  ["[", "]"],
  ["(", ")"],
])

const EXTENSION = /^:(has-text|text-is|text|contains|visible)(?![\w-])/

/** A compound's :has-text() and friends taken out of it, as text filters; the CSS left over. */
const extensions = (compound: string) => {
  const has: Array<{ text: string; exact: boolean }> = []
  let css = ""
  let innermost = false

  for (let at = 0; at < compound.length; at++) {
    const char = compound[at] ?? ""
    const match = char === ":" ? EXTENSION.exec(compound.slice(at)) : null

    if (match === null) {
      if (char === '"' || char === "'" || char === "[" || char === "(") {
        const close = CLOSERS.get(char) ?? char
        const end = compound.indexOf(close, at + 1)
        const to = end === -1 ? compound.length : end

        css += compound.slice(at, to + 1)
        at = to
      } else css += char

      continue
    }

    const name = match[1] ?? ""

    at += match[0].length

    if (name === "visible") {
      at--
      continue
    }

    if (compound[at] !== "(") refuse(`:${name} needs ("text") after it`)

    const end = untilClose(compound.slice(at + 1))
    const { text, exact } = unquote(end)

    if (text === "") refuse(`:${name}() needs the text to look for, e.g. :${name}("Save")`)

    has.push({ text, exact: name === "text-is" || (name === "text" && exact) })
    innermost ||= name === "text"
    at += end.length + 1
  }

  return { css, has, innermost }
}

/** A CSS part with Playwright's text pseudo-classes: a segment per compound that has one, each looking inside the one before. */
const cssSegments = (part: string): Array<Segment> => {
  if (splitTop(part, /^,/).length > 1 && /:(has-text|text-is|text|contains)\(/.test(part)) {
    refuse("a list (a, b) can't hold :has-text(): use one selector per step")
  }

  // "#list text=Tacos": the innermost element showing Tacos inside #list.
  const text = splitTop(part, /^\s+(?=text=)/)

  if (text.length > 1) {
    return [...cssSegments(text.slice(0, -1).join(" ")), ...chainPart(text.at(-1) ?? "")]
  }

  const tokens = splitTop(part.trim(), /^\s*[>+~]\s*|^\s+/)
  const combinators: Array<string> = []
  let rest = part.trim()

  for (const token of tokens.slice(0, -1)) {
    rest = rest.slice(token.length)
    const combinator = /^\s*[>+~]\s*|^\s+/.exec(rest)?.[0] ?? " "

    combinators.push(combinator.trim() === "" ? " " : ` ${combinator.trim()} `)
    rest = rest.slice(combinator.length)
  }

  const segments: Array<Segment> = []
  let css = ""

  for (const [index, token] of tokens.entries()) {
    const { css: plain, has, innermost } = extensions(token)
    const compound = plain === "" ? "*" : plain

    css += compound

    const last = index === tokens.length - 1

    if (has.length > 0 || innermost) {
      segments.push({ css, has, innermost: innermost || plain === "" })
      css = last ? "" : `:scope${combinators[index] ?? " "}`
    } else if (!last) css += combinators[index] ?? " "
  }

  if (css !== "") segments.push({ css, has: [], innermost: false })

  return segments
}

/** One part of a >> chain as segments. */
const chainPart = (raw: string): Array<Segment> => {
  const part = raw.trim()

  if (part === "") refuse("a >> chain has an empty part")

  const nth = /^nth=(-?\d+)$/.exec(part)

  if (nth !== null) return [{ nth: Number(nth[1]) }]

  const prefixed = /^([a-z-]+)=([\s\S]*)$/i.exec(part)
  const prefix = prefixed?.[1]?.toLowerCase()
  const value = prefixed?.[2] ?? ""

  if (prefix === "text") {
    const { text, exact } = unquote(value)

    if (text === "") refuse("text= needs the text to look for, e.g. text=Save")

    return [{ text, exact }]
  }

  if (prefix === "role") {
    const role = /^([a-z]+)\s*(?:\[\s*name\s*=\s*([\s\S]*?)\s*[is]?\s*\])?$/i.exec(value)

    if (role === null)
      refuse(`role= takes a role and an optional name, like role=button[name="Save"]`)

    const name = (role?.[1] ?? "").toLowerCase()

    if (!ROLE_NAMES.has(name)) {
      refuse(
        `role=${name} isn't a role it knows: ${Object.keys(ROLES).join(", ")}; or use CSS like [role=${name}]`,
      )
    }

    return [{ role: name, name: role?.[2] === undefined ? null : unquote(role[2]).text }]
  }

  if (prefix === "label" || prefix === "placeholder") {
    const { text } = unquote(value)

    if (text === "") refuse(`${prefix}= needs the text to look for`)

    return [prefix === "label" ? { label: text } : { placeholder: text }]
  }

  if (prefix === "css") return chainPart(value)

  if (prefix === "id" || prefix === "data-testid" || prefix === "alt" || prefix === "title") {
    return [
      { css: `[${prefix}=${JSON.stringify(unquote(value).text)}]`, has: [], innermost: false },
    ]
  }

  if (prefix === "xpath" || /^\(?\/\//.test(part))
    refuse("XPath isn't supported: use CSS, or text=Label")

  const segments = cssSegments(part)

  for (const segment of segments) {
    if (!("css" in segment)) continue

    try {
      read(segment.css)
    } catch (error) {
      if (error instanceof Unreadable)
        refuse(`${JSON.stringify(part)} isn't valid CSS: ${error.why}`)

      throw error
    }
  }

  return segments
}

/** A selector as the chain the page runs, or why it can't be read. */
export const selectorChain = (
  selector: string,
): { readonly chain: ReadonlyArray<Segment> } | { readonly problem: string } => {
  if (selector.trim() === "") return { problem: "the selector is empty" }

  try {
    return { chain: splitTop(selector, /^>>/).flatMap(chainPart) }
  } catch (error) {
    if (error instanceof Refused) return { problem: error.why }

    throw error
  }
}

export const selectorProblem = (selector: string) => {
  const chain = selectorChain(selector)

  return "problem" in chain ? chain.problem : undefined
}
