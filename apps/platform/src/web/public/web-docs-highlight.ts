// Lightweight server-side syntax highlighting for public /docs code blocks (js, json, sh, html).
import { html, renderHtml } from "../ui/html.ts"

type TokenKind = "comment" | "string" | "keyword" | "key" | "number"

type Token = {
  readonly kind: TokenKind | null
  readonly text: string
}

const unescapeHtml = (value: string) =>
  value
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&#x27;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&")

const JS_KEYWORDS = new Set([
  "as",
  "async",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "default",
  "delete",
  "do",
  "else",
  "export",
  "extends",
  "finally",
  "for",
  "from",
  "function",
  "if",
  "import",
  "in",
  "instanceof",
  "interface",
  "let",
  "new",
  "of",
  "readonly",
  "return",
  "super",
  "switch",
  "this",
  "throw",
  "try",
  "type",
  "typeof",
  "var",
  "void",
  "while",
  "yield",
])

const JS_LITERALS = new Set(["true", "false", "null", "undefined", "NaN", "Infinity"])

const SH_KEYWORDS = new Set([
  "case",
  "do",
  "done",
  "elif",
  "else",
  "esac",
  "export",
  "fi",
  "for",
  "if",
  "in",
  "local",
  "then",
  "until",
  "while",
])

const isIdentStart = (ch: string) => /[A-Za-z_$]/.test(ch)

const isIdentPart = (ch: string) => /[A-Za-z0-9_$]/.test(ch)

const isDigit = (ch: string) => ch >= "0" && ch <= "9"

const isSpace = (ch: string) => ch === " " || ch === "\t" || ch === "\r" || ch === "\n"

const scanQuoted = (src: string, start: number, quote: string): number => {
  let i = start + 1

  while (i < src.length) {
    const ch = src[i] ?? ""

    if (ch === "\\") {
      i += 2
      continue
    }

    if (ch === quote) return i + 1

    if (ch === "\n") return i

    i++
  }

  return i
}

const scanShellSingleQuoted = (src: string, start: number): number => {
  let i = start + 1

  while (i < src.length) {
    if (src[i] === "'") return i + 1

    i++
  }

  return i
}

const scanShellDoubleQuoted = (src: string, start: number): number => {
  let i = start + 1

  while (i < src.length) {
    const ch = src[i] ?? ""

    if (ch === "\\") {
      i += 2
      continue
    }

    if (ch === '"') return i + 1

    i++
  }

  return i
}

const scanJs = (src: string): ReadonlyArray<Token> => {
  const out: Array<Token> = []
  let i = 0

  const push = (kind: TokenKind | null, text: string) => {
    if (text === "") return

    const prev = out.at(-1)

    if (prev !== undefined && prev.kind === kind) {
      out[out.length - 1] = { kind, text: prev.text + text }
    } else {
      out.push({ kind, text })
    }
  }

  while (i < src.length) {
    const ch = src[i] ?? ""
    const next = src[i + 1] ?? ""

    if (ch === "/" && next === "/") {
      const end = src.indexOf("\n", i)
      const stop = end === -1 ? src.length : end

      push("comment", src.slice(i, stop))
      i = stop
      continue
    }

    if (ch === "/" && next === "*") {
      const end = src.indexOf("*/", i + 2)
      const stop = end === -1 ? src.length : end + 2

      push("comment", src.slice(i, stop))
      i = stop
      continue
    }

    if (ch === '"' || ch === "'") {
      const stop = scanQuoted(src, i, ch)

      push("string", src.slice(i, stop))
      i = stop
      continue
    }

    if (ch === "`") {
      let chunkStart = i

      i++

      while (i < src.length) {
        const tc = src[i] ?? ""

        if (tc === "\\") {
          i += 2
          continue
        }

        if (tc === "`") {
          i++
          push("string", src.slice(chunkStart, i))
          chunkStart = i
          break
        }

        if (tc === "$" && src[i + 1] === "{") {
          push("string", src.slice(chunkStart, i))
          push(null, "${")
          i += 2

          let depth = 1
          const exprStart = i

          while (i < src.length && depth > 0) {
            const ec = src[i] ?? ""

            if (ec === '"' || ec === "'") {
              i = scanQuoted(src, i, ec)
              continue
            }

            if (ec === "{") depth++
            else if (ec === "}") depth--

            if (depth > 0) i++
          }

          for (const tok of scanJs(src.slice(exprStart, i))) push(tok.kind, tok.text)

          if (src[i] === "}") {
            push(null, "}")
            i++
          }

          chunkStart = i
          continue
        }

        i++
      }

      if (chunkStart < i) push("string", src.slice(chunkStart, i))

      continue
    }

    if (isDigit(ch) && (i === 0 || !isIdentPart(src[i - 1] ?? ""))) {
      let end = i + 1

      while (end < src.length && /[0-9a-fA-FxXoObB._eE]/.test(src[end] ?? "")) end++

      push("number", src.slice(i, end))
      i = end
      continue
    }

    if (isIdentStart(ch)) {
      let end = i + 1

      while (end < src.length && isIdentPart(src[end] ?? "")) end++

      const word = src.slice(i, end)
      const isProp = src[i - 1] === "."

      if (!isProp && JS_KEYWORDS.has(word)) {
        push("keyword", word)
      } else if (!isProp && JS_LITERALS.has(word)) {
        push("number", word)
      } else if (src[end] === "(") {
        push("key", word)
      } else {
        push(null, word)
      }

      i = end
      continue
    }

    push(null, ch)
    i++
  }

  return out
}

const scanJson = (src: string): ReadonlyArray<Token> => {
  const out: Array<Token> = []
  let i = 0

  const push = (kind: TokenKind | null, text: string) => {
    if (text === "") return

    const prev = out.at(-1)

    if (prev !== undefined && prev.kind === kind) {
      out[out.length - 1] = { kind, text: prev.text + text }
    } else {
      out.push({ kind, text })
    }
  }

  while (i < src.length) {
    const ch = src[i] ?? ""
    const next = src[i + 1] ?? ""

    if (ch === "/" && next === "/") {
      const end = src.indexOf("\n", i)
      const stop = end === -1 ? src.length : end

      push("comment", src.slice(i, stop))
      i = stop
      continue
    }

    if (ch === '"') {
      const stop = scanQuoted(src, i, '"')
      let look = stop

      while (look < src.length && isSpace(src[look] ?? "")) look++

      push(src[look] === ":" ? "key" : "string", src.slice(i, stop))
      i = stop
      continue
    }

    if ((ch === "-" && isDigit(next)) || isDigit(ch)) {
      let end = i + 1

      while (end < src.length && /[0-9.eE+-]/.test(src[end] ?? "")) end++

      push("number", src.slice(i, end))
      i = end
      continue
    }

    if (isIdentStart(ch)) {
      let end = i + 1

      while (end < src.length && isIdentPart(src[end] ?? "")) end++

      const word = src.slice(i, end)

      push(word === "true" || word === "false" || word === "null" ? "number" : null, word)
      i = end
      continue
    }

    push(null, ch)
    i++
  }

  return out
}

const scanShell = (src: string): ReadonlyArray<Token> => {
  const out: Array<Token> = []
  let i = 0
  let expectCommand = true

  const push = (kind: TokenKind | null, text: string) => {
    if (text === "") return

    const prev = out.at(-1)

    if (prev !== undefined && prev.kind === kind) {
      out[out.length - 1] = { kind, text: prev.text + text }
    } else {
      out.push({ kind, text })
    }
  }

  while (i < src.length) {
    const ch = src[i] ?? ""
    const prev = i > 0 ? (src[i - 1] ?? "") : "\n"

    if (ch === "\n") {
      push(null, ch)
      expectCommand = prev !== "\\"
      i++
      continue
    }

    if (ch === " " || ch === "\t" || ch === "\r") {
      push(null, ch)
      i++
      continue
    }

    if (ch === "#" && (i === 0 || isSpace(prev))) {
      const end = src.indexOf("\n", i)
      const stop = end === -1 ? src.length : end

      push("comment", src.slice(i, stop))
      i = stop
      continue
    }

    if (ch === "|" || ch === ";" || (ch === "&" && src[i + 1] === "&")) {
      const width = (ch === "|" && src[i + 1] === "|") || (ch === "&" && src[i + 1] === "&") ? 2 : 1

      push(null, src.slice(i, i + width))
      expectCommand = true
      i += width
      continue
    }

    if (ch === "'") {
      const stop = scanShellSingleQuoted(src, i)

      push("string", src.slice(i, stop))
      expectCommand = false
      i = stop
      continue
    }

    if (ch === '"') {
      const stop = scanShellDoubleQuoted(src, i)

      push("string", src.slice(i, stop))
      expectCommand = false
      i = stop
      continue
    }

    if (ch === "$") {
      let end = i + 1

      if (src[end] === "{") {
        const close = src.indexOf("}", end + 1)

        end = close === -1 ? src.length : close + 1
      } else {
        while (end < src.length && /[A-Za-z0-9_?]/.test(src[end] ?? "")) end++
      }

      push(end > i + 1 ? "key" : null, src.slice(i, end))
      expectCommand = false
      i = end
      continue
    }

    if (ch === "-" && !expectCommand && isSpace(prev) && /[A-Za-z0-9-]/.test(src[i + 1] ?? "")) {
      let end = i + 1

      while (end < src.length && /[A-Za-z0-9_-]/.test(src[end] ?? "")) end++

      push("key", src.slice(i, end))
      i = end
      continue
    }

    let end = i

    while (end < src.length && !/[\s|;&"'$#]/.test(src[end] ?? "")) end++

    const word = src.slice(i, end)
    const eq = word.indexOf("=")

    if (expectCommand && eq > 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(word.slice(0, eq))) {
      push("key", word.slice(0, eq))
      push(null, "=")
      push(null, word.slice(eq + 1))
      i = end
      continue
    }

    if (SH_KEYWORDS.has(word)) {
      push("keyword", word)
      expectCommand = word === "export" || word === "then" || word === "do" || word === "else"
    } else if (expectCommand) {
      push("keyword", word)
      expectCommand = false
    } else {
      push(null, word)
    }

    i = end
  }

  return out
}

const scanHtml = (src: string): ReadonlyArray<Token> => {
  const out: Array<Token> = []
  let i = 0

  const push = (kind: TokenKind | null, text: string) => {
    if (text === "") return

    const prev = out.at(-1)

    if (prev !== undefined && prev.kind === kind) {
      out[out.length - 1] = { kind, text: prev.text + text }
    } else {
      out.push({ kind, text })
    }
  }

  while (i < src.length) {
    const ch = src[i] ?? ""

    if (src.startsWith("<!--", i)) {
      const end = src.indexOf("-->", i + 4)
      const stop = end === -1 ? src.length : end + 3

      push("comment", src.slice(i, stop))
      i = stop
      continue
    }

    if (ch === "<") {
      const close = src.indexOf(">", i + 1)

      if (close === -1) {
        push(null, src.slice(i))
        break
      }

      const tag = src.slice(i, close + 1)
      let j = 1

      push(null, "<")

      if (tag[j] === "/" || tag[j] === "!") {
        push(null, tag[j] ?? "")
        j++
      }

      const nameStart = j

      while (j < tag.length - 1 && /[A-Za-z0-9:-]/.test(tag[j] ?? "")) j++

      const tagName = tag.slice(nameStart, j)

      push("keyword", tagName)

      while (j < tag.length - 1) {
        const tc = tag[j] ?? ""

        if (isSpace(tc) || tc === "=" || tc === "/") {
          push(null, tc)
          j++
          continue
        }

        if (tc === '"' || tc === "'") {
          const stop = scanQuoted(tag, j, tc)

          push("string", tag.slice(j, stop))
          j = stop
          continue
        }

        const attrStart = j

        while (j < tag.length - 1 && !/[\s="'/>]/.test(tag[j] ?? "")) j++

        push("key", tag.slice(attrStart, j))
      }

      push(null, ">")
      i = close + 1

      if (tagName.toLowerCase() === "script" && tag[1] !== "/" && !tag.endsWith("/>")) {
        const scriptEnd = src.toLowerCase().indexOf("</script", i)
        const bodyEnd = scriptEnd === -1 ? src.length : scriptEnd

        for (const tok of scanJs(src.slice(i, bodyEnd))) push(tok.kind, tok.text)

        i = bodyEnd
      }

      continue
    }

    const nextTag = src.indexOf("<", i)
    const stop = nextTag === -1 ? src.length : nextTag

    push(null, src.slice(i, stop))
    i = stop
  }

  return out
}

const renderTokens = (tokens: ReadonlyArray<Token>) =>
  tokens.map((tok) =>
    tok.kind === null ? tok.text : html`<span class="tok-${tok.kind}">${tok.text}</span>`,
  )

const tokenizeFor = (lang: string, raw: string): ReadonlyArray<Token> | null => {
  switch (lang) {
    case "js":
    case "javascript":
    case "ts":
    case "typescript":
      return scanJs(raw)
    case "json":
    case "jsonc":
      return scanJson(raw)
    case "sh":
    case "bash":
    case "shell":
    case "zsh":
      return scanShell(raw)
    case "html":
    case "xml":
      return scanHtml(raw)
    default:
      return null
  }
}

/** Highlight `<pre><code class="language-…">` blocks in pre-rendered docs HTML. */
export const highlightCodeBlocks = (docHtml: string) =>
  docHtml.replace(
    /<pre><code class="language-([a-z0-9-]+)">([\s\S]*?)<\/code><\/pre>/g,
    (full, lang: string, encoded: string) => {
      const tokens = tokenizeFor(lang.toLowerCase(), unescapeHtml(encoded))

      if (tokens === null) return full

      return renderHtml(
        html`<pre><code class="language-${lang}">${renderTokens(tokens)}</code></pre>`,
      )
    },
  )
