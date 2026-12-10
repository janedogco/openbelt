import * as Schema from "effect/Schema"

export const NotifyOpSchema = Schema.Struct({
  op: Schema.Literal("notify"),
  to: Schema.Array(Schema.String),
  title: Schema.String,
  body: Schema.String,
  path: Schema.String,
})

export type NotifyOp = typeof NotifyOpSchema.Type

export const EmailOpSchema = Schema.Struct({
  op: Schema.Literal("email"),
  to: Schema.Array(Schema.String),
  subject: Schema.String,
  text: Schema.optionalKey(Schema.String),
  html: Schema.optionalKey(Schema.String),
  replyTo: Schema.optionalKey(Schema.String),
  inReplyTo: Schema.optionalKey(Schema.String),
  references: Schema.optionalKey(Schema.Array(Schema.String)),
  idempotencyKey: Schema.optionalKey(Schema.String),
})

export type EmailOp = typeof EmailOpSchema.Type

/** Why ctx.notify(to, { title, body, path }) can't send, or undefined. */
export const noticeProblem = (op: NotifyOp) => {
  if (op.to.length === 0 || op.to.length > 50)
    return "send to 1 to 50 of the workspace's people, by email: notify(email or [emails], { title, body, path })"

  if (op.title.trim() === "" || op.title.length > 120)
    return "a title (1-120 characters) is required: notify(email, { title, body, path })"

  if (op.body.length > 500) return "body is the line under the title, up to 500 characters"

  if (!op.path.startsWith("/") || op.path.length > 500)
    return 'path is the page of this app a tap opens, starting with "/" (like "/orders/42")'

  return undefined
}

const EMAIL_LIMITS = {
  maxRecipients: 20,
  maxSubjectChars: 200,
  maxTextBytes: 128 * 1024,
  maxHtmlBytes: 256 * 1024,
  maxReferences: 20,
  maxIdempotencyKeyChars: 200,
} as const

const EMAIL_RE = /^[^\s@<>(),;:"[\]\\]+@[^\s@<>(),;:"[\]\\]+\.[^\s@<>(),;:"[\]\\]{2,}$/

const MSG_ID_RE = /^<[^<>\s\r\n@]+@[^<>\s\r\n@]+>$/

const HAS_CRLF = /[\r\n\0]/

const DANGEROUS_EMAIL_TAGS = [
  "script",
  "iframe",
  "object",
  "embed",
  "form",
  "style",
  "meta",
  "link",
  "base",
] as const

const emailEncoder = new TextEncoder()

/** Strips script/active blocks, inline event handlers, and dangerous URI schemes from app email HTML. */
const sanitizeEmailHtml = (html: string): string => {
  let out = html
  let prev = ""

  while (out !== prev) {
    prev = out

    for (const tag of DANGEROUS_EMAIL_TAGS) {
      const re = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>|<${tag}\\b[^>]*\\/?>`, "gi")

      out = out.replace(re, "")
    }

    out = out.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    out = out.replace(
      /\b(href|src|action|formaction)\s*=\s*(["'])\s*(?:javascript|vbscript|data\s*:\s*text\/html)\s*:[^"']*\2/gi,
      "$1=$2#$2",
    )
    out = out.replace(
      /\b(href|src|action|formaction)\s*=\s*(?:javascript|vbscript|data\s*:\s*text\/html)\s*:[^\s>]*/gi,
      '$1="#"',
    )
  }

  return out
}

/** Derives a plain-text fallback from sanitized HTML when caller omits `text`. */
const htmlToPlainText = (html: string): string =>
  html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/\n{3,}/g, "\n\n")
    .trim()

/** Why ctx.email.send(...) can't send, or undefined. */
export const emailProblem = (op: EmailOp): string | undefined => {
  for (const raw of op.to) {
    if (HAS_CRLF.test(raw)) return "recipient addresses cannot contain line breaks or NUL bytes"
  }

  const to = [...new Set(op.to.map((e) => e.trim().toLowerCase()).filter(Boolean))]

  if (to.length === 0 || to.length > EMAIL_LIMITS.maxRecipients)
    return `to must have 1 to ${EMAIL_LIMITS.maxRecipients} recipients`

  for (const addr of to) {
    if (!EMAIL_RE.test(addr)) return `invalid recipient address: ${addr.slice(0, 60)}`
  }

  if (HAS_CRLF.test(op.subject)) return "subject cannot contain line breaks or NUL bytes"

  const subject = op.subject.trim()

  if (subject.length === 0 || subject.length > EMAIL_LIMITS.maxSubjectChars)
    return `subject must be 1-${EMAIL_LIMITS.maxSubjectChars} characters`

  if (op.text === undefined && op.html === undefined) return "provide at least one of text or html"

  if (op.text !== undefined && emailEncoder.encode(op.text).byteLength > EMAIL_LIMITS.maxTextBytes)
    return `text exceeds ${EMAIL_LIMITS.maxTextBytes} bytes`

  if (op.html !== undefined && emailEncoder.encode(op.html).byteLength > EMAIL_LIMITS.maxHtmlBytes)
    return `html exceeds ${EMAIL_LIMITS.maxHtmlBytes} bytes`

  if (op.replyTo !== undefined) {
    if (HAS_CRLF.test(op.replyTo)) return "replyTo cannot contain line breaks or NUL bytes"

    if (!EMAIL_RE.test(op.replyTo.trim())) return "invalid replyTo email address"
  }

  if (op.inReplyTo !== undefined) {
    if (HAS_CRLF.test(op.inReplyTo)) return "inReplyTo cannot contain line breaks or NUL bytes"

    if (!MSG_ID_RE.test(op.inReplyTo.trim()))
      return "inReplyTo must be a valid RFC 5322 Message-ID (<id@domain>)"
  }

  if (op.references !== undefined) {
    if (op.references.length === 0 || op.references.length > EMAIL_LIMITS.maxReferences)
      return `references must have 1-${EMAIL_LIMITS.maxReferences} Message-IDs`

    for (const ref of op.references) {
      if (HAS_CRLF.test(ref)) return "references cannot contain line breaks or NUL bytes"

      if (!MSG_ID_RE.test(ref.trim())) return `invalid References Message-ID: ${ref.slice(0, 60)}`
    }
  }

  if (op.idempotencyKey !== undefined) {
    if (HAS_CRLF.test(op.idempotencyKey))
      return "idempotencyKey cannot contain line breaks or NUL bytes"

    const key = op.idempotencyKey.trim()

    if (key.length === 0 || key.length > EMAIL_LIMITS.maxIdempotencyKeyChars)
      return `idempotencyKey must be 1-${EMAIL_LIMITS.maxIdempotencyKeyChars} characters`
  }

  return undefined
}

export type PreparedEmail = {
  readonly to: ReadonlyArray<string>
  readonly subject: string
  readonly text: string
  readonly html: string | undefined
  readonly replyTo: string | undefined
  readonly headers: Readonly<Record<string, string>>
  readonly idempotencyKey: string | undefined
}

/** Normalizes and sanitizes a validated email op before sending. */
export const prepareEmail = (op: EmailOp): PreparedEmail => {
  const to = [...new Set(op.to.map((e) => e.trim().toLowerCase()).filter(Boolean))]
  const subject = op.subject.trim()
  const html = op.html === undefined ? undefined : sanitizeEmailHtml(op.html)
  const text = op.text ?? htmlToPlainText(html ?? "")
  const replyTo = op.replyTo?.trim()
  const headers: Record<string, string> = {}

  if (op.inReplyTo !== undefined) headers["In-Reply-To"] = op.inReplyTo.trim()

  if (op.references !== undefined)
    headers["References"] = op.references.map((r) => r.trim()).join(" ")

  return {
    to,
    subject,
    text,
    html,
    replyTo,
    headers,
    idempotencyKey: op.idempotencyKey?.trim(),
  }
}
