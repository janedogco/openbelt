// Built-in log mail transport (priority 100): writes sign-in codes and app emails to the platform log when
// no external mail plugin or Cloudflare Email Sending token is configured (where bun run dev and verify read codes).
import * as Effect from "effect/Effect"
import type { MailCodeInput, MailMessage, MailOutcome, MailSent } from "../../../contracts/mail.ts"
import { define } from "../../../kernel/host.ts"

const deliverLogCode = Effect.fn("mail.deliverLogCode")(function* (
  input: MailCodeInput,
): Effect.fn.Return<MailOutcome> {
  yield* Effect.logInfo(
    `sign-in: mail to ${input.email} (no email service is set up, so it is only in this log): your code for ${input.where} is ${input.code}`,
  )

  return { kind: "logged" } satisfies MailOutcome
})

const deliverLogMail = Effect.fn("mail.deliverLogMail")(function* (
  message: MailMessage,
): Effect.fn.Return<MailSent> {
  const messageId = message.headers?.["Message-ID"] ?? `<${crypto.randomUUID()}@localhost>`
  const appHeader = message.headers?.["X-OpenBelt-App"] ?? ""

  yield* Effect.logInfo(
    `mail: to ${message.to.join(", ")} (no email service is set up, so it is only in this log)${appHeader === "" ? "" : ` [${appHeader}]`}: subject=${JSON.stringify(message.subject)}`,
  )

  return {
    sent: true,
    logged: true,
    messageId,
    delivered: [...message.to],
    queued: [],
    bounced: [],
  }
})

export const mailLogPlugin = define({
  id: "mail-log",
  effect: Effect.fn("plugin.mail-log")(function* (host) {
    yield* host.mail.registerTransport({
      id: "mail-log",
      priority: 100,
      sendCode: (_mailer, input) => deliverLogCode(input),
      sendMail: (_mailer, message) => deliverLogMail(message),
    })
  }),
})
