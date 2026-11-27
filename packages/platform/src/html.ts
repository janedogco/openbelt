import { Predicate } from "effect"

const SAFE_HTML = Symbol.for("openbelt/SafeHtml")

/**
 * Branded immutable HTML fragment whose contents are already safe to splice into an HTML document.
 * Construct via `html\`...\``, `joinHtml(...)`, or `rawHtml(...)` for trusted static markup.
 */
export class SafeHtml {
  readonly [SAFE_HTML] = true
  readonly value: string

  constructor(value: string) {
    this.value = value
  }

  toString(): string {
    return this.value
  }
}

export type HtmlPart =
  | SafeHtml
  | string
  | number
  | boolean
  | null
  | undefined
  | ReadonlyArray<HtmlPart>

/** Escape dynamic text for HTML text nodes and double-quoted attributes. */
// fallow-ignore-next-line unused-export -- Public escaping helper exported by html.ts
export const escapeHtml = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")

export const isSafeHtml = (value: HtmlPart): value is SafeHtml => value instanceof SafeHtml

/**
 * Mark trusted static markup (static SVG, CSS, inline scripts, pre-rendered trusted HTML) as SafeHtml.
 * Never pass untrusted user input to rawHtml.
 */
export const rawHtml = (trusted: string): SafeHtml => new SafeHtml(trusted)

const stringifyPart = (part: HtmlPart): string => {
  if (part === null || part === undefined || Predicate.isBoolean(part)) return ""

  if (part instanceof SafeHtml) return part.value

  if (Predicate.isString(part)) return escapeHtml(part)

  if (Predicate.isNumber(part)) return String(part)

  if (Array.isArray(part)) {
    let out = ""

    for (const item of part) out += stringifyPart(item)

    return out
  }

  return ""
}

type NormalizedTemplate = {
  readonly chunks: ReadonlyArray<string>
  readonly rawSlot: ReadonlyArray<boolean>
}

const normalizedCache = new WeakMap<TemplateStringsArray, NormalizedTemplate>()

const RAW_TAG_OPEN = /<(script|style|pre|textarea)(?=[\s>])/gi

/** Normalize a static HTML fragment that is outside raw-text elements (<script>, <style>, <pre>, <textarea>). */
const normalizeHtmlSegment = (segment: string, stripVoidSlash: boolean): string => {
  let out = segment
    .replaceAll(/>\r?\n[ \t]*</g, "><")
    .replaceAll(/>\r?\n[ \t]+/g, ">")
    .replaceAll(/\r?\n[ \t]+</g, "<")
    .replaceAll(/\r?\n[ \t]+/g, " ")
    .replaceAll(/[ \t]+>/g, ">")

  if (stripVoidSlash) out = out.replaceAll(/ \/>/g, ">")

  return out
}

/**
 * Normalize Prettier/oxfmt multi-line formatting inside static html`...` chunks once per callsite:
 * collapse indentation newlines around/inside tags and remove XHTML ` />` on non-SVG void tags,
 * while preserving whitespace verbatim inside <script>, <style>, <pre>, and <textarea>.
 * Dynamic interpolated values are never modified.
 */
const normalizeTemplate = (strings: TemplateStringsArray): NormalizedTemplate => {
  const cached = normalizedCache.get(strings)

  if (cached !== undefined) return cached

  let rawClose: string | null = null
  let inSvg = false
  const chunks: Array<string> = []
  const rawSlot: Array<boolean> = []

  const processNonRaw = (part: string): string => {
    if (!inSvg && !part.includes("<svg")) return normalizeHtmlSegment(part, true)

    let cursor = 0
    let rebuilt = ""

    while (cursor < part.length) {
      if (inSvg) {
        const close = part.indexOf("</svg>", cursor)

        if (close === -1) {
          rebuilt += normalizeHtmlSegment(part.slice(cursor), false)
          break
        }

        rebuilt += normalizeHtmlSegment(part.slice(cursor, close + 6), false)
        cursor = close + 6
        inSvg = false
      } else {
        const open = part.indexOf("<svg", cursor)

        if (open === -1) {
          rebuilt += normalizeHtmlSegment(part.slice(cursor), true)
          break
        }

        rebuilt += normalizeHtmlSegment(part.slice(cursor, open), true)
        cursor = open
        inSvg = true
      }
    }

    return rebuilt
  }

  for (let i = 0; i < strings.length; i++) {
    let chunk = strings[i] ?? ""

    if (i === 0 && rawClose === null) chunk = chunk.replace(/^\r?\n[ \t]+/, "")

    let cursor = 0
    let rebuilt = ""

    while (cursor < chunk.length) {
      if (rawClose !== null) {
        const end = chunk.toLowerCase().indexOf(rawClose, cursor)

        if (end === -1) {
          rebuilt += chunk.slice(cursor)
          break
        }

        rebuilt += chunk.slice(cursor, end)
        cursor = end
        rawClose = null
      } else {
        RAW_TAG_OPEN.lastIndex = cursor
        const match = RAW_TAG_OPEN.exec(chunk)

        if (match === null) {
          rebuilt += processNonRaw(chunk.slice(cursor))
          break
        }

        const tagEnd = chunk.indexOf(">", match.index)

        if (tagEnd === -1) {
          rebuilt += processNonRaw(chunk.slice(cursor))
          break
        }

        rebuilt += processNonRaw(chunk.slice(cursor, tagEnd + 1))
        cursor = tagEnd + 1
        rawClose = `</${(match[1] ?? "").toLowerCase()}>`
      }
    }

    if (i === strings.length - 1 && rawClose === null) rebuilt = rebuilt.replace(/\r?\n[ \t]+$/, "")

    chunks.push(rebuilt)
    rawSlot.push(rawClose !== null)
  }

  const result = { chunks, rawSlot }

  normalizedCache.set(strings, result)

  return result
}

/** Auto-escaping HTML tagged template literal: plain strings are escaped, SafeHtml values splice raw. */
export const html = (
  strings: TemplateStringsArray,
  ...values: ReadonlyArray<HtmlPart>
): SafeHtml => {
  const { chunks, rawSlot } = normalizeTemplate(strings)
  let out = chunks[0] ?? ""

  for (let i = 0; i < values.length; i++) {
    const part = stringifyPart(values[i])
    const next = chunks[i + 1] ?? ""

    if (!rawSlot[i]) {
      if (part === "") {
        if (out.endsWith(" ") && next.startsWith(">")) out = out.slice(0, -1)
      } else if (out.endsWith(" ") && part.startsWith(" ")) {
        out += part.slice(1)
      } else {
        out += part
      }
    } else {
      out += part
    }

    out += next
  }

  return new SafeHtml(out)
}

/** Join HTML parts with an optional separator (plain strings are escaped; SafeHtml separators splice raw). */
export const joinHtml = (parts: ReadonlyArray<HtmlPart>, sep: HtmlPart = ""): SafeHtml => {
  const separator = stringifyPart(sep)
  let out = ""

  for (let i = 0; i < parts.length; i++) {
    if (i > 0) out += separator
    out += stringifyPart(parts[i])
  }

  return new SafeHtml(out)
}

/** Unwrap a SafeHtml document or fragment into its raw HTML string at HTTP response boundaries. */
export const renderHtml = (doc: SafeHtml): string => doc.value
