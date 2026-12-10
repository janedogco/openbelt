// The email OpenBelt sends: sign-in codes (from OPENBELT_MAIL_FROM) and app emails via ctx.email.send (from OPENBELT_APP_MAIL_FROM,
// a separate sender domain so app email never hurts sign-in code reputation). Both dispatch through the `mail.send` platform plugin
// hook: external self-host mailer plugins run first (priority 0), followed by the active profile's mailTransports in priority order
// (built-in Cloudflare Email Sending at priority 50 when OPENBELT_MAIL_TOKEN is set, then built-in log delivery at priority 100).
import * as Runtime from "@openbelt/runtime"
import * as Cause from "effect/Cause"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import type {
  MailCodeInput,
  Mailer,
  MailMessage,
  MailOutcome as Outcome,
  MailSent,
} from "../plugins/contracts/index.ts"
import { platformPlugins } from "../plugins/kernel/index.ts"

export type { Mailer, MailMessage, MailSent, Outcome }

const mailConfig = (
  token: Option.Option<Redacted.Redacted>,
  account: string,
  from: string,
  api: string,
): Mailer => {
  if (Option.isNone(token) || Redacted.value(token.value) === "") return { kind: "log" }

  if (account === "")
    throw new Error(
      "OPENBELT_MAIL_TOKEN is set but OPENBELT_MAIL_ACCOUNT isn't: set it to the Cloudflare account the token sends for",
    )

  return {
    kind: "cloudflare",
    token: token.value,
    account,
    from,
    api,
  }
}

export const MAILER = Config.all({
  token: Config.Redacted("OPENBELT_MAIL_TOKEN").pipe(Config.option),
  account: Config.String("OPENBELT_MAIL_ACCOUNT").pipe(Config.withDefault("")),
  from: Config.String("OPENBELT_MAIL_FROM").pipe(Config.withDefault("")),
  base: Config.String("OPENBELT_BASE_HOST").pipe(Config.withDefault("")),
  host: Config.String("OPENBELT_HOST").pipe(Config.withDefault("localhost")),
  api: Config.String("OPENBELT_MAIL_API").pipe(
    Config.withDefault("https://api.cloudflare.com/client/v4"),
  ),
}).pipe(
  Config.map(({ token, account, from, base, host, api }): Mailer =>
    mailConfig(token, account, from === "" ? `hello@${base === "" ? host : base}` : from, api),
  ),
)

/**
 * Mailer for app-initiated emails (ctx.email.send): reads OPENBELT_APP_MAIL_FROM (default notifications@mail.<host>), kept on a
 * separate sender domain from OPENBELT_MAIL_FROM so app mail never shares sign-in code reputation.
 */
export const APP_MAILER = Config.all({
  token: Config.Redacted("OPENBELT_MAIL_TOKEN").pipe(Config.option),
  account: Config.String("OPENBELT_MAIL_ACCOUNT").pipe(Config.withDefault("")),
  appFrom: Config.String("OPENBELT_APP_MAIL_FROM").pipe(Config.withDefault("")),
  host: Config.String("OPENBELT_HOST").pipe(Config.withDefault("localhost")),
  api: Config.String("OPENBELT_MAIL_API").pipe(
    Config.withDefault("https://api.cloudflare.com/client/v4"),
  ),
}).pipe(
  Config.map(({ token, account, appFrom, host, api }): Mailer =>
    mailConfig(token, account, appFrom === "" ? `notifications@mail.${host}` : appFrom, api),
  ),
)

const codeMail = (where: string, code: string) => ({
  subject: `${code} is your OpenBelt code`,
  text: `Your code to sign in to ${where} is ${code}.\n\nIt works for 10 minutes. If you didn't ask for it, ignore this email: nobody can sign in without the code.\n`,
  html: `<p>Your code to sign in to ${where} is</p><p style="font-size:28px;font-weight:600;letter-spacing:4px;margin:16px 0">${code}</p><p>It works for 10 minutes. If you didn't ask for it, ignore this email: nobody can sign in without the code.</p>`,
})

/**
 * A sign-in code for `email` to sign in to `where` (a workspace's name, or OpenBelt). Dispatches through the `mail.send`
 * plugin hook first, then the active profile's mail transports in priority order.
 */
export const sendCode = Effect.fn("mail.sendCode")(function* (
  mailer: Mailer,
  email: string,
  where: string,
  code: string,
): Effect.fn.Return<Outcome> {
  const mail = codeMail(where, code)

  const hooked = yield* platformPlugins.hooks.triggerAway("mail.send", {
    kind: "code",
    to: [email],
    subject: mail.subject,
    text: mail.text,
    html: mail.html,
    code,
    where,
    handled: false,
  })

  if (hooked.handled && hooked.result !== undefined) {
    if (hooked.result.logged) return { kind: "logged" } satisfies Outcome

    return hooked.result.sent
      ? ({ kind: "sent" } satisfies Outcome)
      : ({ kind: "failed", why: hooked.result.error ?? "mail plugin failed" } satisfies Outcome)
  }

  const input: MailCodeInput = { email, where, code, ...mail }

  return yield* Runtime.away(
    Effect.gen(function* () {
      for (const transport of platformPlugins.mailTransports()) {
        const outcome = yield* Effect.suspend(() => transport.sendCode(mailer, input)).pipe(
          Effect.catchCause((cause) =>
            Effect.sync(() => {
              const why = Cause.pretty(cause)

              Runtime.say("warn", `mail transport ${transport.id} failed: ${why}`, {
                transport: transport.id,
              })

              return { kind: "failed", why } satisfies Outcome
            }),
          ),
        )

        if (outcome !== undefined) return outcome
      }

      return { kind: "failed", why: "no mail transport handled the code" } satisfies Outcome
    }),
  )
})

/**
 * Send an app email through the `mail.send` plugin hook first, then the active profile's mail transports in priority order.
 */
export const sendMail = Effect.fn("mail.sendMail")(function* (
  mailer: Mailer,
  message: MailMessage,
): Effect.fn.Return<MailSent> {
  const appHeader = message.headers?.["X-OpenBelt-App"] ?? ""

  const hooked = yield* platformPlugins.hooks.triggerAway("mail.send", {
    kind: "app",
    to: message.to,
    subject: message.subject,
    text: message.text,
    html: message.html,
    replyTo: message.replyTo,
    headers: message.headers,
    app: appHeader === "" ? undefined : appHeader,
    handled: false,
  })

  if (hooked.handled && hooked.result !== undefined) return hooked.result

  return yield* Runtime.away(
    Effect.gen(function* () {
      for (const transport of platformPlugins.mailTransports()) {
        const outcome = yield* Effect.suspend(() => transport.sendMail(mailer, message)).pipe(
          Effect.catchCause((cause) =>
            Effect.sync(() => {
              const error = Cause.pretty(cause)

              Runtime.say("warn", `mail transport ${transport.id} failed: ${error}`, {
                transport: transport.id,
              })

              return {
                sent: false,
                logged: false,
                messageId: null,
                delivered: [],
                queued: [],
                bounced: [...message.to],
                error,
              } satisfies MailSent
            }),
          ),
        )

        if (outcome !== undefined) return outcome
      }

      return {
        sent: false,
        logged: false,
        messageId: null,
        delivered: [],
        queued: [],
        bounced: [],
        error: "no mail transport handled the message",
      } satisfies MailSent
    }),
  )
})
