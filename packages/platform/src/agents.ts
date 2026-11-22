import claudeCode from "../../../www/assets/agents/claude-code.svg" with { type: "text" }
import claude from "../../../www/assets/agents/claude.svg" with { type: "text" }
import cursor from "../../../www/assets/agents/cursor.svg" with { type: "text" }
import gemini from "../../../www/assets/agents/gemini.svg" with { type: "text" }
import openai from "../../../www/assets/agents/openai.svg" with { type: "text" }
import pi from "../../../www/assets/agents/pi.svg" with { type: "text" }
import slot from "../../../brand/logo/slot.svg" with { type: "text" }

/** A mark drawn in the text's colour (so it reads in light and dark): the shapes of `svg`, without its clips and masks. */
const mono = (svg: string) => {
  const box = /viewBox="([^"]+)"/.exec(svg)?.[1] ?? "0 0 24 24"
  const drawn = svg.replace(/<(clipPath|mask|defs)[\s\S]*?<\/\1>/g, "")
  const paths = [...drawn.matchAll(/<path\b[^>]*\bd="([^"]+)"[^>]*>/g)].map((m) => m[1] ?? "")

  return `<svg viewBox="${box}" fill="currentColor" aria-hidden="true">${paths.map((d) => `<path d="${d}"/>`).join("")}</svg>`
}

/** opencode's mark (www/assets/agents/opencode.svg) in two tones of the text's colour, as its own two greys. */
const OPENCODE = `<svg viewBox="0 0 240 300" fill="currentColor" aria-hidden="true"><path d="M180 60H60V240H180V60ZM240 300H0V0H240V300Z"/><path d="M180 240H60V120H180V240Z" opacity="0.45"/></svg>`

/** A mark kept in its own colours. */
const own = (svg: string) =>
  svg.replace(/<\?xml[^>]*>/, "").replace("<svg ", '<svg aria-hidden="true" ')

/** The agents OpenBelt names, each with its mark: the ones the Change sheet and Agents show, in that order. */
export const AGENTS = [
  { id: "claude-code", name: "Claude Code", mark: own(claudeCode) },
  { id: "codex", name: "Codex", mark: mono(openai) },
  { id: "cursor", name: "Cursor", mark: mono(cursor) },
  { id: "claude", name: "Claude", mark: own(claude) },
  { id: "chatgpt", name: "ChatGPT", mark: mono(openai) },
  { id: "opencode", name: "OpenCode", mark: OPENCODE },
  { id: "pi", name: "Pi", mark: mono(pi) },
  { id: "gemini", name: "Gemini", mark: own(gemini) },
] as const

/** OpenBelt's own CLI (cli/ signs in as "OpenBelt CLI"), in OpenBelt's mark: no picker offers it, so it isn't in AGENTS. */
const CLI = { id: "openbelt-cli", name: "OpenBelt CLI", mark: mono(slot) } as const

/** The agent a client's name is (its MCP client name, or a person's label for it), or undefined for one OpenBelt has no mark for. */
export const agentOf = (client: string) => {
  const c = client.toLowerCase()

  // A whole word of the client's name: "pi-agent" is pi, "api" and "rapid" aren't.
  const named = (word: string) =>
    new RegExp(`(^|[^a-z0-9])${RegExp.escape(word)}($|[^a-z0-9])`).test(c)

  return (
    AGENTS.find((a) => named(a.id) || named(a.name.toLowerCase())) ??
    (c.includes("openai") ? AGENTS.find((a) => a.id === "codex") : undefined) ??
    (named(CLI.id) || named(CLI.name.toLowerCase()) ? CLI : undefined)
  )
}

/** An agent's mark in a tile (`.agent-mark`), or the generic bot glyph `fallback` when OpenBelt has none for it. */
export const agentMark = (client: string, fallback: string) =>
  `<span class="agent-mark" aria-hidden="true">${agentOf(client)?.mark ?? fallback}</span>`

/** The tile around an agent's mark: the page's own tone, the mark in the text's colour. */
export const AGENT_MARK_CSS = `.agent-mark { --size: 28px; display: inline-grid; place-items: center; flex: none; width: var(--size); height: var(--size); border-radius: var(--openbelt-tile-radius); background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); }
.agent-mark svg { width: 58%; height: 58%; }
.agent-mark .icon { width: 58%; height: 58%; }`
