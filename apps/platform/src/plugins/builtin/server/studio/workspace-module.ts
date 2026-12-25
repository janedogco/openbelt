import type { WorkspaceId } from "@openbelt/model"
import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import type { WorkspaceObjectModule, WorkspacePorts } from "../../../contracts/quota.ts"
import type { StudioArchivedSession } from "../../../contracts/studio.ts"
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
] as const

export const studioWorkspaces = Runtime.namespaceOf<StudioWorkspaceMembers, WorkspaceId>(
  "WorkspaceDO",
)

export const studioWorkspaceModule: WorkspaceObjectModule = {
  id: "studio",
  memberNames: STUDIO_WORKSPACE_MEMBER_NAMES,
  open: () =>
    Effect.succeed(
      Effect.fn("studio.initWorkspace")(function* (storage: Runtime.DurableObjectStorage) {
        yield* initWorkspaceStudioSchema(storage.sql)

        const initMembers = (ports: WorkspacePorts) => {
          const studioOps = openWorkspaceStudio(storage.sql, ports.people)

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
          }

          return {
            members,
            onAppDelete: studioOps.onAppDelete,
            onAppUpdated: studioOps.onAppUpdated,
            pinnedEnvironments: studioOps.pinnedEnvironments,
            hiddenAppNames: studioOps.hiddenAppNames,
          }
        }

        return { initMembers }
      }),
    ),
}
