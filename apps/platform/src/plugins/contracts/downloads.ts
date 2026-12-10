import * as Effect from "effect/Effect"
import type * as HttpServerResponse from "effect/http/HttpServerResponse"

/** Where a CLI install script downloads from, and whether it signs into one workspace or asks. */
export type DownloadsCliFrom =
  | { readonly kind: "workspace"; readonly origin: string }
  | { readonly kind: "platform"; readonly origin: string }

export type DownloadsFeature = {
  readonly enabled: boolean
  readonly handleBaseOrWorkspace: (
    path: string,
    origin: string,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse | undefined>
  readonly handleCli: (
    path: string,
    from: DownloadsCliFrom,
  ) => HttpServerResponse.HttpServerResponse | undefined
}

export const NOOP_DOWNLOADS_FEATURE: DownloadsFeature = {
  enabled: false,
  handleBaseOrWorkspace: () => Effect.succeed(undefined),
  handleCli: () => undefined,
}
