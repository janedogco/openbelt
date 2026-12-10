import * as Effect from "effect/Effect"
import type { HttpServerRequest } from "effect/http/HttpServerRequest"
import type * as HttpServerResponse from "effect/http/HttpServerResponse"
import type { Viewer, Workspace } from "@openbelt/model"

export type FeedbackWorkspacePostDeps = {
  readonly workspace: Workspace
  readonly viewer: Viewer | null
  readonly checkForm: (viewer: Viewer, form: string) => Effect.Effect<boolean>
}

export type FeedbackFeature = {
  readonly enabled: boolean
  readonly workspacePost: (
    url: URL,
    trace: string,
    deps: FeedbackWorkspacePostDeps,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse | undefined, never, HttpServerRequest>
  readonly workspaceOps: (
    path: string,
    url: URL,
    trace: string,
    isAuthorized: (authHeader: string | undefined) => boolean,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse | undefined, never, HttpServerRequest>
}

export const NOOP_FEEDBACK_FEATURE: FeedbackFeature = {
  enabled: false,
  workspacePost: () => Effect.succeed(undefined),
  workspaceOps: () => Effect.succeed(undefined),
}
