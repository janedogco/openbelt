import * as Effect from "effect/Effect"
import type { HttpServerRequest } from "effect/http/HttpServerRequest"
import type * as HttpServerResponse from "effect/http/HttpServerResponse"

/** The steps, in order: a person's in the browser, then an agent's (each agent's later steps are its tool calls' own lines). */
export type Step =
  | "landing"
  | "page_view"
  | "copy_prompt"
  | "copy_cli"
  | "cta_click"
  | "pricing_seen"
  | "start"
  | "signin"
  | "code"
  | "code_failed"
  | "google"
  | "sso"
  | "signed_in"
  | "workspace"
  | "mcp"
  | "device"
  | "authorize"
  | "agent_signed_in"

export type Kind = "person" | "agent" | "bot" | "internal" | "test"

export type Visit = {
  readonly visitor: string
  readonly kind: Kind
  readonly source: string
  /** The source this request found, when the browser keeps none yet: keepSource sets it. */
  readonly found: string | undefined
}

export type FunnelExtra = {
  readonly email?: string
  readonly viewer?: string | undefined
  readonly agent?: string
  readonly detail?: string
}

export type FunnelSeam = {
  readonly funnel: (
    step: Step,
    url: URL | undefined,
    trace: string,
    more?: FunnelExtra,
  ) => Effect.Effect<Visit, never, HttpServerRequest>
  readonly keepSource: (
    response: HttpServerResponse.HttpServerResponse,
    visit: Visit,
  ) => HttpServerResponse.HttpServerResponse
  readonly marketingEventRoute?:
    | ((
        url: URL,
        trace: string,
        viewerEmail: () => Effect.Effect<string | undefined, never, HttpServerRequest>,
      ) => Effect.Effect<HttpServerResponse.HttpServerResponse, never, HttpServerRequest>)
    | undefined
}

/** An agent's name from its User-Agent when it gave none at initialize: the product before the first "/" ("claude-code/2.1" -> "claude-code"). */
export const agentOfUserAgent = (agent: string | undefined) =>
  /^([A-Za-z][\w.-]{0,59})(?:\/|\s|$)/.exec(agent ?? "")?.[1] ?? "unknown"

const EMPTY_VISIT: Visit = {
  visitor: "",
  kind: "person",
  source: "",
  found: undefined,
}

export const NOOP_FUNNEL: FunnelSeam = {
  funnel: () => Effect.succeed(EMPTY_VISIT),
  keepSource: (response) => response,
  marketingEventRoute: undefined,
}
