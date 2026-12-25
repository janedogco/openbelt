// Built-in Cloudflare Email Sending transport (priority 50): delivers sign-in codes and app emails when
// OPENBELT_MAIL_TOKEN is configured; returns undefined for log mailers so mail-log (priority 100) handles them.
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import { exchange, textUpTo } from "../../../../lib/outbound.ts"
import type {
  CloudflareMailer,
  MailCodeInput,
  MailMessage,
  MailOutcome,
  MailSent,
} from "../../../contracts/mail.ts"
import { define } from "../../../kernel/host.ts"

const TIMEOUT_MS = 10_000

const MOST_BYTES = 64 * 1024

/** Cloudflare's answer to a send: who it went to, or why it didn't. */
const Sent = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      success: Schema.Boolean,
      errors: Schema.optional(Schema.Array(Schema.Struct({ message: Schema.String }))),
      result: Schema.optional(
        Schema.NullOr(
          Schema.Struct({
            delivered: Schema.optional(Schema.Array(Schema.String)),
            queued: Schema.optional(Schema.Array(Schema.String)),
            permanent_bounces: Schema.optional(Schema.Array(Schema.String)),
            suppressed_recipients: Schema.optional(Schema.Array(Schema.String)),
          }),
        ),
      ),
    }),
  ),
)

const deliverCloudflareCode = Effect.fn("mail.deliverCloudflareCode")(function* (
  mailer: CloudflareMailer,
  input: MailCodeInput,
): Effect.fn.Return<MailOutcome> {
  const outcome: MailOutcome = yield* exchange(
    {
      kind: "mail",
      method: "POST",
      url: `${mailer.api}/accounts/${mailer.account}/email/sending/send`,
      headers: {
        authorization: `Bearer ${Redacted.value(mailer.token)}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        from: { address: mailer.from, name: "OpenBelt" },
        reply_to: mailer.from,
        to: input.email,
        subject: input.subject,
        text: input.text,
        html: input.html,
      }),
      timeoutMs: TIMEOUT_MS,
    },
    (answer) =>
      textUpTo(answer, MOST_BYTES).pipe(
        Effect.map((text): MailOutcome => {
          const sent = Sent(text ?? "")

          if (Option.isNone(sent))
            return { kind: "failed", why: `${answer.status}, an answer it couldn't read` }

          const { success, errors, result } = sent.value
          const went = [...(result?.delivered ?? []), ...(result?.queued ?? [])]

          if (success && went.length > 0) return { kind: "sent" }

          const bounced = [
            ...(result?.permanent_bounces ?? []),
            ...(result?.suppressed_recipients ?? []),
          ]

          return {
            kind: "failed",
            why:
              bounced.length > 0
                ? `Cloudflare answered that it bounced: the address bounced before or is suppressed, or ${mailer.from.split("@")[1] ?? mailer.from} isn't onboarded to Email Sending (each base host's domain is its own sender)`
                : `${answer.status} ${(errors ?? []).map((e) => e.message).join("; ") || "no reason given"}`,
          }
        }),
      ),
  ).pipe(
    Effect.catchTag("OutboundFailed", (error) =>
      Effect.succeed<MailOutcome>({ kind: "failed", why: error.detail }),
    ),
  )

  yield* outcome.kind === "sent"
    ? Effect.logInfo(
        `sign-in: mail to ${input.email}: a code for ${input.where} was sent from ${mailer.from}`,
      )
    : Effect.logWarning(
        `sign-in: mail to ${input.email}: the code for ${input.where} wasn't sent (${outcome.kind === "failed" ? outcome.why : ""}): they can ask for another in 30 s`,
      )

  return outcome
})

const deliverCloudflareMail = Effect.fn("mail.deliverCloudflareMail")(function* (
  mailer: CloudflareMailer,
  message: MailMessage,
): Effect.fn.Return<MailSent> {
  const fromDomain = mailer.from.split("@")[1] ?? "openbelt.app"
  const messageId = message.headers?.["Message-ID"] ?? `<${crypto.randomUUID()}@${fromDomain}>`
  const appHeader = message.headers?.["X-OpenBelt-App"] ?? ""

  const headers = {
    ...message.headers,
    "Message-ID": messageId,
  }

  const basePayload = {
    from: { address: mailer.from, name: message.fromName ?? "OpenBelt" },
    to: [...message.to],
    reply_to: message.replyTo ?? mailer.from,
    subject: message.subject,
    text: message.text,
    headers,
  }

  const payload = message.html === undefined ? basePayload : { ...basePayload, html: message.html }

  const outcome: MailSent = yield* exchange(
    {
      kind: "mail",
      method: "POST",
      url: `${mailer.api}/accounts/${mailer.account}/email/sending/send`,
      headers: {
        authorization: `Bearer ${Redacted.value(mailer.token)}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
      timeoutMs: TIMEOUT_MS,
    },
    (answer) =>
      textUpTo(answer, MOST_BYTES).pipe(
        Effect.map((text): MailSent => {
          const parsed = Sent(text ?? "")

          if (Option.isNone(parsed))
            return {
              sent: false,
              logged: false,
              messageId: null,
              delivered: [],
              queued: [],
              bounced: [],
              error: `${answer.status}, an answer it couldn't read`,
            }

          const { success, errors, result } = parsed.value
          const delivered = result?.delivered ?? []
          const queued = result?.queued ?? []

          const bounced = [
            ...(result?.permanent_bounces ?? []),
            ...(result?.suppressed_recipients ?? []),
          ]

          const ok = success && (delivered.length > 0 || queued.length > 0)

          if (ok) {
            return {
              sent: true,
              logged: false,
              messageId,
              delivered,
              queued,
              bounced,
            }
          }

          return {
            sent: false,
            logged: false,
            messageId: null,
            delivered,
            queued,
            bounced,
            error:
              bounced.length > 0
                ? `bounced/suppressed: ${bounced.join(", ")}`
                : `${answer.status} ${(errors ?? []).map((e) => e.message).join("; ") || "no reason given"}`,
          }
        }),
      ),
  ).pipe(
    Effect.catchTag("OutboundFailed", (error) =>
      Effect.succeed<MailSent>({
        sent: false,
        logged: false,
        messageId: null,
        delivered: [],
        queued: [],
        bounced: [],
        error: error.detail,
      }),
    ),
  )

  yield* outcome.sent
    ? Effect.logInfo(
        `mail: to ${message.to.join(", ")}${appHeader === "" ? "" : ` [${appHeader}]`}: sent from ${mailer.from}`,
      )
    : Effect.logWarning(
        `mail: to ${message.to.join(", ")}${appHeader === "" ? "" : ` [${appHeader}]`}: wasn't sent (${outcome.error ?? "unknown error"})`,
      )

  return outcome
})

export const mailCloudflarePlugin = define({
  id: "mail-cloudflare",
  effect: Effect.fn("plugin.mail-cloudflare")(function* (host) {
    yield* host.mail.registerTransport({
      id: "mail-cloudflare",
      priority: 50,
      sendCode: (mailer, input) =>
        mailer.kind === "cloudflare"
          ? deliverCloudflareCode(mailer, input)
          : Effect.succeed(undefined),
      sendMail: (mailer, message) =>
        mailer.kind === "cloudflare"
          ? deliverCloudflareMail(mailer, message)
          : Effect.succeed(undefined),
    })
  }),
})
