// Browser sign-in: the base host verifies email codes; workspaces keep their own sessions, linked to that browser sign-in.
// One-time tickets carry identity between hosts, with each workspace checking access independently.
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import type { DurableObjectStorage, HoldingTurn, SqlValue } from "@openbelt/runtime"
import type { PersonId, Viewer } from "@openbelt/model"

/** How long a code works, how many wrong guesses it takes, and how soon another may be sent to the same address. */
const CODE_MS = 10 * 60_000

const CODE_TRIES = 5

const RESEND_MS = 30_000

const CODES_PER_HOUR = 10

/** A session lasts this long from signing in; every host it reached (the workspace's, each app's) ends with it. */
const LOGIN_MS = 30 * 86_400_000

/** A sign-in link an admin made works this long, once; a handoff to an app's host, a minute. */
const LINK_MS = 15 * 60_000

const HANDOFF_MS = 60_000

export const loginKey = (text: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).pipe(
    Effect.map((digest) => new Uint8Array(digest).toHex()),
  )

const secret = () =>
  crypto.getRandomValues(new Uint8Array(32)).toBase64({ alphabet: "base64url", omitPadding: true })

/** Six digits, each as likely as the next (a draw over 4,294,000,000 is drawn again). */
const sixDigits = () => {
  for (;;) {
    const [n = 0] = crypto.getRandomValues(new Uint32Array(1))

    if (n < 4_294_000_000) return String(n % 1_000_000).padStart(6, "0")
  }
}

/** Why a sign-in failed internally (logged for the funnel, never told to the browser). */
type WrongCodeReason = "missing" | "expired" | "too_many_tries" | "mismatch" | "not_allowed"

/** Any failure is "wrong" to the browser, whatever the reason (no code, expired, used up, mistyped): telling them apart says who may sign in. */
type Finished =
  | { readonly kind: "signed_in"; readonly session: string; readonly until: number }
  | { readonly kind: "wrong"; readonly reason: WrongCodeReason; readonly fixed?: boolean }

type Redeemed =
  | { readonly kind: "signed_in"; readonly session: string; readonly until: number }
  | { readonly kind: "gone" }

/** A provider sign-in under way (oidc.ts): which provider, where it goes on to, and the nonce and PKCE verifier its answer is checked with. */
type OidcPending = {
  readonly provider: string
  readonly next: string
  readonly attempt: string
  readonly allow: boolean
  readonly nonce: string
  readonly verifier: string
  /** The email in the sign-in form when Continue with <provider> was pressed: its answer for another one is asked about first. */
  readonly hint: string | null
}

type OidcRow = {
  provider: string
  next: string
  attempt: string
  allow: number
  nonce: string
  verifier: string
  hint: string | null
  expires: number
}

/** Where a sign-in goes on to once it's done. */
type Went = { readonly next: string; readonly attempt: string; readonly allow: boolean }

/** A provider sign-in started here is good for 10 minutes, once. */
const OIDC_MS = 10 * 60_000

type CodeRow = {
  hash: string
  expires: number
  tries: number
  sent: number
  window: number
  in_window: number
}

/** A removed person's sessions end at once (invited again, they sign in again). */
export const endSessionsOf = (storage: DurableObjectStorage, person: PersonId) =>
  storage.sql.exec(
    "DELETE FROM login_sessions WHERE email = (SELECT email FROM people WHERE id = ?)",
    person,
  )

/**
 * Who may sign in with an email code at all (OPENBELT_SIGNIN_ALLOW): addresses and @domains, separated by commas or spaces
 * ("ada@acme.com, @acme.com"). Unset or empty, anyone may, as joining allows. A private instance or a soft launch lists its few people; the
 * rest are told what anyone is told and sent nothing.
 */
const SIGNIN_ALLOW = Config.String("OPENBELT_SIGNIN_ALLOW").pipe(
  Config.withDefault(""),
  Config.map((given) =>
    given
      .split(/[\s,]+/)
      .map((entry) => entry.trim().toLowerCase())
      .filter((entry) => entry !== ""),
  ),
)

/**
 * Fixed 6-digit codes for non-interactive review accounts (OPENBELT_SIGNIN_FIXED): "email:123456" entries
 * separated by commas or spaces. Unset or empty in normal operation; when set, those addresses accept their
 * configured code without sending email.
 */
const SIGNIN_FIXED = Config.String("OPENBELT_SIGNIN_FIXED").pipe(
  Config.withDefault(""),
  Config.map((given) => {
    const map = new Map<string, string>()

    for (const entry of given.split(/[\s,]+/)) {
      const at = entry.lastIndexOf(":")

      if (at <= 0) continue

      const address = entry.slice(0, at).trim().toLowerCase()
      const code = entry.slice(at + 1).trim()

      if (address !== "" && /^\d{6}$/.test(code)) map.set(address, code)
    }

    return map
  }),
)

/** Whether `email` is on the list (an exact address, or one at a listed @domain); an empty list allows everyone. */
const allowedBy = (list: ReadonlyArray<string>, email: string) => {
  const address = email.toLowerCase()

  return (
    list.length === 0 ||
    list.some((entry) => (entry.startsWith("@") ? address.endsWith(entry) : address === entry))
  )
}

export const openLogin = Effect.fn("Login.open")(function* (
  storage: DurableObjectStorage,
  people: {
    /** Whether `email` may get a code here: a member, someone invited, or anyone not removed when joining is open. */
    readonly mayJoin: (email: string) => Effect.Effect<boolean, never, HoldingTurn>
    readonly nameOf: (email: string) => Effect.Effect<string | null, never, HoldingTurn>
    /** Where their picture is shown from: a workspace's people say, the base host has none to say. */
    readonly avatarOf?: (email: string) => Effect.Effect<string | null, never, HoldingTurn>
  },
) {
  const { sql } = storage
  const allow = yield* SIGNIN_ALLOW.pipe(Effect.orDie)
  const fixed = yield* SIGNIN_FIXED.pipe(Effect.orDie)

  const rows = <T extends Record<string, SqlValue>>(query: string, ...bindings: Array<SqlValue>) =>
    Effect.flatMap(sql.exec<T>(query, ...bindings), (cursor) => cursor.toArray())

  yield* sql.exec(`CREATE TABLE IF NOT EXISTS login_codes (
    email TEXT PRIMARY KEY, hash TEXT NOT NULL, expires INTEGER NOT NULL, tries INTEGER NOT NULL,
    sent INTEGER NOT NULL, window INTEGER NOT NULL, in_window INTEGER NOT NULL)`)
  yield* sql.exec(`CREATE TABLE IF NOT EXISTS login_sessions (
    hash TEXT PRIMARY KEY, email TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL)`)
  yield* sql.exec("CREATE INDEX IF NOT EXISTS login_sessions_email ON login_sessions (email)")
  yield* sql.exec(`CREATE TABLE IF NOT EXISTS login_tickets (
    hash TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('link', 'handoff')),
    email TEXT NOT NULL, session TEXT, host TEXT, attempt TEXT, expires INTEGER NOT NULL)`)

  const ticketCols = new Set(
    (yield* rows<{ name: string }>("PRAGMA table_info(login_tickets)")).map((c) => c.name),
  )

  if (!ticketCols.has("auth_at"))
    yield* sql.exec("ALTER TABLE login_tickets ADD COLUMN auth_at INTEGER")

  // The account picture Google last gave for an email (oidc.ts): each workspace they reach keeps a copy as their avatar.
  yield* sql.exec(`CREATE TABLE IF NOT EXISTS login_pictures (
    email TEXT PRIMARY KEY, url TEXT NOT NULL, at INTEGER NOT NULL)`)

  yield* sql.exec(`CREATE TABLE IF NOT EXISTS login_parents (
    hash TEXT PRIMARY KEY, parent TEXT NOT NULL)`)

  // Google's sign-ins became any provider's (oidc.ts): what was under way then is 10 minutes old by now.
  yield* sql.exec("DROP TABLE IF EXISTS login_google")
  yield* sql.exec("DROP TABLE IF EXISTS login_google_others")

  yield* sql.exec(`CREATE TABLE IF NOT EXISTS login_oidc (
    hash TEXT PRIMARY KEY, provider TEXT NOT NULL, next TEXT NOT NULL, attempt TEXT NOT NULL, allow INTEGER NOT NULL,
    nonce TEXT NOT NULL, verifier TEXT NOT NULL, hint TEXT, expires INTEGER NOT NULL)`)

  // The provider vouched for another email than the form's: the sign-in waits here for a yes (Continue as ...), once, while it's good.
  yield* sql.exec(`CREATE TABLE IF NOT EXISTS login_oidc_others (
    hash TEXT PRIMARY KEY, email TEXT NOT NULL, next TEXT NOT NULL, attempt TEXT NOT NULL, allow INTEGER NOT NULL,
    expires INTEGER NOT NULL)`)

  const sweep = (now: number) =>
    Effect.all([
      sql.exec("DELETE FROM login_oidc WHERE expires < ?", now),
      sql.exec("DELETE FROM login_oidc_others WHERE expires < ?", now),
      sql.exec("DELETE FROM login_codes WHERE expires < ? AND window < ?", now, now - 3_600_000),
      sql.exec("DELETE FROM login_sessions WHERE expires < ?", now),
      sql.exec("DELETE FROM login_tickets WHERE expires < ?", now),
      sql.exec("DELETE FROM login_parents WHERE hash NOT IN (SELECT hash FROM login_sessions)"),
    ])

  const startSession = Effect.fnUntraced(function* (email: string, now: number, created = now) {
    const session = secret()

    yield* sql.exec(
      "INSERT INTO login_sessions (hash, email, created, expires) VALUES (?, ?, ?, ?)",
      yield* loginKey(session),
      email,
      created,
      now + LOGIN_MS,
    )

    return { kind: "signed_in" as const, session, until: now + LOGIN_MS }
  })

  return {
    /**
     * A code for `email`, given to `send`. Whoever can't sign in here, or asked again too soon, gets nothing, and the page says the
     * same as for anyone (so it doesn't tell who is a member); the log says why (`why`).
     */
    start: Effect.fnUntraced(function* (
      email: string,
      send: (code: string) => Effect.Effect<void>,
      why: (note: string) => Effect.Effect<void>,
    ) {
      const now = Date.now()

      yield* sweep(now)

      if (!allowedBy(allow, email)) {
        yield* why(`sign-in: no code sent to ${email}: OPENBELT_SIGNIN_ALLOW doesn't list it`)

        return { fixed: false }
      }

      if (!(yield* people.mayJoin(email))) {
        yield* why(
          `sign-in: no code sent to ${email}: they can't sign in here (not invited, or removed)`,
        )

        return { fixed: false }
      }

      if (fixed.has(email.toLowerCase())) {
        yield* why(`sign-in: fixed code active for ${email}; skipping email send`)

        return { fixed: true }
      }

      const [had] = yield* rows<CodeRow>("SELECT * FROM login_codes WHERE email = ?", email)

      if (had !== undefined && now - had.sent < RESEND_MS) {
        yield* why(
          `sign-in: no new code sent to ${email}: one went ${Math.round((now - had.sent) / 1000)} s ago, and it still works`,
        )

        return { fixed: false }
      }

      const fresh = had === undefined || now - had.window > 3_600_000
      const inWindow = fresh ? 1 : had.in_window + 1

      if (inWindow > CODES_PER_HOUR) {
        yield* why(`sign-in: no new code sent to ${email}: ${CODES_PER_HOUR} went in the last hour`)

        return { fixed: false }
      }

      const code = sixDigits()

      yield* sql.exec(
        `INSERT INTO login_codes (email, hash, expires, tries, sent, window, in_window) VALUES (?, ?, ?, 0, ?, ?, ?)
         ON CONFLICT (email) DO UPDATE SET hash = excluded.hash, expires = excluded.expires, tries = 0, sent = excluded.sent,
           window = excluded.window, in_window = excluded.in_window`,
        email,
        yield* loginKey(`${email}:${code}`),
        now + CODE_MS,
        now,
        fresh ? now : had.window,
        inWindow,
      )

      yield* send(code)

      return { fixed: false }
    }),

    /** The code typed for `email`: a session when it's the one sent and still good; each wrong one uses up a try. */
    finish: Effect.fnUntraced(function* (email: string, code: string) {
      const now = Date.now()
      const fixedCode = fixed.get(email.toLowerCase())

      if (fixedCode !== undefined && allowedBy(allow, email) && (yield* people.mayJoin(email))) {
        const givenHash = yield* loginKey(`${email.toLowerCase()}:${code.replaceAll(/\s/g, "")}`)
        const fixedHash = yield* loginKey(`${email.toLowerCase()}:${fixedCode}`)

        if (givenHash === fixedHash) return yield* startSession(email, now)

        return { kind: "wrong", reason: "mismatch", fixed: true } satisfies Finished
      }

      const [row] = yield* rows<CodeRow>("SELECT * FROM login_codes WHERE email = ?", email)

      if (row === undefined) return { kind: "wrong", reason: "missing" } satisfies Finished

      if (row.expires < now) return { kind: "wrong", reason: "expired" } satisfies Finished

      if (row.tries >= CODE_TRIES)
        return { kind: "wrong", reason: "too_many_tries" } satisfies Finished

      if ((yield* loginKey(`${email}:${code.replaceAll(/\s/g, "")}`)) !== row.hash) {
        yield* sql.exec("UPDATE login_codes SET tries = tries + 1 WHERE email = ?", email)

        return { kind: "wrong", reason: "mismatch" } satisfies Finished
      }

      yield* sql.exec(
        "UPDATE login_codes SET expires = 0, tries = ? WHERE email = ?",
        CODE_TRIES,
        email,
      )

      return yield* startSession(email, now)
    }),

    /** A provider sign-in starting: the state the provider is sent (and the browser keeps), with the nonce and verifier it is checked with. */
    oidcStart: Effect.fnUntraced(function* (p: {
      readonly provider: string
      readonly next: string
      readonly attempt: string
      readonly allow: boolean
      readonly hint: string | null
    }) {
      const now = Date.now()
      const state = secret()

      const pending: OidcPending = {
        provider: p.provider,
        next: p.next,
        attempt: p.attempt,
        allow: p.allow,
        hint: p.hint,
        nonce: secret(),
        verifier: secret(),
      }

      yield* sweep(now)
      yield* sql.exec(
        "INSERT INTO login_oidc (hash, provider, next, attempt, allow, nonce, verifier, hint, expires) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        yield* loginKey(state),
        pending.provider,
        pending.next,
        pending.attempt,
        pending.allow ? 1 : 0,
        pending.nonce,
        pending.verifier,
        pending.hint,
        now + OIDC_MS,
      )

      return { state, pending }
    }),

    /** The provider sign-in `state` names, once, while it's good. */
    oidcTake: Effect.fnUntraced(function* (state: string) {
      const hash = yield* loginKey(state)
      const [row] = yield* rows<OidcRow>("SELECT * FROM login_oidc WHERE hash = ?", hash)

      yield* sql.exec("DELETE FROM login_oidc WHERE hash = ?", hash)

      return row === undefined || row.expires < Date.now()
        ? null
        : ({
            provider: row.provider,
            next: row.next,
            attempt: row.attempt,
            allow: row.allow === 1,
            nonce: row.nonce,
            verifier: row.verifier,
            hint: row.hint,
          } satisfies OidcPending)
    }),

    /**
     * The provider vouched for `email`, not the form's: a ticket the page that asks "continue as `email`?" carries, if they may sign in here
     * at all (the same rules as a code); null if they may not.
     */
    oidcOther: Effect.fnUntraced(function* (email: string, went: Went) {
      if (!allowedBy(allow, email) || !(yield* people.mayJoin(email))) return null

      const now = Date.now()
      const ticket = secret()

      yield* sweep(now)
      yield* sql.exec(
        "INSERT INTO login_oidc_others (hash, email, next, attempt, allow, expires) VALUES (?, ?, ?, ?, ?, ?)",
        yield* loginKey(ticket),
        email,
        went.next,
        went.attempt,
        went.allow ? 1 : 0,
        now + OIDC_MS,
      )

      return ticket
    }),

    /** Continue as the email the provider vouched for: a session for it, once, while the ticket is good. */
    redeemOidcOther: Effect.fnUntraced(function* (ticket: string) {
      const now = Date.now()

      const [row] = yield* rows<{ email: string; next: string; attempt: string; allow: number }>(
        "DELETE FROM login_oidc_others WHERE hash = ? AND expires > ? RETURNING email, next, attempt, allow",
        yield* loginKey(ticket),
        now,
      )

      if (row === undefined || !allowedBy(allow, row.email) || !(yield* people.mayJoin(row.email)))
        return { kind: "gone" } as const

      const went: Went = { next: row.next, attempt: row.attempt, allow: row.allow === 1 }
      const started = yield* startSession(row.email, now)

      return { ...started, email: row.email, went }
    }),

    /** Someone a provider vouched for: a session, if they may sign in here at all (the same rules as a code). */
    verified: Effect.fnUntraced(function* (email: string) {
      if (!allowedBy(allow, email) || !(yield* people.mayJoin(email)))
        return { kind: "wrong", reason: "not_allowed" } satisfies Finished

      return yield* startSession(email, Date.now())
    }),

    /** Who a session is, while it lasts: their name as the workspace knows it. */
    viewer: Effect.fnUntraced(function* (session: string) {
      const [row] = yield* rows<{ email: string }>(
        "SELECT email FROM login_sessions WHERE hash = ? AND expires > ?",
        yield* loginKey(session),
        Date.now(),
      )

      if (row === undefined) return null

      const name = yield* people.nameOf(row.email)

      const viewer: Viewer = {
        email: row.email,
        name: name === null || name === "" ? (row.email.split("@")[0] ?? row.email) : name,
      }

      return people.avatarOf === undefined
        ? viewer
        : { ...viewer, avatar: yield* people.avatarOf(row.email) }
    }),

    /** Session metadata (email + creation timestamp) for fresh-auth browser consent checks. */
    sessionInfo: Effect.fnUntraced(function* (session: string) {
      const [row] = yield* rows<{ email: string; created: number; expires: number }>(
        "SELECT email, created, expires FROM login_sessions WHERE hash = ? AND expires > ?",
        yield* loginKey(session),
        Date.now(),
      )

      return row ?? null
    }),

    rememberPicture: Effect.fnUntraced(function* (email: string, url: string) {
      yield* sql.exec(
        `INSERT INTO login_pictures (email, url, at) VALUES (?, ?, ?)
         ON CONFLICT (email) DO UPDATE SET url = excluded.url, at = excluded.at`,
        email.toLowerCase(),
        url,
        Date.now(),
      )
    }),

    pictureOf: Effect.fnUntraced(function* (email: string) {
      const [row] = yield* rows<{ url: string }>(
        "SELECT url FROM login_pictures WHERE email = ?",
        email.toLowerCase(),
      )

      return row?.url ?? null
    }),

    parent: Effect.fnUntraced(function* (session: string) {
      const [row] = yield* rows<{ parent: string }>(
        "SELECT parent FROM login_parents WHERE hash = ?",
        yield* loginKey(session),
      )

      return row?.parent ?? null
    }),

    endParent: Effect.fnUntraced(function* (parent: string) {
      const ended = yield* rows<{ email: string }>(
        "DELETE FROM login_sessions WHERE hash IN (SELECT hash FROM login_parents WHERE parent = ?) RETURNING email",
        parent,
      )

      return [...new Set(ended.map((row) => row.email))]
    }),

    /** Ends a session, and with it every host it reached. */
    signOut: Effect.fnUntraced(function* (session: string) {
      yield* sql.exec("DELETE FROM login_tickets WHERE session = ?", session)

      const [row] = yield* rows<{ email: string }>(
        "DELETE FROM login_sessions WHERE hash = ? RETURNING email",
        yield* loginKey(session),
      )

      return row?.email ?? null
    }),

    /** A one-time link that signs `email` in, for an admin to hand someone (no email service needed). */
    link: Effect.fnUntraced(function* (email: string) {
      const now = Date.now()
      const ticket = secret()

      yield* sweep(now)
      yield* sql.exec(
        "INSERT INTO login_tickets (hash, kind, email, session, host, expires) VALUES (?, 'link', ?, NULL, NULL, ?)",
        yield* loginKey(ticket),
        email,
        now + LINK_MS,
      )

      return { ticket, until: now + LINK_MS }
    }),

    /** Who a link is for, without using it up (the page that asks "sign in as ...?"). */
    linkFor: Effect.fnUntraced(function* (ticket: string) {
      const [row] = yield* rows<{ email: string }>(
        "SELECT email FROM login_tickets WHERE hash = ? AND kind = 'link' AND attempt IS NULL AND expires > ?",
        yield* loginKey(ticket),
        Date.now(),
      )

      return row?.email ?? null
    }),

    /** A session for `email` that the caller vouched for: a server's claim link (claims.ts). */
    sessionFor: (email: string) => startSession(email, Date.now()),

    /** A link used: a session for whoever it names, once. */
    redeemLink: Effect.fnUntraced(function* (ticket: string) {
      const now = Date.now()

      const [row] = yield* rows<{ email: string }>(
        "DELETE FROM login_tickets WHERE hash = ? AND kind = 'link' AND attempt IS NULL AND expires > ? RETURNING email",
        yield* loginKey(ticket),
        now,
      )

      if (row === undefined) return { kind: "gone" } satisfies Redeemed

      if (!(yield* people.mayJoin(row.email))) return { kind: "gone" } satisfies Redeemed

      return yield* startSession(row.email, now)
    }),

    /**
     * A ticket that signs `email` in on `host` (the workspace's), carried from the base host where they signed in: good for a minute and
     * once, only in the browser that started there (`attempt`, the nonce this workspace's host gave it), and only for someone who may
     * sign in here. It's a link (kind 'link') bound to the browser, which an admin's link never is.
     */
    carry: Effect.fnUntraced(function* (
      email: string,
      host: string,
      attempt: string,
      parent: string,
      authenticatedAt?: number,
    ) {
      if (attempt === "" || !(yield* people.mayJoin(email))) return null

      const now = Date.now()
      const ticket = secret()

      yield* sweep(now)
      yield* sql.exec(
        "INSERT INTO login_tickets (hash, kind, email, session, host, attempt, expires, auth_at) VALUES (?, 'link', ?, ?, ?, ?, ?, ?)",
        yield* loginKey(ticket),
        email,
        parent,
        host,
        yield* loginKey(attempt),
        now + HANDOFF_MS,
        authenticatedAt ?? 0,
      )

      return ticket
    }),

    /** A carried sign-in arrived at `host`: a session for whoever it names, if it was made for that host and this browser, once. */
    redeemCarry: Effect.fnUntraced(function* (ticket: string, host: string, attempt: string) {
      const now = Date.now()

      const [row] = yield* rows<{
        email: string
        session: string | null
        auth_at: number | null
      }>(
        "DELETE FROM login_tickets WHERE hash = ? AND kind = 'link' AND host = ? AND attempt = ? AND expires > ? RETURNING email, session, auth_at",
        yield* loginKey(ticket),
        host,
        yield* loginKey(attempt),
        now,
      )

      if (row === undefined || row.session === null || !(yield* people.mayJoin(row.email)))
        return { kind: "gone" } satisfies Redeemed

      const started = yield* startSession(row.email, now, row.auth_at ?? 0)
      yield* sql.exec(
        "INSERT INTO login_parents (hash, parent) VALUES (?, ?)",
        yield* loginKey(started.session),
        row.session,
      )

      return started
    }),

    /**
     * A ticket that carries `session` to `host` (an app's), good for a minute and once, and only in the browser that started there
     * (`attempt`, the nonce that host gave it): a ticket someone made for their own session can't sign another person in.
     */
    handoff: Effect.fnUntraced(function* (session: string, host: string, attempt: string) {
      const now = Date.now()

      const [row] = yield* rows<{ email: string }>(
        "SELECT email FROM login_sessions WHERE hash = ? AND expires > ?",
        yield* loginKey(session),
        now,
      )

      if (row === undefined) return null

      const ticket = secret()

      yield* sql.exec(
        "INSERT INTO login_tickets (hash, kind, email, session, host, attempt, expires) VALUES (?, 'handoff', ?, ?, ?, ?, ?)",
        yield* loginKey(ticket),
        row.email,
        session,
        host,
        yield* loginKey(attempt),
        now + HANDOFF_MS,
      )

      return ticket
    }),

    /** A handoff arrived at `host`: the session it carries, if it was made for that host and this browser, and not used yet. */
    redeemHandoff: Effect.fnUntraced(function* (ticket: string, host: string, attempt: string) {
      const now = Date.now()

      const [row] = yield* rows<{ session: string }>(
        "DELETE FROM login_tickets WHERE hash = ? AND kind = 'handoff' AND host = ? AND attempt = ? AND expires > ? RETURNING session",
        yield* loginKey(ticket),
        host,
        yield* loginKey(attempt),
        now,
      )

      if (row === undefined) return { kind: "gone" } satisfies Redeemed

      const [live] = yield* rows<{ expires: number }>(
        "SELECT expires FROM login_sessions WHERE hash = ? AND expires > ?",
        yield* loginKey(row.session),
        now,
      )

      return live === undefined
        ? ({ kind: "gone" } satisfies Redeemed)
        : ({ kind: "signed_in", session: row.session, until: live.expires } satisfies Redeemed)
    }),

    /** A one-time ticket (60 s) letting OpenBelt Desktop on `device` start its own session on `host`. */
    desktopConnect: Effect.fnUntraced(function* (
      email: string,
      host: string,
      device: string,
      authenticatedAt?: number,
    ) {
      if (device === "" || !(yield* people.mayJoin(email))) return null

      const now = Date.now()
      const ticket = secret()

      yield* sweep(now)
      yield* sql.exec(
        "INSERT INTO login_tickets (hash, kind, email, session, host, attempt, expires, auth_at) VALUES (?, 'link', ?, NULL, ?, ?, ?, ?)",
        yield* loginKey(ticket),
        email,
        host,
        yield* loginKey(`desktop:${device}`),
        now + HANDOFF_MS,
        authenticatedAt ?? 0,
      )

      return ticket
    }),

    /** OpenBelt Desktop redeeming a connect ticket for `device` on `host`: starts a 30-day desktop session once. */
    redeemDesktopConnect: Effect.fnUntraced(function* (
      ticket: string,
      host: string,
      device: string,
    ) {
      if (ticket === "" || device === "") return { kind: "gone" } satisfies Redeemed

      const now = Date.now()

      const [row] = yield* rows<{ email: string; auth_at: number | null }>(
        "DELETE FROM login_tickets WHERE hash = ? AND kind = 'link' AND session IS NULL AND host = ? AND attempt = ? AND expires > ? RETURNING email, auth_at",
        yield* loginKey(ticket),
        host,
        yield* loginKey(`desktop:${device}`),
        now,
      )

      if (row === undefined || !(yield* people.mayJoin(row.email)))
        return { kind: "gone" } satisfies Redeemed

      return yield* startSession(row.email, now, row.auth_at ?? 0)
    }),

    /** Start a short-lived workspace session bound to an OAuth grant parent (redeeming a single-use headless app ticket). */
    startSessionFor: Effect.fnUntraced(function* (email: string, parent: string, ttlMs: number) {
      const now = Date.now()

      yield* sweep(now)

      if (!allowedBy(allow, email) || !(yield* people.mayJoin(email)))
        return { kind: "gone" } satisfies Redeemed

      const session = secret()
      const hash = yield* loginKey(session)
      const until = now + ttlMs

      yield* sql.exec(
        "INSERT INTO login_sessions (hash, email, created, expires) VALUES (?, ?, ?, ?)",
        hash,
        email,
        0,
        until,
      )
      yield* sql.exec("INSERT INTO login_parents (hash, parent) VALUES (?, ?)", hash, parent)

      return { kind: "signed_in" as const, session, until }
    }),
  }
})
