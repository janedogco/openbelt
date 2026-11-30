import * as Effect from "effect/Effect"
import type { Plan, StripeEventPayload } from "../../billing/index.ts"
import {
  type AgentApps,
  DEFAULT_LEVEL,
  type Held,
  newMemberOf,
  type PersonId,
  type Viewer,
  type ViewingAs,
  type WorkspaceName,
} from "@openbelt/model"
import { reaches, standingOf } from "../../auth/door.ts"
import {
  APP_OPEN_SCOPE,
  type AuthorizeRequest,
  type ClientRow,
  SCOPE,
  scopesOf,
} from "../../auth/oauth.ts"
import type { HeadlessTicketKind } from "../../auth/headless-tickets.ts"
import { refusalOf } from "../../people/index.ts"
import type { WorkspaceBase } from "./context.ts"

const HEADLESS_APP_SESSION_MS = 60 * 60_000

const GRANT_PARENT_PREFIX = "grant:"

export const openWorkspaceAuthOAuth = (base: WorkspaceBase) => {
  const {
    state,
    apex,
    billing,
    oauth,
    people,
    login,
    headlessTickets,
    standable,
    joinAsks,
    agentAppCounts,
  } = base

  const oauthPerson = Effect.fnUntraced(function* (
    workspace: WorkspaceName,
    viewer: Viewer | null,
    client: string,
  ) {
    const admission = yield* people.admit(viewer)

    if (admission.kind !== "member")
      return {
        kind: "refused" as const,
        message:
          refusalOf(workspace, admission) ??
          `nobody is signed in here (the front door, Tailscale, didn't say who you are), so there's nobody for ${client} to act as. Open this link from a device signed in to ${workspace}.`,
      }

    return { kind: "person" as const, person: admission.person }
  })

  /** Who signs the agent in; a refusal of a device sign-in also ends it, so the terminal waiting on it says why. */
  const agentPerson = (
    workspace: WorkspaceName,
    viewer: Viewer | null,
    asked: AuthorizeRequest,
    checked: { readonly client: { readonly name: string }; readonly userCode: string | null },
  ) =>
    oauthPerson(workspace, viewer, checked.client.name).pipe(
      Effect.tap((who) =>
        who.kind === "refused" && checked.userCode !== null
          ? oauth.deviceDone(asked.state ?? "", { refused: who.message })
          : Effect.void,
      ),
    )

  const allowAgent = Effect.fnUntraced(function* (
    asked: AuthorizeRequest,
    issuer: string,
    person: { readonly id: PersonId; readonly email: string },
    checked: {
      readonly client: { readonly id: string; readonly name: string }
      readonly userCode: string | null
    },
    how: string,
    deviceElsewhere?: string,
    chosen?: Held,
  ) {
    const done = yield* oauth.authorize(asked, issuer, person.id, deviceElsewhere, chosen)

    if (done.kind === "consent") return yield* Effect.die("oauth: allowed, but no code made")

    yield* Effect.logInfo(
      `oauth: ${person.email} ${how}: ${checked.client.name} (${checked.client.id}) back to ${asked.redirectUri}`,
    )

    return done
  })

  /** View as: the person `email` for the admin `by`; null for anyone but an admin, or nobody here. */
  const viewingAs = Effect.fn("WorkspaceDO.viewingAs")(function* (by: Viewer, email: string) {
    const seen = yield* people.admit({ email, name: "", viewedBy: by.email })

    if (seen.kind !== "member") return null

    const of = newMemberOf(seen.person.email)

    if (of === undefined)
      return {
        kind: "person",
        email: seen.person.email,
        name: seen.person.name,
      } satisfies ViewingAs

    return {
      kind: "new_member",
      email: seen.person.email,
      name: seen.person.name,
      group: of.group,
      groups: yield* people.groups(),
    } satisfies ViewingAs
  })

  /** Whom the admin `by` may View as: everyone else here with their groups, and the groups (each a new member of it); null for anyone but an admin. */
  const viewAsPeople = Effect.fn("WorkspaceDO.viewAsPeople")(function* (by: Viewer) {
    const admission = yield* people.admit(by)

    if (admission.kind !== "member" || admission.person.role !== "admin") return null

    return {
      people: (yield* people.active(5000))
        .filter((p) => p.email !== by.email)
        .map((p) => ({ email: p.email, name: p.name, groups: p.groups })),
      groups: yield* people.groups(),
    }
  })

  /**
   * Whom the admin `by` may add to `group`: the first 20 active people whose name or email holds `q`, those already in it
   * marked, and how many match in all; null for anyone but an admin.
   */
  const groupCandidates = Effect.fn("WorkspaceDO.groupCandidates")(function* (
    by: Viewer,
    group: string,
    q: string,
  ) {
    const admission = yield* people.admit(by)

    if (admission.kind !== "member" || admission.person.role !== "admin") return null

    const found = yield* people.search(q, 20, null)

    return {
      people: found.people.map((p) => ({
        email: p.email,
        name: p.name,
        in: p.groups.includes(group),
      })),
      matching: found.matching,
    }
  })

  /**
   * A group's people for its page, as the admin `by` sees them: the first `shown` whose name or email holds `q`, with
   * their pictures, and how many match; null for anyone but an admin.
   */
  const groupMembers = Effect.fn("WorkspaceDO.groupMembers")(function* (
    by: Viewer,
    group: string,
    q: string,
    shown: number,
  ) {
    const admission = yield* people.admit(by)

    if (admission.kind !== "member" || admission.person.role !== "admin") return null

    const found = yield* people.search(q, shown, group)
    const avatars = yield* people.avatarsAll()

    return {
      people: found.people.map((p) => ({ ...p, avatar: avatars[p.id] ?? null })),
      matching: found.matching,
    }
  })

  const loginViewer = Effect.fn("WorkspaceDO.loginViewer")(function* (session: string) {
    const parent = yield* login.parent(session)

    if (parent !== null) {
      if (parent.startsWith(GRANT_PARENT_PREFIX)) {
        if (!(yield* oauth.isGrantFull(parent.slice(GRANT_PARENT_PREFIX.length)))) return null
      } else if (!(yield* apex.browserActive(parent))) {
        return null
      }
    }

    return yield* login.viewer(session)
  })

  const loginEndParent = Effect.fn("WorkspaceDO.loginEndParent")(function* (parent: string) {
    for (const email of yield* login.endParent(parent))
      yield* people.closePages(email, "they signed out")
  })

  const loginSignOut = Effect.fn("WorkspaceDO.loginSignOut")(function* (session: string) {
    const email = yield* login.signOut(session)

    if (email !== null) yield* people.closePages(email, "they signed out")

    return email
  })

  const oauthAuthorize = Effect.fn("WorkspaceDO.oauthAuthorize")(function* (
    workspace: WorkspaceName,
    asked: AuthorizeRequest,
    issuer: string,
    viewer: Viewer | null,
    navigated: boolean,
  ) {
    const checked = yield* oauth.authorize(asked, issuer, undefined)

    if (checked.kind !== "consent") return checked

    const who = yield* agentPerson(workspace, viewer, asked, checked)

    if (who.kind === "refused") return who

    const person = who.person

    // Only plain MCP sign-ins may reuse a remembered consent; device sign-ins and extended scopes always ask.
    if (
      navigated &&
      checked.userCode === null &&
      checked.scope === SCOPE &&
      (yield* oauth.remembered(person.id, checked.client.id, asked.redirectUri))
    )
      return yield* allowAgent(asked, issuer, person, checked, "allowed before")

    return {
      ...checked,
      person: { email: person.email, name: person.name },
      handle: yield* oauth.pend(person.id, asked),
      chosen: (yield* oauth.lastHeld(person.id, checked.client.name, checked.redirectHost)) ?? {
        apps: "every" as const,
        level: DEFAULT_LEVEL,
      },
      counts: yield* agentAppCounts(person.id),
    }
  })

  const oauthDecide = Effect.fn("WorkspaceDO.oauthDecide")(function* (
    workspace: WorkspaceName,
    handle: string,
    issuer: string,
    viewer: Viewer | null,
    decision: "allow" | "deny",
    /** What the person chose on the page; undefined, the agent's last sign-in's (or every app, Everything). */
    chosen: Held | undefined,
  ) {
    const pending = yield* oauth.take(handle)

    if (pending === undefined)
      return {
        kind: "page" as const,
        title: "This sign-in page was used",
        message: "Each sign-in page answers once, within 10 minutes: start again from your agent.",
      }

    const checked = yield* oauth.authorize(pending.asked, issuer, undefined)

    if (checked.kind !== "consent") return checked

    const who = yield* agentPerson(workspace, viewer, pending.asked, checked)

    if (who.kind === "refused") return who

    if (who.person.id !== pending.person)
      return {
        kind: "page" as const,
        title: "Not your sign-in page",
        message: `This page asked someone else, not ${who.person.email}: start again from your agent.`,
      }

    if (decision === "deny")
      return { kind: "redirect" as const, location: oauth.denied(pending.asked, issuer) }

    if (checked.userCode === null && checked.scope === SCOPE)
      yield* oauth.remember(who.person.id, checked.client.id, pending.asked.redirectUri)

    return yield* allowAgent(
      pending.asked,
      issuer,
      who.person,
      checked,
      "allowed",
      undefined,
      chosen,
    )
  })

  const oauthToken = Effect.fn("WorkspaceDO.oauthToken")(function* (
    form: Readonly<Record<string, string>>,
    basic: { readonly id: string; readonly secret: string } | undefined,
    issuer: string,
  ) {
    return yield* oauth.token(form, basic, people.isActive, issuer)
  })

  /** Where someone stands here, for the base host's consent page and free-workspace limit (people.ts standing, billing.ts limits). */
  const standing = Effect.fn("WorkspaceDO.standing")(function* (email: string) {
    return {
      ...(yield* people.standing(email)),
      plan: (yield* billing.limits()).id,
    }
  })

  /** Someone at the work domain of whoever made this workspace asks to be let in (joins.ts): its admins, to say who decides. */
  const askToJoin = Effect.fn("WorkspaceDO.askToJoin")(function* (email: string) {
    yield* joinAsks.ask(email)
    yield* Effect.logInfo(`people: ${email} asked to join`)

    return yield* people.admins()
  })

  /**
   * An agent's sign-in at the base host that chose this workspace: the client it registered there is kept here, and the code is this
   * workspace's, for `viewer` if they're let in (an invite is accepted by it), so the token is too.
   */
  const oauthIssue = Effect.fn("WorkspaceDO.oauthIssue")(function* (
    workspace: WorkspaceName,
    asked: AuthorizeRequest,
    issuer: string,
    viewer: Viewer,
    client: ClientRow | null,
    /** A device sign-in's user code, when the base host found one waiting there (it keeps those, not this workspace). */
    deviceElsewhere: string | null,
  ) {
    if (client !== null) yield* oauth.adopt(client)

    // Base-host OAuth doesn't show the browser-view notice and supports Continue=Allow auto-issue: never grant apps:open there.
    const safeAsked: AuthorizeRequest =
      asked.scope === undefined
        ? asked
        : {
            ...asked,
            scope: scopesOf(asked.scope)
              .filter((s) => s !== APP_OPEN_SCOPE)
              .join(" "),
          }

    const elsewhere = deviceElsewhere ?? undefined
    const checked = yield* oauth.authorize(safeAsked, issuer, undefined, elsewhere)

    if (checked.kind !== "consent") return checked

    const who = yield* agentPerson(workspace, viewer, safeAsked, checked)

    if (who.kind === "refused") return who

    return yield* allowAgent(
      safeAsked,
      issuer,
      who.person,
      checked,
      "allowed at the base host",
      elsewhere,
    )
  })

  const scim = Effect.fn("WorkspaceDO.scim")(function* (
    workspace: WorkspaceName,
    token: string,
    method: string,
    path: string,
    search: string,
    text: string,
    trace: string,
    origin: string,
  ) {
    return yield* people.scim(
      workspace,
      token,
      method,
      path,
      new URLSearchParams(search),
      text,
      trace,
      origin,
    )
  })

  const applyStripeEvent = Effect.fn("WorkspaceDO.applyStripeEvent")(function* (
    event: StripeEventPayload,
    trace: string,
  ) {
    const applied = yield* billing.applyEvent(event)

    yield* Effect.logInfo(
      `billing: Stripe event ${event.id} (${event.type}) ${applied.duplicate ? "duplicate ignored" : applied.handled ? `applied -> ${applied.record.plan} (${applied.record.status})` : "recorded (ignored type)"}`,
    ).pipe(
      Effect.annotateLogs({
        trace,
        workspace: state.id.toString(),
        event: "billing_stripe",
        stripe_event: event.type,
        plan: applied.record.plan,
        status: applied.record.status,
      }),
    )

    if (applied.handled && !applied.duplicate)
      yield* apex.setWorkspaceSummary(
        state.id.toString(),
        (yield* billing.limits()).id,
        yield* people.activeCount(),
      )

    return applied
  })

  const setBillingPlan = Effect.fn("WorkspaceDO.setBillingPlan")(function* (
    plan: Plan,
    trace: string,
  ) {
    const record = yield* billing.setPlan(plan)

    yield* Effect.logInfo(`billing: the operator set the plan to ${plan}`).pipe(
      Effect.annotateLogs({ trace, workspace: state.id.toString() }),
    )

    yield* apex.setWorkspaceSummary(
      state.id.toString(),
      (yield* billing.limits()).id,
      yield* people.activeCount(),
    )

    return record
  })

  const credentialActive = Effect.fnUntraced(function* (credential: string) {
    if (credential.startsWith("g_")) return yield* oauth.isGrantActive(credential)

    if (credential.startsWith("t_")) return yield* people.isTokenActive(credential)

    return false
  })

  const headlessTicketMake = Effect.fn("WorkspaceDO.headlessTicketMake")(function* (input: {
    readonly kind: HeadlessTicketKind
    readonly person: PersonId
    readonly email: string
    readonly app: string
    readonly host: string
    readonly grantId: string
    readonly apps: AgentApps
    readonly embed: boolean
    readonly ttlMs: number
  }) {
    return yield* headlessTickets.make(input)
  })

  const headlessTicketRedeemWs = Effect.fn("WorkspaceDO.headlessTicketRedeemWs")(function* (
    ticket: string,
    app: string,
    host: string,
  ) {
    const redeemed = yield* headlessTickets.redeem(ticket, { kind: "studio_ws", app, host })

    if (redeemed.kind !== "ok") return { kind: "gone" as const }

    const person = yield* people.find(redeemed.person).pipe(Effect.orElseSucceed(() => null))

    if (person === null || person.status === "removed") return { kind: "gone" as const }

    if (redeemed.grantId !== "" && !(yield* credentialActive(redeemed.grantId)))
      return { kind: "gone" as const }

    const found = yield* standable(app)

    if (
      found !== null &&
      (!reaches(redeemed.apps, person, app, found.owned) ||
        standingOf(person, found.owned) !== "manage")
    )
      return { kind: "gone" as const }

    if (redeemed.grantId !== "") {
      yield* headlessTickets.trackStudioWs(
        redeemed.grantId,
        `${state.id.toString()}/${redeemed.person}/${app}`,
      )
    }

    return redeemed
  })

  const headlessStudioWsTrack = Effect.fn("WorkspaceDO.headlessStudioWsTrack")(function* (
    grantId: string,
    actorId: string,
  ) {
    yield* headlessTickets.trackStudioWs(grantId, actorId)
  })

  const headlessTicketRedeemApp = Effect.fn("WorkspaceDO.headlessTicketRedeemApp")(function* (
    ticket: string,
    app: string,
    host: string,
    existingEmail: string | null = null,
  ) {
    const redeemed = yield* headlessTickets.redeem(ticket, { kind: "app_session", app, host })

    if (redeemed.kind !== "ok" || redeemed.grantId === "") return { kind: "gone" as const }

    const person = yield* people.find(redeemed.person).pipe(Effect.orElseSucceed(() => null))

    if (person === null || person.status === "removed") return { kind: "gone" as const }

    if (!(yield* oauth.isGrantFull(redeemed.grantId))) return { kind: "gone" as const }

    const found = yield* standable(app)

    if (
      found === null ||
      !reaches("every", person, app, found.owned) ||
      standingOf(person, found.owned) === "none"
    )
      return { kind: "gone" as const }

    if (existingEmail !== null) {
      if (existingEmail.toLowerCase() !== redeemed.email.toLowerCase())
        return { kind: "conflict" as const }

      return { kind: "already_signed_in" as const }
    }

    const started = yield* login.startSessionFor(
      redeemed.email,
      `${GRANT_PARENT_PREFIX}${redeemed.grantId}`,
      HEADLESS_APP_SESSION_MS,
    )

    if (started.kind !== "signed_in") return { kind: "gone" as const }

    return {
      kind: "signed_in" as const,
      session: started.session,
      until: started.until,
      embed: redeemed.embed,
    }
  })

  return {
    viewingAs,
    viewAsPeople,
    groupCandidates,
    groupMembers,
    loginViewer,
    loginEndParent,
    loginSignOut,
    oauthAuthorize,
    oauthDecide,
    oauthToken,
    headlessTicketMake,
    headlessTicketRedeemWs,
    headlessStudioWsTrack,
    headlessTicketRedeemApp,
    standing,
    askToJoin,
    oauthIssue,
    scim,
    applyStripeEvent,
    setBillingPlan,
  }
}
