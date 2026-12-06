// The base host's own object (one for the platform): what the base host needs that no one workspace can answer. Under email sign-in
// the base host is where someone without a workspace starts (base.ts): they sign in there (login.ts, its own sessions), an agent's
// MCP client registers and signs in there (oauth.ts: the clients, and the sign-ins waiting on its consent page), and the
// consent page asks which workspace. So it keeps which workspaces each email is in (each workspace sends its people as they're added, workspace.ts),
// the workspaces made there (by whom, for which work domain, so a colleague can ask to join), and how many trial workspaces each address
// started (trials.ts). And the workspace directory: the names of workspaces that were renamed (directory.ts, and workspace-names.ts).
import * as Runtime from "@openbelt/runtime"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import { PersonId, Theme, type ThemeChange, WorkspaceId } from "@openbelt/model"
import { BILLING_CONFIG } from "../../billing/index.ts"
import { loginKey, openLogin } from "../../auth/login.ts"
import { type AuthorizeRequest, openOAuth } from "../../auth/oauth.ts"
import { MAILER, sendCode } from "../../lib/mail.ts"
import {
  authorizeLink,
  emailFromProvider,
  type Endpoints,
  endpointsOf,
  type ProviderSlug,
  PROVIDERS,
} from "../../auth/oidc.ts"
import { REACH } from "../../connections/upstream.ts"
import { openApexDirectory } from "./directory.ts"
import { openApexFeedback } from "./feedback.ts"

export {
  MAX_WORKSPACE_NAMES,
  slugOf,
  workDomainOf,
  workspaceNameFor,
  workspaceNameProblem,
} from "./directory.ts"

/** The one ApexDO's name. */
export const APEX = "openbelt"

/** The person id the base host's sign-ins are kept under: the same for an email every time, unlike a workspace's (people.ts). */
const personOf = (email: string) =>
  Effect.promise(() =>
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(email.toLowerCase())),
  ).pipe(
    Effect.map((digest) =>
      Schema.decodeUnknownSync(PersonId)(`p_${new Uint8Array(digest).toHex().slice(0, 16)}`),
    ),
  )

export default class ApexDO extends Runtime.DurableObject(
  "ApexDO",
  Effect.gen(function* () {
    const state = yield* Runtime.DurableObjectState
    const secretsKey = yield* Config.Redacted("OPENBELT_SECRETS_KEY").pipe(Effect.orDie)
    const reach = yield* REACH.pipe(Effect.orDie)
    const mailer = yield* MAILER.pipe(Effect.orDie)
    const providers = yield* PROVIDERS.pipe(Effect.orDie)
    const billingConfig = yield* BILLING_CONFIG.pipe(Effect.orDie)

    // The default workspace (a host with no workspace label answers as it) exists before anyone touches it: its name is never free.
    const defaultWorkspace = yield* Config.String("OPENBELT_DEFAULT_WORKSPACE").pipe(
      Config.withDefault("acme"),
      Effect.orDie,
    )

    const accessMs =
      (yield* Config.Number("OPENBELT_OAUTH_ACCESS_TTL_SECONDS").pipe(
        Config.withDefault(30 * 86_400),
        Effect.orDie,
      )) * 1000

    return Effect.gen(function* () {
      const { sql, kv } = state.storage

      const rows = <T extends Record<string, Runtime.SqlValue>>(
        query: string,
        ...bindings: Array<Runtime.SqlValue>
      ) => Effect.flatMap(sql.exec<T>(query, ...bindings), (cursor) => cursor.toArray())

      yield* sql.exec(`CREATE TABLE IF NOT EXISTS apex_members (
        email TEXT NOT NULL, workspace TEXT NOT NULL, PRIMARY KEY (email, workspace))`)
      yield* sql.exec(`CREATE TABLE IF NOT EXISTS apex_workspaces (
        workspace TEXT PRIMARY KEY, creator TEXT NOT NULL, domain TEXT, created TEXT NOT NULL)`)
      yield* sql.exec(
        "CREATE INDEX IF NOT EXISTS apex_workspaces_domain ON apex_workspaces (domain)",
      )
      // Reports of problems or ideas (feedback_submit, CLI, and UI), from every workspace.
      yield* sql.exec(`CREATE TABLE IF NOT EXISTS feedback (
        id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, workspace TEXT NOT NULL, person TEXT NOT NULL,
        category TEXT NOT NULL, summary TEXT NOT NULL, goal TEXT NOT NULL, details TEXT NOT NULL, tool TEXT NOT NULL,
        calls TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open')`)
      yield* sql.exec("CREATE INDEX IF NOT EXISTS feedback_workspace ON feedback (workspace, at)")
      yield* sql.exec(`CREATE TABLE IF NOT EXISTS feedback_images (
        feedback_id INTEGER PRIMARY KEY, type TEXT NOT NULL, body BLOB NOT NULL)`)
      yield* sql.exec(`CREATE TABLE IF NOT EXISTS trial_starts (
        who TEXT NOT NULL, at INTEGER NOT NULL)`)
      yield* sql.exec("CREATE INDEX IF NOT EXISTS trial_starts_who ON trial_starts (who, at)")
      // Sign-in codes asked for, by the address that asked: email costs money and lands in someone's inbox.
      yield* sql.exec(`CREATE TABLE IF NOT EXISTS code_asks (
        who TEXT NOT NULL, at INTEGER NOT NULL)`)
      yield* sql.exec("CREATE INDEX IF NOT EXISTS code_asks_who ON code_asks (who, at)")
      // The workspace directory. A workspace's id is the name it was made with, and its objects are keyed by it; a rename changes only its
      // name. Every name a renamed workspace has had (its id, its old names, its current one) is in workspace_names, so nobody else takes it
      // and links to it still reach the workspace; workspace_current is its current name. A workspace never renamed has no rows: its id is its
      // name. Each process holds a copy (workspace-names.ts), re-read when DIRECTORY_VERSION says it changed.
      yield* sql.exec(`CREATE TABLE IF NOT EXISTS workspace_names (
        name TEXT PRIMARY KEY, workspace TEXT NOT NULL)`)
      yield* sql.exec(`CREATE TABLE IF NOT EXISTS workspace_current (
        workspace TEXT PRIMARY KEY, name TEXT NOT NULL)`)
      // Names a workspace was made under by a first visit (tailscale sign-in makes a workspace there), claimed here before its object is,
      // so a rename to the same name at the same moment can't leave a workspace nobody reaches.
      yield* sql.exec("CREATE TABLE IF NOT EXISTS workspace_ids (workspace TEXT PRIMARY KEY)")

      yield* sql.exec(`CREATE TABLE IF NOT EXISTS browser_workspaces (
        parent TEXT NOT NULL, workspace TEXT NOT NULL, visited INTEGER NOT NULL, PRIMARY KEY (parent, workspace))`)

      // Anyone may sign in here: it only says who they are. What they may do is each workspace's to say.
      const login = yield* openLogin(state.storage, {
        mayJoin: () => Effect.succeed(true),
        nameOf: () => Effect.succeed(null),
      })

      const oauth = yield* openOAuth(state.storage, reach, accessMs, Redacted.value(secretsKey))
      const directory = openApexDirectory(state.storage, defaultWorkspace, billingConfig.enabled)
      const feedback = openApexFeedback(state.storage)

      /** Each provider's endpoints, read on its first sign-in (oidc.ts). */
      const endpoints = new Map<ProviderSlug, Endpoints>()

      /** A provider set up here, and its endpoints (read once); null if it isn't set up or its discovery document can't be read. */
      const providerAt = Effect.fnUntraced(function* (slug: ProviderSlug) {
        const provider = providers.find((p) => p.slug === slug)

        if (provider === undefined) return null

        const known = endpoints.get(slug) ?? (yield* endpointsOf(provider))

        if (known === undefined) return null

        endpoints.set(slug, known)

        return { provider, endpoints: known }
      })

      /** At most `limit` an hour from `who`, in `table` (who, at): this one counted when it's allowed. */
      const allowWithin = Effect.fnUntraced(function* (
        table: "trial_starts" | "code_asks",
        who: string,
        limit: number,
      ) {
        const now = Date.now()

        yield* sql.exec(`DELETE FROM ${table} WHERE at <= ?`, now - 3_600_000)

        const before = yield* rows<{ at: number }>(
          `SELECT at FROM ${table} WHERE who = ? ORDER BY at`,
          who,
        )

        if (before.length >= limit)
          return {
            ok: false as const,
            retryAfter: Math.max(1, Math.ceil(((before[0]?.at ?? now) + 3_600_000 - now) / 1000)),
          }

        yield* sql.exec(`INSERT INTO ${table} (who, at) VALUES (?, ?)`, who, now)

        return { ok: true as const, retryAfter: 0 }
      })

      const workspaces = Runtime.namespaceOf<
        {
          readonly loginEndParent: (parent: string) => Effect.Effect<void>
        },
        WorkspaceId
      >("WorkspaceDO")

      const endBrowser = yield* Runtime.makeCallback(
        "browser_end",
        Effect.fn("ApexDO.endBrowser")(function* (parent: string) {
          const found = yield* rows<{ workspace: string }>(
            "SELECT workspace FROM browser_workspaces WHERE parent = ?",
            parent,
          )

          for (const row of found)
            yield* workspaces
              .getByName(Schema.decodeUnknownSync(WorkspaceId)(row.workspace))
              .loginEndParent(parent)
          yield* sql.exec("DELETE FROM browser_workspaces WHERE parent = ?", parent)
        }),
      )

      const visitBrowser = Effect.fnUntraced(function* (parent: string, workspace: WorkspaceId) {
        yield* sql.exec(
          `INSERT INTO browser_workspaces (parent, workspace, visited)
           SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM login_sessions WHERE hash = ? AND expires > ?)
           ON CONFLICT (parent, workspace) DO UPDATE SET visited = excluded.visited`,
          parent,
          workspace,
          Date.now(),
          parent,
          Date.now(),
        )
      })

      const themeOf = (email: string) => {
        const saved = kv.get(`theme:${email}`)

        return saved === undefined ? null : Schema.decodeUnknownSync(Theme)(saved)
      }

      return {
        theme: (email: string) => Effect.sync(() => themeOf(email)),

        themeSet: (email: string, change: ThemeChange) =>
          Effect.sync(() => {
            const saved = themeOf(email)
            const theme = change.action === "import" && saved !== null ? saved : change.theme
            kv.put(`theme:${email}`, theme)

            return theme
          }),

        loginStart: Effect.fn("ApexDO.loginStart")(function* (
          name: string,
          email: string,
          trace: string,
        ) {
          const logged = (line: string) => Effect.logInfo(line).pipe(Effect.annotateLogs({ trace }))

          return yield* login.start(
            email,
            (code) =>
              sendCode(mailer, email, name, code).pipe(
                Effect.annotateLogs({ trace }),
                Effect.asVoid,
              ),
            logged,
          )
        }),

        loginFinish: Effect.fn("ApexDO.loginFinish")(login.finish),

        /** A provider sign-in starting: the link to the provider, and the state this browser keeps; null without that provider (oidc.ts). */
        oidcStart: Effect.fn("ApexDO.oidcStart")(function* (p: {
          readonly provider: ProviderSlug
          readonly origin: string
          readonly next: string
          readonly attempt: string
          readonly allow: boolean
          readonly hint: string | null
        }) {
          const at = yield* providerAt(p.provider)

          if (at === null) return null

          const { state: sent, pending } = yield* login.oidcStart(p)

          const challenge = new Uint8Array(
            yield* Effect.promise(() =>
              crypto.subtle.digest("SHA-256", new TextEncoder().encode(pending.verifier)),
            ),
          ).toBase64({ alphabet: "base64url", omitPadding: true })

          return {
            state: sent,
            location: authorizeLink(at.endpoints, at.provider, {
              origin: p.origin,
              state: sent,
              nonce: pending.nonce,
              challenge,
              hint: p.hint,
            }),
          }
        }),

        /**
         * A provider sent someone back: the sign-in their browser started (its cookie's state, the same as the provider's), the code traded for
         * their verified email, and a session for it. Where they were going either way, so a refusal goes back to that sign-in page.
         */
        oidcFinish: Effect.fn("ApexDO.oidcFinish")(function* (p: {
          readonly provider: ProviderSlug
          readonly origin: string
          readonly state: string
          readonly kept: string
          readonly code: string
        }) {
          if (p.state === "" || p.state !== p.kept)
            return {
              kind: "refused" as const,
              why: "not a sign-in this browser started",
              went: null,
            }

          const taken = yield* login.oidcTake(p.state)

          if (taken === null)
            return { kind: "refused" as const, why: "used, or over 10 minutes old", went: null }

          if (taken.provider !== p.provider)
            return {
              kind: "refused" as const,
              why: `a sign-in started with ${taken.provider}, come back from ${p.provider}`,
              went: null,
            }

          const pending = { next: taken.next, attempt: taken.attempt, allow: taken.allow }

          const at = yield* providerAt(p.provider)

          if (at === null)
            return {
              kind: "refused" as const,
              why: `${p.provider} isn't set up, or its discovery document can't be read`,
              went: pending,
            }

          const said = yield* emailFromProvider(at.endpoints, at.provider, {
            origin: p.origin,
            code: p.code,
            verifier: taken.verifier,
            nonce: taken.nonce,
          })

          if (!said.ok) return { kind: "refused" as const, why: said.why, went: pending }

          if (said.picture !== null) yield* login.rememberPicture(said.email, said.picture)

          // The form named one email and the provider vouched for another (another account picked there): ask before signing that one in.
          if (taken.hint !== null && taken.hint !== said.email.toLowerCase()) {
            const ticket = yield* login.oidcOther(said.email, pending)

            return ticket === null
              ? {
                  kind: "refused" as const,
                  why: `${said.email} may not sign in here`,
                  went: pending,
                }
              : {
                  kind: "other" as const,
                  email: said.email,
                  asked: taken.hint,
                  ticket,
                  went: pending,
                }
          }

          const finished = yield* login.verified(said.email)

          return finished.kind === "wrong"
            ? {
                kind: "refused" as const,
                why: `${said.email} may not sign in here`,
                went: pending,
              }
            : {
                kind: "signed_in" as const,
                email: said.email,
                went: pending,
                session: finished.session,
                until: finished.until,
              }
        }),

        /** Continue as the email a provider vouched for, after the page asked (oidcFinish's "other"). */
        oidcOther: Effect.fn("ApexDO.oidcOther")(login.redeemOidcOther),

        loginViewer: Effect.fn("ApexDO.loginViewer")(login.viewer),

        loginSessionInfo: Effect.fn("ApexDO.loginSessionInfo")(login.sessionInfo),

        /** The account picture Google gave for `email` when they last signed in with it, or null. */
        pictureOf: Effect.fn("ApexDO.pictureOf")(login.pictureOf),

        browserActive: Effect.fn("ApexDO.browserActive")(function* (parent: string) {
          const [row] = yield* rows<{ hash: string }>(
            "SELECT hash FROM login_sessions WHERE hash = ? AND expires > ?",
            parent,
            Date.now(),
          )

          return row !== undefined
        }),

        browserVisit: Effect.fn("ApexDO.browserVisit")(function* (
          session: string,
          workspace: WorkspaceId,
        ) {
          const viewer = yield* login.viewer(session)

          if (viewer === null) return null
          const parent = yield* loginKey(session)
          yield* visitBrowser(parent, workspace)

          return parent
        }),

        browserVisitParent: Effect.fn("ApexDO.browserVisitParent")(visitBrowser),

        browserLast: Effect.fn("ApexDO.browserLast")(function* (session: string) {
          const [row] = yield* rows<{ workspace: string }>(
            "SELECT workspace FROM browser_workspaces WHERE parent = ? ORDER BY visited DESC LIMIT 1",
            yield* loginKey(session),
          )

          return row === undefined ? null : Schema.decodeUnknownSync(WorkspaceId)(row.workspace)
        }),

        browserEnd: Effect.fn("ApexDO.browserEnd")(function* (parent: string) {
          yield* state.storage.transaction(
            Effect.gen(function* () {
              yield* sql.exec("DELETE FROM login_sessions WHERE hash = ?", parent)
              yield* endBrowser.schedule(parent, { after: 0, payload: parent })
            }),
          )

          const found = yield* rows<{ workspace: string }>(
            "SELECT workspace FROM browser_workspaces WHERE parent = ?",
            parent,
          )

          return found.map((row) => Schema.decodeUnknownSync(WorkspaceId)(row.workspace))
        }),

        oauthRegister: Effect.fn("ApexDO.oauthRegister")(oauth.register),

        /** Whether an agent's sign-in link is good (its client, redirect and PKCE), before anyone is asked anything. */
        oauthCheck: Effect.fn("ApexDO.oauthCheck")(function* (
          asked: AuthorizeRequest,
          issuer: string,
        ) {
          return yield* oauth.authorize(asked, issuer, undefined)
        }),

        /** A sign-in waiting on `email`'s answer on the consent page: the handle the page's form carries. */
        oauthPend: Effect.fn("ApexDO.oauthPend")(function* (
          email: string,
          asked: AuthorizeRequest,
        ) {
          return yield* oauth.pend(yield* personOf(email), asked)
        }),

        /** The sign-in a consent page answered, once, if it was `email`'s and is under 10 minutes old. */
        oauthTake: Effect.fn("ApexDO.oauthTake")(function* (handle: string, email: string) {
          const pending = yield* oauth.take(handle)

          return pending === undefined || pending.person !== (yield* personOf(email))
            ? null
            : pending.asked
        }),

        /** A client as registered here, for the workspace a sign-in lands in to keep (oauth.ts adopt). */
        oauthClient: Effect.fn("ApexDO.oauthClient")(oauth.clientRow),

        /** Device sign-ins (`openbelt login` at the base host): started, approved and polled here; their code is a workspace's. */
        oauthDeviceStart: Effect.fn("ApexDO.oauthDeviceStart")(oauth.deviceStart),

        oauthDeviceFind: Effect.fn("ApexDO.oauthDeviceFind")(oauth.deviceFind),

        oauthDeviceDone: Effect.fn("ApexDO.oauthDeviceDone")(oauth.deviceDone),

        oauthDevicePoll: Effect.fn("ApexDO.oauthDevicePoll")(oauth.devicePoll),

        listed: directory.listed,
        setWorkspaceSummary: directory.setWorkspaceSummary,
        workspacesOf: directory.workspacesOf,

        /**
         * Whether `who` (an address) may start another trial workspace: at most `limit` an hour, counted here alone (one count for the
         * platform, whichever process answers). When not, how many seconds until the oldest of them leaves the hour.
         */
        trialAllow: Effect.fn("ApexDO.trialAllow")(function* (who: string, limit: number) {
          return yield* allowWithin("trial_starts", who, limit)
        }),

        /** Whether `who` (an address) may ask for another sign-in code, anywhere on this platform, this hour. */
        codeAllow: Effect.fn("ApexDO.codeAllow")(function* (who: string, limit: number) {
          return yield* allowWithin("code_asks", who, limit)
        }),

        workspaceDirectory: directory.workspaceDirectory,
        renameWorkspace: directory.renameWorkspace,
        firstUse: directory.firstUse,
        madeFor: directory.madeFor,
        claim: directory.claim,
        isNameAvailable: directory.isNameAvailable,
        claimPaid: directory.claimPaid,
        freeWorkspaceOf: directory.freeWorkspaceOf,
        claimTrial: directory.claimTrial,
        madeLately: directory.madeLately,

        feedbackSubmit: feedback.feedbackSubmit,
        feedbackList: feedback.feedbackList,
        feedbackImage: feedback.feedbackImage,
      }
    })
  }),
) {}
