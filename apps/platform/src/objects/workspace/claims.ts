// A new server's claim link (openbelt server up; docs/running.md "One command on a server"): the operator's POST /_ops/claims makes the
// workspace claimable while it has no admin, and the first person to open the link and type an email becomes its admin, signed in. The
// link is the proof, so no email code is needed: a new server has no mail service yet. One code at a time (a new one replaces the old),
// used once, good for OPENBELT_CLAIM_TTL_SECONDS. Not a trial (trials.ts): it starts no workspace and works with trials off.
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { Refused } from "@openbelt/model"
import type { DurableObjectStorage, HoldingTurn } from "@openbelt/runtime"

/** How long a claim link works (an hour). */
const CLAIM_TTL_SECONDS = Config.Int("OPENBELT_CLAIM_TTL_SECONDS").pipe(Config.withDefault(3600))

const OwnerClaim = Schema.Struct({
  /** The code's hash: the code itself is only in the link. */
  code: Schema.String,
  expires: Schema.String,
  used: Schema.NullOr(Schema.Struct({ email: Schema.String, at: Schema.String })),
})

const decodeClaim = Schema.decodeUnknownOption(OwnerClaim)

const KEY = "owner_claim"

const sha256 = (text: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).pipe(
    Effect.map((digest) => new Uint8Array(digest).toHex()),
  )

export const openClaims = Effect.fnUntraced(function* (
  storage: DurableObjectStorage,
  people: {
    readonly admins: () => Effect.Effect<ReadonlyArray<string>, never, HoldingTurn>
    readonly makeAdmin: (email: string) => Effect.Effect<unknown, Refused, HoldingTurn>
  },
  login: {
    readonly sessionFor: (
      email: string,
    ) => Effect.Effect<{ readonly session: string; readonly until: number }, never, HoldingTurn>
  },
) {
  const ttl = yield* CLAIM_TTL_SECONDS.pipe(Effect.orDie)
  const { kv } = storage

  const read = () => Option.getOrNull(decodeClaim(kv.get(KEY)))

  return {
    /** A new claim code (the one before stops working), or "taken" when the workspace has an admin already. */
    make: Effect.fnUntraced(function* () {
      if ((yield* people.admins()).length > 0) return { kind: "taken" as const }

      const code = crypto.getRandomValues(new Uint8Array(16)).toHex()
      const expires = new Date(Date.now() + ttl * 1000).toISOString()

      kv.put(KEY, {
        code: yield* sha256(code),
        expires,
        used: null,
      } satisfies typeof OwnerClaim.Encoded)

      return { kind: "made" as const, code, expires }
    }),

    /** Whether `code` is a link someone may still use: the page asks for an email only then. */
    usable: Effect.fnUntraced(function* (code: string) {
      const claim = read()

      if (claim === null || (yield* sha256(code)) !== claim.code) return "wrong" as const

      if (claim.used !== null || (yield* people.admins()).length > 0) return "used" as const

      return claim.expires <= new Date().toISOString() ? ("expired" as const) : ("open" as const)
    }),

    /** `email` claims the workspace with the code: its admin, and a session for them. */
    redeem: Effect.fnUntraced(function* (code: string, email: string) {
      const claim = read()

      if (claim === null || (yield* sha256(code)) !== claim.code) return { kind: "wrong" as const }

      if (claim.used !== null || (yield* people.admins()).length > 0)
        return { kind: "used" as const }

      if (claim.expires <= new Date().toISOString()) return { kind: "expired" as const }

      const signedIn = yield* storage.transaction(
        Effect.gen(function* () {
          yield* people.makeAdmin(email)

          kv.put(KEY, {
            ...claim,
            used: { email, at: new Date().toISOString() },
          } satisfies typeof OwnerClaim.Encoded)

          return yield* login.sessionFor(email)
        }),
      )

      return { kind: "claimed" as const, session: signedIn.session, until: signedIn.until }
    }),
  }
})
