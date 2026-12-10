import * as Effect from "effect/Effect"
import type { HttpServerRequest } from "effect/http/HttpServerRequest"
import type * as HttpServerResponse from "effect/http/HttpServerResponse"
import type * as Runtime from "@openbelt/runtime"
import type {
  AgentApps,
  AgentConnections,
  AgentLevel,
  AppRecord,
  Group,
  Held,
  ManagementAnswer,
  Person,
  PersonId,
  Plan,
  Refused,
  Role,
  StoredView,
  Viewer,
  WorkspaceId,
  WorkspaceName,
} from "@openbelt/model"
import type { WorkspaceAiAdmission } from "./ai.ts"
import type { OwnerScheduleWorkspacePort } from "./owner-schedules.ts"

export type StorageCap = {
  readonly limit: number
  readonly fromPlan: boolean
  readonly refusal: (usedBytes: number) => string
}

export type WorkspaceQuota = {
  readonly planId: () => Effect.Effect<Plan, never, Runtime.HoldingTurn>
  readonly storageCap: (
    operatorLimit: number,
  ) => Effect.Effect<StorageCap, never, Runtime.HoldingTurn>
  readonly checkPeopleLimit: (
    activeCount: number,
  ) => Effect.Effect<void, Refused, Runtime.HoldingTurn>
  readonly checkAppLimit: (appCount: number) => Effect.Effect<void, Refused, Runtime.HoldingTurn>
  readonly checkConnectionAccessControls: () => Effect.Effect<void, Refused, Runtime.HoldingTurn>
  readonly checkScim: () => Effect.Effect<void, Refused, Runtime.HoldingTurn>
  readonly publicApps: () => Effect.Effect<boolean, never, Runtime.HoldingTurn>
}

export const UNLIMITED_WORKSPACE_QUOTA: WorkspaceQuota = {
  planId: () => Effect.succeed("enterprise" as const),
  storageCap: (operatorLimit) =>
    Effect.succeed({ limit: operatorLimit, fromPlan: false, refusal: () => "" }),
  checkPeopleLimit: () => Effect.void,
  checkAppLimit: () => Effect.void,
  checkConnectionAccessControls: () => Effect.void,
  checkScim: () => Effect.void,
  publicApps: () => Effect.succeed(true),
}

export type WorkspaceUsage = {
  readonly people: number
  readonly apps: number
  readonly dataBytes: number
  readonly fileBytes: number
  readonly storageBytes: number
}

export type StandableAppRow = {
  readonly record: {
    readonly name: string
    readonly id: string
    readonly owner: string
    readonly created: string
    readonly description: string
  }
  readonly view: StoredView
  readonly sealed: boolean
  readonly owned: {
    readonly owner: string
    readonly ownedBy: string | null
    readonly view: StoredView
    readonly sealed: boolean
  }
}

export type WorkspaceStartSessionResult =
  | { readonly kind: "gone" }
  | { readonly kind: "signed_in"; readonly session: string; readonly until: number }

export type WorkspacePeoplePort = {
  readonly find: (who: string) => Effect.Effect<Person, Refused, Runtime.HoldingTurn>
  readonly signedIn: (
    id: PersonId,
    client: string,
    credential: string,
    apps: AgentApps,
    level: AgentLevel,
    connections: AgentConnections,
    scopes: ReadonlyArray<string>,
  ) => Effect.Effect<WorkspaceTokenCheck, never, Runtime.HoldingTurn>
  readonly byEmail?:
    | ((email: string) => Effect.Effect<Person | null, never, Runtime.HoldingTurn>)
    | undefined
  readonly byId?:
    | ((id: string) => Effect.Effect<Person | null, never, Runtime.HoldingTurn>)
    | undefined
  readonly add?:
    | ((
        email: string,
        fields: {
          readonly name: string
          readonly role: Role
          readonly invitedBy: string | null
          readonly joined: string | null
        },
      ) => Effect.Effect<Person, Refused, Runtime.HoldingTurn>)
    | undefined
  readonly activeCount?: (() => Effect.Effect<number, never, Runtime.HoldingTurn>) | undefined
  readonly regrouped?:
    | ((
        ids: ReadonlyArray<PersonId>,
        why: string,
      ) => Effect.Effect<void, Refused, Runtime.HoldingTurn>)
    | undefined
  readonly remove?:
    | ((
        person: Person,
        by: string,
      ) => Effect.Effect<
        {
          readonly person: Person
          readonly revoked: number
          readonly credentials: number
          readonly closed: number
        },
        Refused,
        Runtime.HoldingTurn
      >)
    | undefined
  readonly admins?:
    | (() => Effect.Effect<ReadonlyArray<string>, never, Runtime.HoldingTurn>)
    | undefined
  readonly forgetGroup?:
    | ((group: string) => Effect.Effect<void, never, Runtime.HoldingTurn>)
    | undefined
  readonly checkAddPerson?:
    | ((activeCount: number) => Effect.Effect<void, Refused, Runtime.HoldingTurn>)
    | undefined
  readonly groupMembers?:
    | ((
        name: string,
      ) => Effect.Effect<
        ReadonlyArray<{ readonly id: string; readonly email: string }>,
        never,
        Runtime.HoldingTurn
      >)
    | undefined
  readonly groupOf?:
    | ((name: string) => Effect.Effect<Group, Refused, Runtime.HoldingTurn>)
    | undefined
  readonly admit?:
    | ((viewer: Viewer | null) => Effect.Effect<WorkspaceAiAdmission, never, Runtime.HoldingTurn>)
    | undefined
}

export type WorkspacePorts = {
  readonly workspaceId: WorkspaceId
  readonly usage: () => Effect.Effect<WorkspaceUsage, never, Runtime.HoldingTurn>
  readonly pageWhoAdmin: (
    viewer: Viewer | null,
  ) => Effect.Effect<
    { readonly ok: true } | { readonly ok: false; readonly admins: ReadonlyArray<string> },
    Refused,
    Runtime.HoldingTurn
  >
  readonly activePeopleCount: () => Effect.Effect<number, never, Runtime.HoldingTurn>
  readonly setWorkspaceSummary: (
    plan: Plan,
    people: number,
  ) => Effect.Effect<void, never, Runtime.HoldingTurn>
  readonly outsideOf?: (
    apps: AgentApps,
    person: { readonly id: string; readonly email: string },
    names: ReadonlyArray<string>,
  ) => Effect.Effect<string | undefined, never, Runtime.HoldingTurn>
  readonly standable?: (
    name: string,
  ) => Effect.Effect<StandableAppRow | null, never, Runtime.HoldingTurn>
  readonly checkScim?: () => Effect.Effect<void, Refused, Runtime.HoldingTurn>
  readonly getWebSockets?: () => Effect.Effect<ReadonlyArray<Runtime.Socket>>
  readonly people: WorkspacePeoplePort
  readonly startSessionFor?: (
    email: string,
    parent: string,
    ttlMs: number,
  ) => Effect.Effect<WorkspaceStartSessionResult, never, Runtime.HoldingTurn>
  readonly ownerSchedule?: OwnerScheduleWorkspacePort | undefined
  readonly claimApp?:
    | ((
        name: string,
        user: string,
        person: string,
        description: string | undefined,
        by: AgentApps,
        deploying?: boolean,
        id?: string,
      ) => Effect.Effect<AppRecord & { readonly first: boolean }, Refused, Runtime.HoldingTurn>)
    | undefined
  readonly settleApp?:
    | ((
        name: string,
        id: string,
        landed: boolean,
      ) => Effect.Effect<void, never, Runtime.HoldingTurn>)
    | undefined
  readonly checkAppLimit?:
    | ((appCount: number) => Effect.Effect<void, Refused, Runtime.HoldingTurn>)
    | undefined
  readonly publicApps?: (() => Effect.Effect<boolean, never, Runtime.HoldingTurn>) | undefined
  readonly refreshDirectoryEntry?:
    | ((appId: string) => Effect.Effect<void, never, Runtime.HoldingTurn>)
    | undefined
}

export type WorkspaceManagementCaller = {
  readonly id: PersonId
  readonly email: string
  readonly name: string
  readonly role: Role
  readonly groups: ReadonlyArray<string>
}

export type WorkspaceManagementRequest = {
  readonly workspace: WorkspaceName
  readonly caller: WorkspaceManagementCaller
  readonly origin: string
  readonly route: string
  readonly method: string
  readonly text: string
  readonly trace: string
  readonly held: Held
  readonly within: AgentApps
  readonly callerScopes?: ReadonlyArray<string> | undefined
}

export type WorkspaceManagementHandler = (
  request: WorkspaceManagementRequest,
) => Effect.Effect<ManagementAnswer | undefined, Refused, Runtime.HoldingTurn>

export type WorkspaceTokenCheck =
  | {
      readonly kind: "valid"
      readonly person: WorkspaceManagementCaller
      readonly client: string | null
      readonly credential: string
      readonly apps: AgentApps
      readonly level: AgentLevel
      readonly connections: AgentConnections
      readonly scopes: ReadonlyArray<string>
    }
  | { readonly kind: "unknown" }
  | { readonly kind: "expired"; readonly expired: string }
  | { readonly kind: "access_expired"; readonly expired: string }
  | { readonly kind: "revoked"; readonly revoked: string; readonly why: string }

export type WorkspaceApiAnswerRequest = {
  readonly workspace: WorkspaceName
  readonly check: Extract<WorkspaceTokenCheck, { readonly kind: "valid" }>
  readonly route: string
  readonly method: string
  readonly text: string
  readonly trace: string
  readonly origin: string
  readonly search: string
}

export type WorkspaceApiAnswerHandler = (
  request: WorkspaceApiAnswerRequest,
) => Effect.Effect<ManagementAnswer | undefined, Refused, Runtime.HoldingTurn>

export type WorkspaceModuleEvents = {
  readonly fetch?:
    | (() => Effect.Effect<
        HttpServerResponse.HttpServerResponse | undefined,
        never,
        Runtime.HoldingTurn | HttpServerRequest | Runtime.DurableObjectState
      >)
    | undefined
  readonly webSocketMessage?:
    | ((
        socket: Runtime.Socket,
        raw: string | ArrayBuffer,
      ) => Effect.Effect<void, never, Runtime.HoldingTurn>)
    | undefined
  readonly webSocketClose?:
    | ((socket: Runtime.Socket) => Effect.Effect<void, never, Runtime.HoldingTurn>)
    | undefined
}

export type WorkspaceModulePhase2Result = {
  readonly members: Runtime.ObjectMembers
  readonly management?: WorkspaceManagementHandler | undefined
  readonly apiAnswer?: WorkspaceApiAnswerHandler | undefined
  readonly events?: WorkspaceModuleEvents | undefined
  readonly onAppDelete?:
    | ((appName: string, appId: string) => Effect.Effect<void, never, Runtime.HoldingTurn>)
    | undefined
  readonly onAppUpdated?:
    | ((appName: string, appId: string) => Effect.Effect<void, never, Runtime.HoldingTurn>)
    | undefined
  readonly pinnedEnvironments?:
    | (() => Effect.Effect<ReadonlyArray<string>, never, Runtime.HoldingTurn>)
    | undefined
  readonly hiddenAppNames?:
    | (() => Effect.Effect<ReadonlyArray<string>, never, Runtime.HoldingTurn>)
    | undefined
  readonly checkCustomToken?:
    | ((
        token: string,
      ) => Effect.Effect<WorkspaceTokenCheck | undefined, never, Runtime.HoldingTurn>)
    | undefined
  readonly onPersonRemoved?:
    | ((person: PersonId, by: string) => Effect.Effect<void, never, Runtime.HoldingTurn>)
    | undefined
  readonly onGrantRevoked?:
    | ((grant: string) => Effect.Effect<void, never, Runtime.HoldingTurn>)
    | undefined
}

export type WorkspaceModulePhase2 = (ports: WorkspacePorts) => WorkspaceModulePhase2Result

export type WorkspaceModulePhase1 = (
  storage: Runtime.DurableObjectStorage,
  getWebSockets: () => Effect.Effect<ReadonlyArray<Runtime.Socket>>,
) => Effect.Effect<
  {
    readonly quota?: WorkspaceQuota
    readonly initMembers: WorkspaceModulePhase2
  },
  never,
  Runtime.HoldingTurn
>

export type WorkspaceObjectModule = {
  readonly id: string
  readonly memberNames: ReadonlyArray<string>
  readonly open: () => Effect.Effect<WorkspaceModulePhase1>
}

type ApexCandidateWorkspace = {
  readonly id: WorkspaceId
  readonly name: WorkspaceName
  readonly createdAt: string
}

type ApexWorkspaceStanding = {
  readonly status: "active" | "invited" | "removed" | "none"
  readonly admin: boolean
  readonly admins: ReadonlyArray<string>
  readonly plan: Plan
}

export type ApexCreateCheckCtx = {
  readonly email: string
  readonly exclude?: WorkspaceId | undefined
  readonly extra?: WorkspaceId | undefined
  readonly candidateWorkspacesOf: (
    email: string,
    extra?: WorkspaceId,
  ) => Effect.Effect<ReadonlyArray<ApexCandidateWorkspace>, never, Runtime.HoldingTurn>
  readonly workspaceStanding: (
    id: WorkspaceId,
    email: string,
  ) => Effect.Effect<ApexWorkspaceStanding>
}

export type ApexQuotaHandle = {
  readonly enabled: boolean
  readonly findBlockingFreeWorkspace: (
    ctx: ApexCreateCheckCtx,
  ) => Effect.Effect<
    { readonly id: WorkspaceId; readonly name: WorkspaceName } | null,
    never,
    Runtime.HoldingTurn
  >
}

export type ApexQuota = {
  readonly open: () => Effect.Effect<ApexQuotaHandle>
  readonly freeWorkspaceRefusalLine: (workspaceName: string) => string
  readonly freeWorkspaceRefusalMessage: (workspaceName: string, billingUrl: string) => string
}

export const NOOP_APEX_QUOTA: ApexQuota = {
  open: () =>
    Effect.succeed({
      enabled: false,
      findBlockingFreeWorkspace: () => Effect.succeed(null),
    }),
  freeWorkspaceRefusalLine: (workspaceName) => `Workspace limit reached for ${workspaceName}.`,
  freeWorkspaceRefusalMessage: (workspaceName) => `Workspace limit reached for ${workspaceName}.`,
}
