import type { DurableObjectStorage, HoldingTurn } from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import type { Json, WorkspaceId, WorkspaceName } from "@openbelt/model"

export type ScimHttpAnswer = {
  readonly status: number
  readonly body: Readonly<Record<string, Json>> | null
}

export type ScimStatus = {
  readonly tokens: ReadonlyArray<{
    readonly id: string
    readonly label: string
    readonly created: string
    readonly madeBy: string
    readonly lastUsed: string | null
    readonly revoked: string | null
  }>
  readonly recent: ReadonlyArray<{
    readonly n: number
    readonly at: string
    readonly method: string
    readonly path: string
    readonly status: number
    readonly note: string
    readonly body: string
    readonly trace: string
    readonly token: string | null
  }>
}

export type ScimFeature = {
  readonly enabled: boolean
  readonly errorResponse: (status: number, detail: string) => ScimHttpAnswer
  readonly scimStatus: (
    storage: DurableObjectStorage,
    recent: number,
  ) => Effect.Effect<ScimStatus, never, HoldingTurn>
  readonly scimRpc: (
    workspaceId: WorkspaceId,
    workspaceName: WorkspaceName,
    token: string,
    method: string,
    path: string,
    search: string,
    text: string,
    trace: string,
    origin: string,
  ) => Effect.Effect<ScimHttpAnswer>
}

export const NOOP_SCIM_FEATURE: ScimFeature = {
  enabled: false,
  errorResponse: (status, detail) => ({
    status,
    body: {
      schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"],
      status: String(status),
      detail,
    },
  }),
  scimStatus: () => Effect.succeed({ tokens: [], recent: [] }),
  scimRpc: () =>
    Effect.succeed({
      status: 404,
      body: {
        schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"],
        status: "404",
        detail: "SCIM directory sync is disabled on this server.",
      },
    }),
}
