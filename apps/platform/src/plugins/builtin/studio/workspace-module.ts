import type { WorkspaceId } from "@openbelt/model"
import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import type {
  WorkspaceObjectModule,
  WorkspacePorts,
  WorkspaceTokenCheck,
} from "../../contracts/quota.ts"
import type { StudioArchivedSession } from "../../contracts/studio.ts"
import type {
  RunnerProviderName,
  StudioRunnerDispatchRequest,
  StudioRunnerStatus,
} from "./studio-runner-protocol.ts"
import { openWorkspaceStudioRunner } from "./workspace-runner.ts"
import { initWorkspaceStudioSchema, openWorkspaceStudio } from "./workspace-studio.ts"

export type StudioWorkspaceMembers = {
  readonly studioTouch: (
    personId: string,
    appName: string,
    preview: string,
  ) => Effect.Effect<void, never, Runtime.HoldingTurn>
  readonly studioClaimSlug: (
    personId: string,
    candidates: ReadonlyArray<{ readonly app: string; readonly preview: string }>,
  ) => Effect.Effect<
    { readonly app: string; readonly preview: string } | null,
    never,
    Runtime.HoldingTurn
  >
  readonly studioHasSession: (
    personId: string,
    appName: string,
  ) => Effect.Effect<boolean, never, Runtime.HoldingTurn>
  readonly studioClearArchived: (appName: string) => Effect.Effect<void, never, Runtime.HoldingTurn>
  readonly studioArchive: (
    personId: string,
    appName: string,
    preview: string,
  ) => Effect.Effect<void, never, Runtime.HoldingTurn>
  readonly studioRestore: (
    personId: string,
    appName: string,
  ) => Effect.Effect<void, never, Runtime.HoldingTurn>
  readonly studioClear: (
    personId: string,
    appName: string,
  ) => Effect.Effect<void, never, Runtime.HoldingTurn>
  readonly studioIsArchived: (
    personId: string,
    appName: string,
  ) => Effect.Effect<boolean, never, Runtime.HoldingTurn>
  readonly studioSessions: (personId: string) => Effect.Effect<
    ReadonlyArray<{
      readonly app: string
      readonly preview: string
      readonly updatedAt: number
    }>,
    never,
    Runtime.HoldingTurn
  >
  readonly studioArchivedFor: (
    viewerEmail: string,
  ) => Effect.Effect<ReadonlyArray<StudioArchivedSession>, never, Runtime.HoldingTurn>
  readonly studioMcpLease: (
    personId: string,
    appName: string,
  ) => Effect.Effect<
    { readonly token: string; readonly id: string; readonly expiresAt: number },
    never,
    Runtime.HoldingTurn
  >
  readonly checkStudioMcpLease: (
    token: string,
  ) => Effect.Effect<WorkspaceTokenCheck, never, Runtime.HoldingTurn>
  readonly studioRunnerTicketMake: (
    personId: string,
    email: string,
    deviceId: string,
  ) => Effect.Effect<{ readonly ticket: string; readonly expiresInSeconds: number }>
  readonly studioRunnerTicketRedeem: (ticket: string) => Effect.Effect<{
    readonly personId: string
    readonly email: string
    readonly deviceId: string
  } | null>
  readonly studioRunnerStatus: (personId: string) => Effect.Effect<StudioRunnerStatus>
  readonly studioRunnerConnectedForEmail: (
    email: string,
  ) => Effect.Effect<boolean, never, Runtime.HoldingTurn>
  readonly studioRunnerDispatch: (
    personId: string,
    req: StudioRunnerDispatchRequest,
  ) => Effect.Effect<
    | { readonly ok: false; readonly reason: string }
    | {
        readonly ok: true
        readonly deviceId: string
        readonly deviceName: string
        readonly provider: RunnerProviderName
      }
  >
  readonly studioRunnerStop: (
    personId: string,
    runId: string,
  ) => Effect.Effect<{ readonly stopped: boolean }>
}

const STUDIO_WORKSPACE_MEMBER_NAMES = [
  "studioTouch",
  "studioClaimSlug",
  "studioHasSession",
  "studioClearArchived",
  "studioArchive",
  "studioRestore",
  "studioClear",
  "studioIsArchived",
  "studioSessions",
  "studioArchivedFor",
  "studioMcpLease",
  "checkStudioMcpLease",
  "studioRunnerTicketMake",
  "studioRunnerTicketRedeem",
  "studioRunnerStatus",
  "studioRunnerConnectedForEmail",
  "studioRunnerDispatch",
  "studioRunnerStop",
] as const

export const studioWorkspaces = Runtime.namespaceOf<StudioWorkspaceMembers, WorkspaceId>(
  "WorkspaceDO",
)

export const studioWorkspaceModule: WorkspaceObjectModule = {
  id: "studio",
  memberNames: STUDIO_WORKSPACE_MEMBER_NAMES,
  open: () =>
    Effect.succeed(
      Effect.fn("studio.initWorkspace")(function* (
        storage: Runtime.DurableObjectStorage,
        getWebSockets: () => Effect.Effect<ReadonlyArray<Runtime.Socket>>,
      ) {
        yield* initWorkspaceStudioSchema(storage.sql)

        const initMembers = (ports: WorkspacePorts) => {
          const studioOps = openWorkspaceStudio(storage.sql, ports.people)

          const runner = openWorkspaceStudioRunner({
            workspaceId: ports.workspaceId,
            getWebSockets,
            people: ports.people,
          })

          const members: StudioWorkspaceMembers = {
            studioTouch: studioOps.studioTouch,
            studioClaimSlug: studioOps.studioClaimSlug,
            studioHasSession: studioOps.studioHasSession,
            studioClearArchived: studioOps.studioClearArchived,
            studioArchive: studioOps.studioArchive,
            studioRestore: studioOps.studioRestore,
            studioClear: studioOps.studioClear,
            studioIsArchived: studioOps.studioIsArchived,
            studioSessions: studioOps.studioSessions,
            studioArchivedFor: studioOps.studioArchivedFor,
            studioMcpLease: studioOps.studioMcpLease,
            checkStudioMcpLease: studioOps.checkStudioMcpLease,
            studioRunnerTicketMake: runner.studioRunnerTicketMake,
            studioRunnerTicketRedeem: runner.studioRunnerTicketRedeem,
            studioRunnerStatus: runner.studioRunnerStatus,
            studioRunnerConnectedForEmail: runner.studioRunnerConnectedForEmail,
            studioRunnerDispatch: runner.studioRunnerDispatch,
            studioRunnerStop: runner.studioRunnerStop,
          }

          return {
            members,
            events: {
              fetch: runner.fetch,
              webSocketMessage: runner.webSocketMessage,
              webSocketClose: runner.webSocketClose,
            },
            onAppDelete: studioOps.onAppDelete,
            onAppUpdated: studioOps.onAppUpdated,
            pinnedEnvironments: studioOps.pinnedEnvironments,
            hiddenAppNames: studioOps.hiddenAppNames,
            checkCustomToken: studioOps.checkCustomToken,
          }
        }

        return { initMembers }
      }),
    ),
}
