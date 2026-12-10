import * as Effect from "effect/Effect"
import type { HttpServerRequest } from "effect/http/HttpServerRequest"
import type * as HttpServerResponse from "effect/http/HttpServerResponse"

type WwwGatewayHandle = {
  readonly baseFallback: (
    url: URL,
    path: string,
    origin: string,
    trials: boolean,
    trace: string,
    viewerEmail: () => Effect.Effect<string | undefined, never, HttpServerRequest>,
    directStart?: () => Effect.Effect<
      { readonly origin: string; readonly href: string } | undefined,
      never,
      HttpServerRequest
    >,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse | undefined, never, HttpServerRequest>
  readonly baseNotFound: (
    path: string,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse | undefined, never, HttpServerRequest>
}

export type WwwFeature = {
  readonly open: () => Effect.Effect<WwwGatewayHandle>
}

export const NOOP_WWW_FEATURE: WwwFeature = {
  open: () =>
    Effect.succeed({
      baseFallback: () => Effect.succeed(undefined),
      baseNotFound: () => Effect.succeed(undefined),
    }),
}
