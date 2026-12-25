// Built-in Web Push transport: validates browser push subscriptions, generates VAPID P-256 keys, signs
// VAPID JWTs (RFC 8292), encrypts Declarative Web Push payloads (RFC 8291, aes128gcm), and delivers over HTTP.
import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { exchange, firstWords } from "../../../../lib/outbound.ts"
import type {
  NotificationKeyPair,
  NotificationSendInput,
  NotificationSendOutcome,
  PushSubscription,
} from "../../../contracts/push.ts"
import { define } from "../../../kernel/host.ts"

/**
 * The push services browsers subscribe through. Any other host is refused: a subscription is a URL OpenBelt will POST to. Chromium's
 * two are in components/push_messaging/push_messaging_constants.cc: fcm.googleapis.com on Stable, jmt17.google.com on every other
 * channel (Beta, Dev, Canary, unbranded Chromium).
 */
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/,
  /^jmt17\.google\.com$/,
  /^web\.push\.apple\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /^[a-z0-9-]+\.notify\.windows\.com$/,
]

/** How long a push service keeps a push for a device that is off. */
const TTL_SECONDS = 86_400

const SEND_MS = 10_000

const encoder = new TextEncoder()

/** An EC private key as exportKey's JWK. */
const decodeJwk = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      kty: Schema.String,
      crv: Schema.String,
      x: Schema.String,
      y: Schema.String,
      d: Schema.String,
    }),
  ),
)

const b64url = (bytes: Uint8Array) => bytes.toBase64({ alphabet: "base64url", omitPadding: true })

const fromB64url = (text: string) => Uint8Array.fromBase64(text, { alphabet: "base64url" })

const concat = (...parts: ReadonlyArray<Uint8Array>): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0

  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }

  return out
}

const hkdf = async (
  salt: Uint8Array<ArrayBuffer>,
  ikm: Uint8Array<ArrayBuffer>,
  info: Uint8Array<ArrayBuffer>,
  bytes: number,
) =>
  new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt, info },
      await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]),
      bytes * 8,
    ),
  )

/** RFC 8291: `plain` sealed for the device's key, one record. */
const encrypt = async (plain: Uint8Array, device: PushSubscription) => {
  const uaPublic = fromB64url(device.keys.p256dh)

  const ours = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ])

  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", ours.publicKey))

  const theirs = await crypto.subtle.importKey(
    "raw",
    uaPublic,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  )

  const shared = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "ECDH", public: theirs }, ours.privateKey, 256),
  )

  const ikm = await hkdf(
    fromB64url(device.keys.auth),
    shared,
    concat(encoder.encode("WebPush: info\0"), uaPublic, asPublic),
    32,
  )

  const salt = crypto.getRandomValues(new Uint8Array(16))
  const cek = await hkdf(salt, ikm, encoder.encode("Content-Encoding: aes128gcm\0"), 16)
  const nonce = await hkdf(salt, ikm, encoder.encode("Content-Encoding: nonce\0"), 12)

  const sealed = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce },
      await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]),
      concat(plain, new Uint8Array([2])),
    ),
  )

  const header = new Uint8Array(21)

  header.set(salt)
  new DataView(header.buffer).setUint32(16, 4096)
  header[20] = asPublic.length

  return concat(header, asPublic, sealed)
}

/** Why `endpoint` can't be a device's address, or undefined. */
const endpointProblem = (endpoint: string) => {
  if (!URL.canParse(endpoint)) return "the subscription's endpoint isn't a URL"

  const url = new URL(endpoint)

  return url.protocol === "https:" && PUSH_HOSTS.some((host) => host.test(url.hostname))
    ? undefined
    : `${url.host} isn't a browser's push service`
}

const keyProblem = (device: PushSubscription) => {
  try {
    return fromB64url(device.keys.p256dh).length === 65 &&
      fromB64url(device.keys.auth).length === 16
      ? undefined
      : "the subscription's keys aren't a P-256 key and a 16-byte secret"
  } catch {
    return "the subscription's keys aren't base64url"
  }
}

const validateSubscription = (sub: PushSubscription): string | undefined =>
  endpointProblem(sub.endpoint) ?? keyProblem(sub)

const generateKeyPair = Effect.fnUntraced(function* (): Effect.fn.Return<NotificationKeyPair> {
  return yield* Effect.promise(async () => {
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
      "sign",
    ])

    // generateKey's randomness isn't getRandomValues': the key goes through the kernel as an input, so a replay makes the one
    // that was made (the journal records it; without one this is the key just made).
    const jwk = Runtime.input(
      "vapid-key",
      JSON.stringify(await crypto.subtle.exportKey("jwk", pair.privateKey)),
    )

    const parsed = decodeJwk(jwk)

    return {
      publicKey: b64url(new Uint8Array([4, ...fromB64url(parsed.x), ...fromB64url(parsed.y)])),
      privateKey: jwk,
    }
  })
})

const authorization = Effect.fnUntraced(function* (
  endpoint: string,
  subject: string,
  key: { readonly publicKey: string; readonly privateKey: CryptoKey },
) {
  const part = (value: Readonly<Record<string, string | number>>) =>
    b64url(encoder.encode(JSON.stringify(value)))

  const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: subject,
  })}`

  const signature = yield* Effect.promise(() =>
    crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      key.privateKey,
      encoder.encode(unsigned),
    ),
  )

  return `vapid t=${unsigned}.${b64url(new Uint8Array(signature))}, k=${key.publicKey}`
})

const deliver = Effect.fnUntraced(function* (
  input: NotificationSendInput,
): Effect.fn.Return<NotificationSendOutcome> {
  const { subscription, message, subject, keyPair } = input

  const privateKey = yield* Effect.promise(() =>
    crypto.subtle.importKey(
      "jwk",
      decodeJwk(keyPair.privateKey),
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign"],
    ),
  )

  const plain = encoder.encode(
    JSON.stringify({
      web_push: 8030,
      notification: { title: message.title, body: message.body, navigate: message.navigate },
    }),
  )

  const body = yield* Effect.promise(() => encrypt(plain, subscription))

  const answer = yield* exchange(
    {
      kind: "push",
      url: subscription.endpoint,
      method: "POST",
      headers: {
        authorization: yield* authorization(subscription.endpoint, subject, {
          publicKey: keyPair.publicKey,
          privateKey,
        }),
        "content-encoding": "aes128gcm",
        "content-type": "application/octet-stream",
        ttl: String(TTL_SECONDS),
        urgency: "high",
      },
      bytes: body,
      timeoutMs: SEND_MS,
    },
    (got) =>
      got.status >= 200 && got.status < 300
        ? Effect.succeed({ status: got.status, said: "" })
        : Effect.map(firstWords(got), (said) => ({ status: got.status, said })),
  ).pipe(Effect.catch((e) => Effect.succeed({ status: 0, said: e.message })))

  return {
    ok: answer.status >= 200 && answer.status < 300,
    gone: answer.status === 404 || answer.status === 410,
    why: `${new URL(subscription.endpoint).host} answered ${answer.status === 0 ? "nothing" : answer.status}${answer.said === "" ? "" : `: ${answer.said.slice(0, 200)}`}`,
  }
})

export const pushWebpushPlugin = define({
  id: "push-webpush",
  effect: Effect.fn("plugin.push-webpush")(function* (host) {
    yield* host.push.registerTransport(
      {
        id: "push-webpush",
        validateSubscription,
        generateKeyPair,
        deliver,
      },
      { priority: 100 },
    )
  }),
})
