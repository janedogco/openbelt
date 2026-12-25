import type { Refused, Viewer, Workspace } from "@openbelt/model"
import * as Effect from "effect/Effect"
import type { HttpServerRequest } from "effect/http/HttpServerRequest"
import type * as HttpServerResponse from "effect/http/HttpServerResponse"

export type AuthSignInMode = "local" | "tailscale" | "email"

export type PersonSessionPayload = {
  readonly session: string
  readonly host: string
  readonly until: number
}

export type OAuthDeviceFound = {
  readonly client: string
  readonly userCode: string
  readonly authorize: string
}

/** The object that keeps a host's OAuth device sign-ins: the workspace's, or the base host's. */
export type OAuthDeviceSignIns = {
  readonly find: (
    typed: string,
    issuer: string,
  ) => Effect.Effect<OAuthDeviceFound | undefined, unknown>
  readonly done: (
    state: string,
    outcome: { readonly code: string } | { readonly refused: string },
  ) => Effect.Effect<boolean, unknown>
}

export type OAuthDevicesGatewayFeature = {
  readonly enabled: boolean
  readonly routeDevice: (
    url: URL,
    signIns: OAuthDeviceSignIns,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse | undefined, unknown, HttpServerRequest>
}

export const NOOP_OAUTH_DEVICES_GATEWAY_FEATURE: OAuthDevicesGatewayFeature = {
  enabled: false,
  routeDevice: () => Effect.succeed(undefined),
}

export type HeadlessGatewayDeps = {
  readonly signIn: AuthSignInMode
  readonly studioEnabled: (workspaceName: string) => boolean
  readonly sealPersonSession: (session: PersonSessionPayload) => Effect.Effect<string>
  readonly viewerOf: (
    inPreview: boolean,
    onHost: string,
  ) => Effect.Effect<{ readonly viewer: Viewer | null }, never, HttpServerRequest>
  readonly workspacePicker: (workspace: Workspace, url: URL) => string
  readonly frameSentCookie: string
}

export type HeadlessGatewayHandle = {
  readonly routeHeadless: (
    workspace: Workspace,
    workspaceOrigin: string,
    url: URL,
    path: string,
    trace: string,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse | undefined, Refused, HttpServerRequest>
  readonly appTicketRedeem: (
    workspace: Workspace,
    own: string,
    url: URL,
    trace: string,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse | undefined, never, HttpServerRequest>
}

export type HeadlessGatewayFeature = {
  readonly enabled: boolean
  readonly openGateway: (deps: HeadlessGatewayDeps) => Effect.Effect<HeadlessGatewayHandle>
}

export const NOOP_HEADLESS_GATEWAY_FEATURE: HeadlessGatewayFeature = {
  enabled: false,
  openGateway: () =>
    Effect.succeed({
      routeHeadless: () => Effect.succeed(undefined),
      appTicketRedeem: () => Effect.succeed(undefined),
    }),
}
