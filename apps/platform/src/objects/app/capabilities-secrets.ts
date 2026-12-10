import type { DurableObjectStorage, sealing } from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import type { Json } from "@openbelt/model"
import { redactor, SECRET_LENGTH, Unchecked } from "../../lib/redaction.ts"

const newNonce = () => crypto.getRandomValues(new Uint8Array(16)).toHex()

const RECENT_NONCES = 10_000

export const nonceBook = () => {
  const live = new Set<string>()
  const ended = new Set<string>()

  return {
    issue: () => {
      const nonce = newNonce()

      live.add(nonce)

      return nonce
    },
    end: (nonce: string) => {
      live.delete(nonce)
      ended.add(nonce)

      for (const old of ended) {
        if (ended.size <= RECENT_NONCES) break

        ended.delete(old)
      }
    },
    whose: (nonce: string): "live" | "ended" | undefined =>
      live.has(nonce) ? "live" : ended.has(nonce) ? "ended" : undefined,
  }
}

export type Nonces = Pick<ReturnType<typeof nonceBook>, "whose">

export const noncesIn = (text: string, known: (nonce: string) => boolean) => {
  const found = new Set<string>()

  for (const [digits] of text.matchAll(/[0-9a-f]{32,}/gi)) {
    const lower = digits.toLowerCase()

    for (let at = 0; at + 32 <= lower.length; at += 1) {
      const nonce = lower.slice(at, at + 32)

      if (known(nonce)) found.add(nonce)
    }
  }

  return found
}

const noncesAsWritten = (nonces: Iterable<string>) =>
  new RegExp(String.raw`(?::|%3a|%253a|\\u003a)?(?:${[...nonces].join("|")})`, "gi")

export const forget = (text: string, nonces: Nonces) => {
  const found = noncesIn(text, (n) => nonces.whose(n) !== undefined)

  return found.size === 0 ? text : text.replaceAll(noncesAsWritten(found), "")
}

export const forgetJson = (json: Json, nonces: Nonces): Json => {
  const walk = (v: Json): Json => {
    if (Predicate.isString(v)) return forget(v, nonces)

    if (v === null || Predicate.isNumber(v) || Predicate.isBoolean(v)) return v

    if (Array.isArray(v)) return v.map(walk)

    return Object.fromEntries(Object.entries(v).map(([k, x]) => [forget(k, nonces), walk(x)]))
  }

  return walk(json)
}

const setSecretCommand = (app: string, name: string, origin: string) =>
  `bun run workspace secrets set ${app} ${name} --url ${origin} (it reads the value from stdin)`

export const howToSet = (app: string, name: string, origin: string) =>
  `a person sets it at ${origin}/secrets/${app}/${name} (set_secret({ app: "${app}", name: "${name}" }) returns that link: an agent hands it over and never holds the value), or in a terminal: ${setSecretCommand(app, name, origin)}`

const replaceAll = (text: string, value: string, by: string) =>
  value === "" ? text : text.split(value).join(by)

export const scrub = (text: string, values: ReadonlyMap<string, string>) => {
  let out = text

  for (const [name, value] of [...values].toSorted(([, a], [, b]) => b.length - a.length))
    if (value.length >= 4) out = replaceAll(out, value, `[secret ${name}]`)

  return out
}

export const scrubJson = (json: Json, values: ReadonlyMap<string, string>): Json => {
  if (values.size === 0) return json

  const walk = (v: Json): Json => {
    if (Predicate.isString(v)) return scrub(v, values)

    if (Predicate.isNumber(v)) {
      const shown = scrub(String(v), values)

      return shown === String(v) ? v : shown
    }

    if (v === null || Predicate.isBoolean(v)) return v

    if (Array.isArray(v)) return v.map(walk)

    return Object.fromEntries(Object.entries(v).map(([k, x]) => [scrub(k, values), walk(x)]))
  }

  return walk(json)
}

export const detailOf = (error: string, values: ReadonlyMap<string, string>) => {
  try {
    return redactor(values).text(scrub(error, values)).slice(0, 300)
  } catch {
    return "(withheld: it couldn't be checked for secrets)"
  }
}

export const carriedIn = (
  values: ReadonlyMap<string, string>,
  parts: ReadonlyArray<string | Uint8Array>,
  among: (name: string) => boolean,
):
  | { readonly kind: "secret"; readonly name: string }
  | { readonly kind: "unchecked" }
  | undefined => {
  const scan = redactor(values)

  try {
    for (const part of parts) {
      const [name] = scan.holds(part, among)

      if (name !== undefined) return { kind: "secret", name }
    }
  } catch (error) {
    if (error instanceof Unchecked) return { kind: "unchecked" }

    throw error
  }

  return undefined
}

export const carriedMessage = (
  app: string,
  carried: NonNullable<ReturnType<typeof carriedIn>>,
  to: string,
) =>
  carried.kind === "unchecked"
    ? `OpenBelt couldn't check it for ${app}'s secrets in time (it holds much of one), so it didn't send it`
    : `it holds the value of ${app}'s secret ${carried.name} (as it is, escaped or encoded), which isn't for ${to}, so OpenBelt didn't send it: a secret's value goes only to the hosts it's pinned to, filled in from secrets.${carried.name}`

export const redactAnswer = (values: ReadonlyMap<string, string>) => {
  const redact = redactor(values)

  const json = (v: Json): Json => {
    if (Predicate.isString(v)) return redact.text(v)

    if (Predicate.isNumber(v)) {
      const shown = redact.text(String(v))

      return shown === String(v) ? v : shown
    }

    if (v === null || Predicate.isBoolean(v)) return v

    if (Array.isArray(v)) return v.map(json)

    return Object.fromEntries(Object.entries(v).map(([k, x]) => [redact.text(k), json(x)]))
  }

  return { text: redact.text, json }
}

export const hmacHex = (key: string, text: string) =>
  Effect.promise(async () => {
    const imported = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(key),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    )

    const signed = await crypto.subtle.sign("HMAC", imported, new TextEncoder().encode(text))

    return [...new Uint8Array(signed)].map((b) => b.toString(16).padStart(2, "0")).join("")
  })

const ctxNamesIn = (code: string, member: string, dotted: string, quoted: string) => {
  const destructured = new RegExp(`[(,]\\s*\\{[^{}()]*\\b${member}\\b[^{}()]*\\}\\s*\\)`).test(code)

  const owner = destructured
    ? `(?:[\\w$]+\\s*(?:\\?\\.|\\.)\\s*)?`
    : `[\\w$]+\\s*(?:\\?\\.|\\.)\\s*`

  const at = `(?<![\\w$.])${owner}${member}`

  return [
    ...code.matchAll(new RegExp(`${at}\\s*(?:\\?\\.|\\.)\\s*(${dotted})\\b`, "g")),
    ...code.matchAll(new RegExp(`${at}\\s*\\[\\s*["'\`](${quoted})["'\`]\\s*\\]`, "g")),
  ].map((m) => m[1] ?? "")
}

export const secretsNamedIn = (code: string) =>
  new Set([
    ...ctxNamesIn(code, "secrets", "[A-Z][A-Z0-9_]*", "[A-Z][A-Z0-9_]*"),
    ...[...code.matchAll(/\bsecrets\s*(?:\?\.|\.)\s*hmac\s*\(\s*["'`]([A-Z][A-Z0-9_]*)["'`]/g)].map(
      (m) => m[1] ?? "",
    ),
  ])

export const connectionsNamedIn = (code: string) =>
  new Set(ctxNamesIn(code, "connections", "[a-z][a-z0-9_]*", "[a-z][a-z0-9-]*"))

export const functionsRunIn = (code: string) =>
  new Map(
    [
      ...code.matchAll(
        /(?<![\w$.])(?:[\w$]+\s*(?:\?\.|\.)\s*)?(call|later)\s*\(\s*["'`]([a-z0-9_-]+)["'`]/g,
      ),
    ].map((m) => [m[2] ?? "", m[1] === "later" ? "ctx.later" : "ctx.call"]),
  )

export const functionsCalledIn = (text: string) =>
  new Set([...text.matchAll(/[\w$]\s*\(\s*["'`]([a-z0-9_-]+)["'`]/g)].map((m) => m[1] ?? ""))

export const hostsFetchedIn = (code: string) =>
  new Set(
    [...code.matchAll(/\bfetch\s*\(\s*["'`](https?:\/\/[^/"'`$?#\s]+)/g)].flatMap((m) => {
      const url = m[1] ?? ""

      return URL.canParse(url) ? [new URL(url).host] : []
    }),
  )

const Held = Schema.fromJsonString(
  Schema.Struct({ value: Schema.String, hosts: Schema.Array(Schema.String) }),
)

const decodeHeld = Schema.decodeUnknownOption(Held)

export type HeldSecret = { readonly value: string; readonly hosts: ReadonlyArray<string> }

export const widened = (
  app: string,
  name: string,
  held: HeldSecret,
  now: ReadonlyArray<string>,
  origin: string,
) => {
  const added = now.filter((h) => !held.hosts.includes(h))

  if (added.length === 0) return undefined

  return `${app}'s secret ${name} was set to go only to ${held.hosts.length === 0 ? "no host (secrets.hmac only)" : held.hosts.join(", ")}, and the openbelt.json deployed since sends it to ${added.join(", ")} too, so OpenBelt won't send it until a person who knows where it may go sets it again: ${howToSet(app, name, origin)}`
}

export const tooShort = (app: string, name: string, held: HeldSecret, origin: string) =>
  held.value.length >= SECRET_LENGTH.min
    ? undefined
    : `${app}'s secret ${name} is ${held.value.length} characters, shorter than the ${SECRET_LENGTH.min} a secret must be (OpenBelt couldn't tell it from ordinary text in what a host answers), so it isn't sent: a person sets the full key again: ${howToSet(app, name, origin)}`

/** A secret that is set, and that this server's key doesn't open: said as that, never as "isn't set yet" (the key changed, as after a restore without it). */
export const unopenable = (app: string, name: string, origin: string) =>
  `${app}'s secret ${name} is set, but this server can't open it: OPENBELT_SECRETS_KEY isn't the key it was sealed with (a restore or a move without the old key). Start the server with that key, or a person sets the secret again: ${howToSet(app, name, origin)}`

export const secretValueProblem = (value: string) => {
  if (value.length < SECRET_LENGTH.min || value.length > SECRET_LENGTH.max)
    return `a secret's value is ${SECRET_LENGTH.min} to ${SECRET_LENGTH.max} characters, and this one is ${value.length}: OpenBelt puts each secret back as its placeholder wherever a host's answer has it, so one shorter would hide ordinary text. Set the whole key`

  if (value.includes("\uFFFD") || !value.isWellFormed())
    return "a secret's value holds U+FFFD (the replacement character) or half of a UTF-16 surrogate pair, which no issued key does: it was mangled on the way (bytes that weren't UTF-8, or a string cut inside a character). Copy the key again exactly as its service shows it, and set it"

  if (value.trim() !== value)
    return "a secret's value starts or ends with whitespace (a space, tab or line break), which a header drops when it's sent, so the host would get another key than the one set: set it without it"

  return undefined
}

export const unsignable = (
  app: string,
  name: string,
  held: HeldSecret,
  network: ReadonlyArray<string>,
) => {
  const beyond = network.filter((h) => !held.hosts.includes(h))

  if (beyond.length === 0) return undefined

  const all = [...held.hosts, ...beyond].map((h) => JSON.stringify(h)).join(", ")

  return `secrets.hmac: ${app}'s secret ${name} was set to go only to ${held.hosts.length === 0 ? "no host (secrets.hmac only)" : held.hosts.join(", ")}, and ${app}'s openbelt.json "network" lists ${beyond.join(", ")} too, where the code could send the signature, so OpenBelt won't sign with it. Take ${beyond.join(", ")} out of "network" and deploy; or, if ${beyond.length === 1 ? "that host" : "those hosts"} may have its signatures, a person sets it again pinned to them too, at the link set_secret({ app: "${app}", name: "${name}", hosts: [${all}] }) returns`
}

export const openSecrets = Effect.fn("Secrets.open")(function* (
  storage: DurableObjectStorage,
  sealer: Effect.Success<ReturnType<typeof sealing>>,
  owner: string,
) {
  const { sql } = storage

  yield* sql.exec(`CREATE TABLE IF NOT EXISTS secrets (
    name TEXT PRIMARY KEY, sealed TEXT NOT NULL, set_at TEXT NOT NULL, set_by TEXT NOT NULL)`)

  const bound = (name: string) => `secret:${owner}:${name}`

  type Row = { name: string; sealed: string; set_at: string; set_by: string }

  // Every function run reads the app's secrets (their names, then their values, to redact echoes): kept until a set or a removal,
  // which forget them before and after (a turn that fails after its write leaves nothing remembered).
  let known: ReadonlyArray<Row> | undefined

  const forgetRows = Effect.sync(() => {
    known = undefined
  })

  const rows = () =>
    known !== undefined
      ? Effect.succeed(known)
      : Effect.flatMap(sql.exec<Row>("SELECT name, sealed, set_at, set_by FROM secrets"), (c) =>
          Effect.map(c.toArray(), (all) => {
            known = all

            return all
          }),
        )

  const set = Effect.fnUntraced(function* (
    name: string,
    value: string,
    hosts: ReadonlyArray<string>,
    by: string,
  ) {
    const sealed = yield* sealer.seal(JSON.stringify({ value, hosts }), bound(name))
    const at = new Date().toISOString()
    const replaced = (yield* rows()).some((r) => r.name === name)

    yield* sql.exec(
      `INSERT INTO secrets (name, sealed, set_at, set_by) VALUES (?, ?, ?, ?)
         ON CONFLICT (name) DO UPDATE SET sealed = excluded.sealed, set_at = excluded.set_at, set_by = excluded.set_by`,
      name,
      sealed,
      at,
      by,
    )

    return { at, replaced }
  })

  const remove = Effect.fnUntraced(function* (name: string) {
    const had = (yield* rows()).some((r) => r.name === name)

    yield* sql.exec("DELETE FROM secrets WHERE name = ?", name)

    return had
  })

  return {
    set: (...args: Parameters<typeof set>) =>
      Effect.ensuring(Effect.andThen(forgetRows, set(...args)), forgetRows),
    remove: (name: string) => Effect.ensuring(Effect.andThen(forgetRows, remove(name)), forgetRows),
    status: Effect.fnUntraced(function* () {
      return new Map((yield* rows()).map((r) => [r.name, { at: r.set_at, by: r.set_by }] as const))
    }),
    values: Effect.fnUntraced(function* (names: Iterable<string>) {
      const wanted = new Set(names)
      const out = new Map<string, HeldSecret>()

      // Every function run asks, most for none: no read then (it was 4 statements a write, with its live queries).
      if (wanted.size === 0) return out

      for (const row of yield* rows()) {
        if (!wanted.has(row.name)) continue

        const opened = yield* sealer.open(row.sealed, bound(row.name))
        const held = opened === undefined ? undefined : decodeHeld(opened)

        if (opened !== undefined)
          out.set(
            row.name,
            held !== undefined && Option.isSome(held) ? held.value : { value: opened, hosts: [] },
          )
      }

      return out
    }),
  }
})
