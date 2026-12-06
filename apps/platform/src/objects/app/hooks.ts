import { createHmac, timingSafeEqual } from "node:crypto"
import type { DurableObjectStorage, sealing } from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { HookRefusals, type Webhook } from "@openbelt/model"
import { hashOf } from "./runs.ts"

export type HookCheck =
  | {
      readonly kind: "hmac"
      readonly header: string
      readonly prefix: string
      readonly encoding: "hex" | "base64"
    }
  | { readonly kind: "stripe"; readonly header: string }
  | { readonly kind: "token" }
  | { readonly kind: "callback" }
  | { readonly kind: "none" }

export const checkOf = (hook: Webhook): HookCheck => {
  switch (hook.verify) {
    case "hmac-sha256":
      return {
        kind: "hmac",
        header: hook.header ?? "X-Signature",
        prefix: hook.prefix ?? "sha256=",
        encoding: hook.encoding ?? "hex",
      }
    case "github":
      return {
        kind: "hmac",
        header: "X-Hub-Signature-256",
        prefix: "sha256=",
        encoding: "hex",
      }
    case "stripe":
      return { kind: "stripe", header: "Stripe-Signature" }
    case "token":
      return { kind: "token" }
    case "callback":
      return { kind: "callback" }
    default:
      return { kind: "none" }
  }
}

export const headerOf = (check: HookCheck) =>
  check.kind === "hmac" || check.kind === "stripe" ? check.header : null

const newSecret = () =>
  `whsec_${Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, "0")).join("")}`

const keyOf = (fn: string, env: string | undefined) =>
  env === undefined ? `hook:${fn}` : `hook@${env}:${fn}`

const Kept = Schema.Struct({ sealed: Schema.String, at: Schema.String })

const decodeKept = Schema.decodeUnknownOption(Kept)

const decodeRefused = Schema.decodeUnknownOption(HookRefusals)

type Sealer = Effect.Success<ReturnType<typeof sealing>>

export const openHookSecrets = (kv: DurableObjectStorage["kv"], sealer: Sealer, owner: string) => {
  const bound = (key: string) => `${owner}:${key}`

  return {
    get: Effect.fnUntraced(function* (fn: string, env: string | undefined) {
      const key = keyOf(fn, env)
      const kept = decodeKept(kv.get(key))

      if (Option.isNone(kept)) return undefined

      const secret = yield* sealer.open(kept.value.sealed, bound(key))

      return secret === undefined ? undefined : { secret, at: kept.value.at }
    }),

    make: Effect.fnUntraced(function* (fn: string, env: string | undefined) {
      const key = keyOf(fn, env)
      const made = { secret: newSecret(), at: new Date().toISOString() }

      kv.put(key, { sealed: yield* sealer.seal(made.secret, bound(key)), at: made.at })

      return made
    }),

    /** Counts a delivery refused before its function ran: one row per webhook, so a flood of them never pushes runs out of the run history. */
    refused: (fn: string, env: string | undefined, error: string, trace: string) => {
      const key = `refused:${keyOf(fn, env)}`
      const had = decodeRefused(kv.get(key))
      const count = Option.isSome(had) ? had.value.count + 1 : 1

      kv.put(key, { count, at: new Date().toISOString(), error, trace })

      return count
    },

    refusals: (fn: string, env: string | undefined) =>
      Option.getOrNull(decodeRefused(kv.get(`refused:${keyOf(fn, env)}`))),

    dropEnv: (env: string) => {
      for (const prefix of [`hook@${env}:`, `refused:hook@${env}:`])
        for (const [key] of kv.list({ prefix })) kv.delete(key)
    },
  }
}

const hmac = async (secret: string, bytes: Uint8Array<ArrayBuffer>) => {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  )

  return new Uint8Array(await crypto.subtle.sign("HMAC", key, bytes))
}

/** `prefix` then `bytes`: Stripe signs "<t>.<raw body>". */
const after = (prefix: string, bytes: Uint8Array) => {
  const head = new TextEncoder().encode(prefix)
  const joined = new Uint8Array(head.length + bytes.length)

  joined.set(head)
  joined.set(bytes, head.length)

  return joined
}

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")

const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))

const same = (a: string, b: string) => {
  let diff = a.length ^ b.length

  for (let i = 0; i < Math.max(a.length, b.length); i++)
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0)

  return diff === 0
}

/** Stripe's tolerance for a signature's timestamp. */
const STRIPE_SECONDS = 300

/** Why a delivery with no signed link (`?expires=…&sig=…`) to a "callback" webhook isn't run. */
export const CALLBACK_ONLY =
  "this webhook takes only the signed links its app makes (ctx.webhooks.url), and this delivery has none (no expires and sig in its URL), so it wasn't run"

/** Why a webhook that checks signatures can't check one yet: it has no secret. */
export const noSecretProblem = (hook: Webhook, app: string) =>
  hook.secret === undefined
    ? "this webhook has no secret yet, so no delivery can be checked: the app's agent makes one with webhook_secret"
    : `this webhook is checked with the app secret ${hook.secret}, which isn't set yet, so no delivery can be checked: the app's agent calls set_secret({ app: "${app}", name: "${hook.secret}" }) and a person pastes the signing secret the sender shows there`

/**
 * What a delivery at a signed link is deduped on. A link is one job's, and its service may deliver several events there (progress,
 * then done): each body runs once, and a redelivery of one is answered from its first run.
 */
export const linkEventKey = (key: string | undefined, body: Uint8Array<ArrayBuffer>) =>
  key === undefined
    ? Effect.succeed(undefined)
    : hashOf(body).pipe(Effect.map((hash) => `${key}:${hash.slice(0, 16)}`))

/** A Stripe event's id, which each redelivery of it repeats. */
export const decodeStripeEvent = Schema.decodeUnknownOption(
  Schema.Struct({ id: Schema.String.check(Schema.isPattern(/^evt_\w{1,190}$/)) }),
)

export const deliveryProblem = async (
  check: HookCheck,
  secret: string,
  raw: Uint8Array<ArrayBuffer>,
  header: (name: string) => string | undefined,
  token: string | undefined,
): Promise<string | undefined> => {
  if (check.kind === "none") return undefined

  if (check.kind === "callback") return CALLBACK_ONLY

  if (check.kind === "token")
    return token !== undefined && same(token, secret)
      ? undefined
      : "the URL's token isn't this webhook's: use the URL webhook_secret shows"

  const sent = header(check.header)

  if (sent === undefined || sent === "")
    return `there's no ${check.header} header: deliveries are signed (HMAC-SHA256 of the raw body with the webhook's secret)`

  if (check.kind === "stripe") {
    const parts = new Map<string, Array<string>>()

    for (const part of sent.split(",")) {
      const [k = "", v = ""] = part.trim().split("=", 2)

      parts.set(k, [...(parts.get(k) ?? []), v])
    }

    const t = parts.get("t")?.[0]
    const v1 = parts.get("v1") ?? []

    if (t === undefined || !/^\d{1,12}$/.test(t) || v1.length === 0)
      return `${check.header} isn't t=<timestamp>,v1=<signature>`

    if (Math.abs(Date.now() / 1000 - Number(t)) > STRIPE_SECONDS)
      return `${check.header}'s timestamp is more than ${STRIPE_SECONDS}s from now`

    const want = hex(await hmac(secret, after(`${t}.`, raw)))

    return v1.some((sig) => same(sig, want))
      ? undefined
      : `${check.header} doesn't match the body: sign "<t>.<raw body>" with the webhook's secret`
  }

  if (!sent.startsWith(check.prefix))
    return `${check.header} doesn't start with "${check.prefix}": send ${check.header}: ${check.prefix}<${check.encoding} HMAC-SHA256 of the raw body>`

  const mac = await hmac(secret, raw)
  const want = check.encoding === "hex" ? hex(mac) : base64(mac)
  const got = sent.slice(check.prefix.length).trim()

  return same(check.encoding === "hex" ? got.toLowerCase() : got, want)
    ? undefined
    : `${check.header} doesn't match the body: it's the ${check.encoding} HMAC-SHA256 of the raw body, as sent, with the webhook's secret`
}

/** Headers a function never sees from a delivery: cookies, credentials, OpenBelt's and a proxy's own. */
const HIDDEN =
  /^(cookie|authorization|proxy-authorization|cf-|x-openbelt-|x-forwarded-|cdn-loop|x-real-ip)/i

export const shownHeaders = (headers: Readonly<Record<string, string | undefined>>) =>
  Object.fromEntries(
    Object.entries(headers).flatMap(([name, value]) =>
      value === undefined || HIDDEN.test(name) ? [] : [[name.toLowerCase(), value]],
    ),
  )

export const signedAs = async (
  check: HookCheck,
  secret: string,
  raw: Uint8Array<ArrayBuffer>,
  how: "good" | "bad" | "none",
): Promise<{ readonly headers: Record<string, string>; readonly token: string | undefined }> => {
  if (how === "none" || check.kind === "none" || check.kind === "callback")
    return { headers: {}, token: undefined }

  const key = how === "good" ? secret : `${secret}-wrong`

  if (check.kind === "token") return { headers: {}, token: key }

  if (check.kind === "stripe") {
    const t = Math.floor(Date.now() / 1000)

    return {
      headers: { [check.header]: `t=${t},v1=${hex(await hmac(key, after(`${t}.`, raw)))}` },
      token: undefined,
    }
  }

  const mac = await hmac(key, raw)

  return {
    headers: {
      [check.header]: `${check.prefix}${check.encoding === "hex" ? hex(mac) : base64(mac)}`,
    },
    token: undefined,
  }
}

/** How long a signed webhook callback URL works: an hour by default, a week at most. */
export const CALLBACK_URL_MS = { default: 60 * 60 * 1000, most: 7 * 24 * 60 * 60 * 1000 } as const

const callbackSig = (secretsKey: string, scope: string, key: string, expires: number) =>
  createHmac("sha256", `openbelt webhook callback\n${secretsKey}`)
    .update(`${scope}\n${key}\n${expires}`)
    .digest("base64url")

/** Query string for a signed ephemeral webhook callback URL: `?expires=…&sig=…` (and `&key=…` when keyed). */
export const callbackUrlQuery = (
  secretsKey: string,
  scope: string,
  expires: number,
  key: string | undefined,
) => {
  const params = new URLSearchParams()

  if (key !== undefined) params.set("key", key)
  params.set("expires", String(expires))
  params.set("sig", callbackSig(secretsKey, scope, key ?? "", expires))

  return params.toString()
}

export type CallbackParams = {
  readonly key: string | null
  readonly expires: string | null
  readonly sig: string | null
}

/**
 * webhook_test's link to a "callback" webhook: made as ctx.webhooks.url makes one (key and all, for 10 minutes), "bad" with a
 * signature that doesn't match, "none" no link at all. Other webhooks take no link.
 */
export const testLink = (
  hook: Webhook | undefined,
  secretsKey: string,
  scope: string,
  key: string | undefined,
  how: "good" | "bad" | "none",
): CallbackParams | undefined => {
  if (hook === undefined || checkOf(hook).kind !== "callback" || how === "none") return undefined

  const link = new URLSearchParams(
    callbackUrlQuery(secretsKey, scope, Math.floor(Date.now() / 1000) + 600, key),
  )

  return {
    key: link.get("key"),
    expires: link.get("expires"),
    sig: how === "good" ? link.get("sig") : `${link.get("sig")}-wrong`,
  }
}

/** Verifies a signed ephemeral webhook callback URL bound to `scope` (`<workspace>/<appId>/<env>/<fn>`). */
export const callbackUrlValid = (
  secretsKey: string,
  scope: string,
  params: CallbackParams,
): boolean => {
  if (params.expires === null || params.sig === null || !/^\d{1,12}$/.test(params.expires))
    return false

  if (Number(params.expires) * 1000 < Date.now()) return false

  const want = Buffer.from(callbackSig(secretsKey, scope, params.key ?? "", Number(params.expires)))

  const got = Buffer.from(params.sig)

  return want.length === got.length && timingSafeEqual(want, got)
}
