import * as Schema from "effect/Schema"
import { AiKeyProvider } from "../ai.ts"
import { defineOperation } from "./spec.ts"

const keyParameters = {
  provider: AiKeyProvider,
  baseUrl: Schema.optionalKey(Schema.String).annotate({
    description:
      'Base URL for "custom" OpenAI-compatible endpoints (e.g. https://api.example.com/v1)',
  }),
  model: Schema.optionalKey(Schema.String).annotate({
    description: 'Default model name (required for "custom" endpoints, optional otherwise)',
  }),
  apiKey: Schema.optionalKey(Schema.String).annotate({
    description:
      "Do not pass an API key here. Calls with apiKey are refused so keys never enter an agent transcript; use the returned browser link or CLI command instead.",
  }),
}

export const AI_OPERATIONS = {
  ai_status: defineOperation({
    name: "ai_status",
    description:
      "Inspect your personal AI provider configuration and effective AI source (personal, workspace, server, or none), without ever returning raw API keys.",
    usage: "ai status",
    route: "me/ai",
    method: "GET",
    parameters: {},
    readonly: true,
  }),
  ai_workspace_status: defineOperation({
    name: "ai_workspace_status",
    description:
      "Inspect the workspace-shared AI provider configuration (provider, label, model, and credit summary, never raw API keys). Workspace admin only.",
    usage: "ai status",
    route: "workspace/ai",
    method: "GET",
    parameters: {},
    admin: true,
    workspace: true,
    readonly: true,
  }),
  ai_openrouter_connect: defineOperation({
    name: "ai_openrouter_connect",
    description:
      "Start connecting your personal OpenRouter account via OAuth PKCE. Returns authorizeUrl for the person to open in a browser.",
    usage: "ai connect-openrouter",
    route: "me/ai/openrouter/start",
    method: "POST",
    parameters: { returnTo: Schema.optionalKey(Schema.String) },
  }),
  ai_workspace_openrouter_connect: defineOperation({
    name: "ai_workspace_openrouter_connect",
    description:
      "Start connecting a workspace-shared OpenRouter account via OAuth PKCE. Returns authorizeUrl for an admin to open in a browser. Workspace admin only.",
    usage: "ai connect-openrouter",
    route: "workspace/ai/openrouter/start",
    method: "POST",
    parameters: { returnTo: Schema.optionalKey(Schema.String) },
    admin: true,
    workspace: true,
  }),
  ai_key_set: defineOperation({
    name: "ai_key_set",
    description:
      "Get the browser link and CLI command to save a personal BYOK AI provider API key (openai, anthropic, gemini, opencode, or custom). Never pass apiKey over MCP: the CLI reads stdin or --from-env and posts directly to the server.",
    usage: "ai key <provider>",
    route: "me/ai/key",
    method: "POST",
    parameters: keyParameters,
    secretEndpoint: "/_me/ai/key/{provider}",
  }),
  ai_workspace_key_set: defineOperation({
    name: "ai_workspace_key_set",
    description:
      "Get the browser link and CLI command to save a workspace-shared BYOK AI provider API key (openai, anthropic, gemini, opencode, or custom). Never pass apiKey over MCP: the CLI reads stdin or --from-env and posts directly to the server. Workspace admin only.",
    usage: "ai key <provider>",
    route: "workspace/ai/key",
    method: "POST",
    parameters: keyParameters,
    admin: true,
    workspace: true,
    secretEndpoint: "/_workspace/ai/key/{provider}",
  }),
  ai_disconnect: defineOperation({
    name: "ai_disconnect",
    description:
      "Disconnect your personal AI provider credentials. Workspace-shared or server fallback AI, if configured, still applies.",
    usage: "ai disconnect",
    route: "me/ai/disconnect",
    method: "POST",
    parameters: {},
  }),
  ai_workspace_disconnect: defineOperation({
    name: "ai_workspace_disconnect",
    description: "Disconnect the workspace-shared AI provider credentials. Workspace admin only.",
    usage: "ai disconnect",
    route: "workspace/ai/disconnect",
    method: "POST",
    parameters: {},
    admin: true,
    workspace: true,
  }),
} as const
