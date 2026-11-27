// Collapses an oxfmt-formatted browser JS source (semi: false) onto a single line with zero
// newlines so withReporter can inject inline <script> tags without shifting line numbers in user HTML.

type TokenKind = "word" | "number" | "string" | "template" | "regex" | "punct"

type Token = {
  readonly kind: TokenKind
  readonly value: string
  readonly newlineBefore: boolean
}

const REGEX_PREV_WORDS = new Set([
  "return",
  "throw",
  "case",
  "in",
  "of",
  "instanceof",
  "typeof",
  "void",
  "delete",
  "new",
  "else",
  "do",
  "yield",
  "await",
])

const REGEX_PREV_PUNCT = new Set([
  "(",
  "[",
  "{",
  ",",
  ";",
  ":",
  "?",
  "=",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "**=",
  "&&=",
  "||=",
  "??=",
  "==",
  "!=",
  "===",
  "!==",
  "<",
  ">",
  "<=",
  ">=",
  "+",
  "-",
  "*",
  "/",
  "%",
  "**",
  "&",
  "|",
  "^",
  "&&",
  "||",
  "??",
  "!",
  "~",
  "=>",
])

const CONTROL_WORDS = new Set(["if", "for", "while", "with", "catch"])

const RESTRICTED_WORDS = new Set(["return", "throw", "break", "continue", "yield"])

const NO_SEMI_AFTER_WORDS = new Set([
  "if",
  "else",
  "for",
  "while",
  "do",
  "try",
  "finally",
  "const",
  "let",
  "var",
  "new",
  "typeof",
  "void",
  "delete",
  "await",
  "in",
  "of",
  "instanceof",
  "case",
  "default",
  "function",
  "class",
  "async",
])

const NO_SEMI_AFTER_PUNCT = new Set([
  ";",
  "{",
  "(",
  "[",
  ",",
  ".",
  "?.",
  ":",
  "?",
  "=>",
  "=",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "**=",
  "&&=",
  "||=",
  "??=",
  "==",
  "!=",
  "===",
  "!==",
  "<",
  ">",
  "<=",
  ">=",
  "+",
  "-",
  "*",
  "/",
  "%",
  "**",
  "&",
  "|",
  "^",
  "&&",
  "||",
  "??",
  "!",
  "~",
  "...",
])

const NO_SEMI_BEFORE_WORDS = new Set(["catch", "finally", "in", "of", "instanceof"])

const NO_SEMI_BEFORE_PUNCT = new Set([
  "}",
  ")",
  "]",
  ",",
  ";",
  ".",
  "?.",
  "?",
  ":",
  "=>",
  "(",
  "[",
  "=",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "**=",
  "&&=",
  "||=",
  "??=",
  "==",
  "!=",
  "===",
  "!==",
  "<",
  ">",
  "<=",
  ">=",
  "+",
  "-",
  "*",
  "/",
  "%",
  "**",
  "&",
  "|",
  "^",
  "&&",
  "||",
  "??",
])

const MULTI_PUNCT = [
  "===",
  "!==",
  ">>>",
  "...",
  "**=",
  "&&=",
  "||=",
  "??=",
  "==",
  "!=",
  "<=",
  ">=",
  "=>",
  "&&",
  "||",
  "??",
  "?.",
  "++",
  "--",
  "**",
  "<<",
  ">>",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
]

const isWordStart = (c: string) =>
  (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c === "_" || c === "$"

const isWordPart = (c: string) => isWordStart(c) || (c >= "0" && c <= "9")

const isDigit = (c: string) => c >= "0" && c <= "9"

const expectsRegex = (prev: Token | undefined) => {
  if (prev === undefined) return true

  if (prev.kind === "word") return REGEX_PREV_WORDS.has(prev.value)

  if (prev.kind === "punct") return REGEX_PREV_PUNCT.has(prev.value)

  return false
}

const tokenize = (source: string): ReadonlyArray<Token> => {
  const tokens: Array<Token> = []
  let i = 0
  let newlineBefore = false

  while (i < source.length) {
    const c = source[i] ?? ""

    if (c === " " || c === "\t" || c === "\r") {
      i += 1
      continue
    }

    if (c === "\n") {
      newlineBefore = true
      i += 1
      continue
    }

    if (c === "/" && source[i + 1] === "/") {
      const end = source.indexOf("\n", i + 2)

      i = end === -1 ? source.length : end + 1
      newlineBefore = true
      continue
    }

    if (c === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2)
      const chunk = end === -1 ? source.slice(i) : source.slice(i, end + 2)

      if (chunk.includes("\n")) newlineBefore = true

      i = end === -1 ? source.length : end + 2
      continue
    }

    if (c === '"' || c === "'") {
      const start = i

      for (i += 1; i < source.length && source[i] !== c; i += 1) {
        if (source[i] === "\\") i += 1
      }

      i = Math.min(i + 1, source.length)
      tokens.push({ kind: "string", value: source.slice(start, i), newlineBefore })
      newlineBefore = false
      continue
    }

    if (c === "`") {
      const start = i

      for (i += 1; i < source.length && source[i] !== "`"; i += 1) {
        if (source[i] === "\\") i += 1
      }

      i = Math.min(i + 1, source.length)
      tokens.push({
        kind: "template",
        value: source.slice(start, i).replaceAll("\n", "\\n"),
        newlineBefore,
      })
      newlineBefore = false
      continue
    }

    if (c === "/" && expectsRegex(tokens.at(-1))) {
      const start = i
      let inClass = false

      for (i += 1; i < source.length; i += 1) {
        const ch = source[i]

        if (ch === "\\") {
          i += 1
        } else if (ch === "[") {
          inClass = true
        } else if (ch === "]") {
          inClass = false
        } else if (ch === "/" && !inClass) {
          i += 1
          break
        }
      }

      while (i < source.length && isWordStart(source[i] ?? "")) i += 1

      tokens.push({ kind: "regex", value: source.slice(start, i), newlineBefore })
      newlineBefore = false
      continue
    }

    if (isDigit(c)) {
      const start = i

      while (i < source.length && (isWordPart(source[i] ?? "") || source[i] === ".")) i += 1

      tokens.push({ kind: "number", value: source.slice(start, i), newlineBefore })
      newlineBefore = false
      continue
    }

    if (isWordStart(c)) {
      const start = i

      while (i < source.length && isWordPart(source[i] ?? "")) i += 1

      tokens.push({ kind: "word", value: source.slice(start, i), newlineBefore })
      newlineBefore = false
      continue
    }

    const multi = MULTI_PUNCT.find((op) => source.startsWith(op, i))
    const value = multi ?? c

    i += value.length
    tokens.push({ kind: "punct", value, newlineBefore })
    newlineBefore = false
  }

  return tokens
}

const needsSpace = (prev: Token, next: Token) => {
  const prevWordy = prev.kind === "word" || prev.kind === "number"
  const nextWordy = next.kind === "word" || next.kind === "number"

  if (prevWordy && nextWordy) return true

  if (prev.kind === "punct" && next.kind === "punct") {
    const a = prev.value.at(-1) ?? ""
    const b = next.value[0] ?? ""

    if ((a === "+" && b === "+") || (a === "-" && b === "-") || (a === "/" && b === "/"))
      return true
  }

  // Keep `openbelt: "palette"` readable and matching verify assertions (palette.ts check).
  if (prev.value === ":" && next.kind === "string") return true

  return false
}

export const inlineJs = (source: string): string => {
  const tokens = tokenize(source)
  const out: Array<string> = []
  const stack: Array<"{" | "(" | "[" | "control("> = []
  let prevControlClose = false

  for (let idx = 0; idx < tokens.length; idx += 1) {
    const token = tokens[idx]

    if (token === undefined) continue

    const prev = idx > 0 ? tokens[idx - 1] : undefined
    const enclosing = stack.at(-1)
    const inBlock = enclosing === undefined || enclosing === "{"

    if (prev !== undefined) {
      let insertSemi = false

      if (token.newlineBefore && inBlock) {
        if (
          prev.kind === "word" &&
          RESTRICTED_WORDS.has(prev.value) &&
          token.value !== "}" &&
          token.value !== ";"
        ) {
          insertSemi = true
        } else if (
          token.kind === "word" &&
          token.value === "else" &&
          prev.value !== "}" &&
          prev.value !== ";"
        ) {
          insertSemi = true
        } else if (
          !prevControlClose &&
          !(token.kind === "word" && token.value === "else") &&
          !(prev.kind === "word" && NO_SEMI_AFTER_WORDS.has(prev.value)) &&
          !(prev.kind === "punct" && NO_SEMI_AFTER_PUNCT.has(prev.value)) &&
          !(token.kind === "word" && NO_SEMI_BEFORE_WORDS.has(token.value)) &&
          !(token.kind === "punct" && NO_SEMI_BEFORE_PUNCT.has(token.value))
        ) {
          insertSemi = true
        }
      }

      if (insertSemi) out.push(";")
      else if (needsSpace(prev, token)) out.push(" ")
    }

    out.push(token.value)

    if (token.kind === "punct" && token.value === "{") {
      stack.push("{")
      prevControlClose = false
    } else if (token.kind === "punct" && token.value === "}") {
      if (stack.at(-1) === "{") stack.pop()

      prevControlClose = false
    } else if (token.kind === "punct" && token.value === "(") {
      stack.push(
        prev !== undefined && prev.kind === "word" && CONTROL_WORDS.has(prev.value)
          ? "control("
          : "(",
      )
      prevControlClose = false
    } else if (token.kind === "punct" && token.value === ")") {
      const popped = stack.pop()

      prevControlClose = popped === "control("
    } else if (token.kind === "punct" && token.value === "[") {
      stack.push("[")
      prevControlClose = false
    } else if (token.kind === "punct" && token.value === "]") {
      if (stack.at(-1) === "[") stack.pop()

      prevControlClose = false
    } else {
      prevControlClose = false
    }
  }

  return out.join("")
}

/** Replaces each placeholder token in `source` using a function replacer so `$` in values is literal. */
export const renderClient = (
  source: string,
  replacements: Readonly<Record<string, string>>,
): string => {
  let out = source

  for (const [token, value] of Object.entries(replacements)) {
    out = out.replaceAll(token, () => value)
  }

  return out
}
