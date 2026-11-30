export const AGENT_NAMES = [
  { id: "claude-code", name: "Claude Code" },
  { id: "codex", name: "Codex" },
  { id: "cursor", name: "Cursor" },
  { id: "claude", name: "Claude" },
  { id: "chatgpt", name: "ChatGPT" },
  { id: "opencode", name: "OpenCode" },
  { id: "pi", name: "Pi" },
  { id: "gemini", name: "Gemini" },
] as const

export type AgentId = (typeof AGENT_NAMES)[number]["id"]

/** OpenBelt's own CLI (apps/cli/ signs in as "OpenBelt CLI"): no picker offers it, so it isn't in AGENT_NAMES. */
export const CLI_AGENT = { id: "openbelt-cli", name: "OpenBelt CLI" } as const

/** The agent a client's name is (its MCP client name, or a person's label for it), or undefined for one OpenBelt has no mark for. */
export const agentOf = (client: string) => {
  const c = client.toLowerCase()

  // A whole word of the client's name: "pi-agent" is pi, "api" and "rapid" aren't.
  const named = (word: string) =>
    new RegExp(`(^|[^a-z0-9])${RegExp.escape(word)}($|[^a-z0-9])`).test(c)

  return (
    AGENT_NAMES.find((a) => named(a.id) || named(a.name.toLowerCase())) ??
    (c.includes("openai") ? AGENT_NAMES.find((a) => a.id === "codex") : undefined) ??
    (named(CLI_AGENT.id) || named(CLI_AGENT.name.toLowerCase()) ? CLI_AGENT : undefined)
  )
}
