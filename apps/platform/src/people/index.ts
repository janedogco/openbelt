import type { DurableObjectStorage, HoldingTurn } from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import type { AgentApps, AgentLevel, Person, PersonId, Refused } from "@openbelt/model"
import { openAdmission } from "./admission.ts"
import { openAvatars } from "./avatars.ts"
import { openGroups } from "./groups.ts"
import { openRoutes } from "./routes.ts"
import type { WorkspacePeoplePort } from "../plugins/contracts/index.ts"
import { openStore } from "./store.ts"
import { openTokens } from "./tokens.ts"

export type { Admission, Member, TokenCheck } from "./types.ts"

export { refusalOf, tokenRefusal } from "./types.ts"

export const openPeople = Effect.fn("People.open")(function* (
  storage: DurableObjectStorage,
  disconnect: (
    email: string,
    apps: ReadonlyArray<string>,
    why: string,
    kind: "removed" | "regrouped" | "signed_out",
  ) => Effect.Effect<number, never, HoldingTurn>,
  forget: (person: PersonId, by: string) => Effect.Effect<number, never, HoldingTurn>,
  forgetGroup: (group: string) => Effect.Effect<void, never, HoldingTurn>,
  /** Someone is in this workspace's people now (any status): the base host's index of who is in which workspace hears of it (workspace.ts). */
  listed: (email: string) => Effect.Effect<void, never, HoldingTurn>,
  /** Why nobody may be let in yet (an unclaimed trial, trials.ts), or undefined. */
  shut: () => string | undefined,
  /** The plan's limits (billing.ts): how many people, and whether SCIM. Each passes when billing is off. */
  billing: {
    readonly checkAddPerson: (activeCount: number) => Effect.Effect<void, Refused, HoldingTurn>
    readonly checkScim: () => Effect.Effect<void, Refused, HoldingTurn>
  },
  onTokenRevoked?: (tokenId: string) => Effect.Effect<void, never, HoldingTurn>,
  localAdmin: string | null = null,
  workspaceId?: string,
  tokenCacheEpoch?: () => number,
) {
  const store = yield* openStore({
    storage,
    workspaceId,
    disconnect,
    forget,
    forgetGroup,
    listed,
    shut,
    billing,
    localAdmin,
  })

  const groups = openGroups(store)
  const tokens = openTokens(store, onTokenRevoked, tokenCacheEpoch)
  const admission = openAdmission(store, tokens)
  const avatars = openAvatars(store)
  const routes = openRoutes(store, groups, tokens, avatars)

  const port: WorkspacePeoplePort = {
    find: store.find,
    signedIn: tokens.signedIn,
    byEmail: store.byEmail,
    byId: store.byId,
    add: store.add,
    activeCount: store.activeCount,
    regrouped: store.regrouped,
    remove: store.remove,
    admins: store.admins,
    forgetGroup,
    checkAddPerson: billing.checkAddPerson,
    groupMembers: groups.groupMembers,
    groupOf: groups.groupOf,
    admit: admission.admit,
  }

  return {
    joining: store.joining,
    embedding: store.embedding,
    mayJoin: admission.mayJoin,
    standing: admission.standing,
    found: admission.found,
    placeholder: admission.placeholder,
    takeOver: admission.takeOver,
    closePages: admission.closePages,
    nameOf: store.nameOf,
    avatarsAll: avatars.avatarsAll,
    avatarOf: avatars.avatarOf,
    avatarImage: avatars.avatarImage,
    avatarSource: avatars.avatarSource,
    setAvatar: avatars.setAvatar,
    iconOf: avatars.iconOf,
    iconImage: avatars.iconImage,
    clearAvatar: avatars.clearAvatar,
    seenAll: admission.seenAll,
    admit: admission.admit,
    checkToken: tokens.checkToken,
    isTokenActive: tokens.isTokenActive,
    signedIn: tokens.signedIn,
    isActive: store.isActive,
    tokenFor: tokens.tokenFor,
    makeAdmin: store.makeAdmin,
    visited: admission.visited,
    whoami: store.whoami,
    act: routes.act,
    port,
    find: store.find,
    admins: store.admins,
    group: groups.groupOf,
    groups: groups.groups,
    tokensOf: (person: PersonId) => tokens.tokens(person),
    tokenLabels: tokens.tokenLabels,
    makeToken: (
      person: Person,
      days: number | undefined,
      label: string,
      apps: AgentApps,
      level: AgentLevel,
    ) => tokens.mint(person, days, label, apps, level),
    setTokenApps: tokens.setTokenApps,
    setTokenLevel: tokens.setTokenLevel,
    setTokenConnections: tokens.setTokenConnections,
    revokeToken: (person: Person, id: string) =>
      tokens.revoke(id, `${person.email} revoked it`, person.id),
    active: store.active,
    activeCount: store.activeCount,
    search: store.search,
  }
})
