import claudeCode from "../../../../../brand/icons/agents/claude-code.svg" with { type: "text" }
import claude from "../../../../../brand/icons/agents/claude.svg" with { type: "text" }
import cursor from "../../../../../brand/icons/agents/cursor.svg" with { type: "text" }
import gemini from "../../../../../brand/icons/agents/gemini.svg" with { type: "text" }
import openai from "../../../../../brand/icons/agents/openai.svg" with { type: "text" }
import pi from "../../../../../brand/icons/agents/pi.svg" with { type: "text" }
import slot from "../../../../../brand/logo/slot.svg" with { type: "text" }
import { AGENT_NAMES, type AgentId, agentOf as agentMetaOf, CLI_AGENT } from "../../lib/agents.ts"

/** A mark drawn in the text's colour (so it reads in light and dark): the shapes of `svg`, without its clips and masks. */
const mono = (svg: string) => {
  const box = /viewBox="([^"]+)"/.exec(svg)?.[1] ?? "0 0 24 24"
  const drawn = svg.replace(/<(clipPath|mask|defs)[\s\S]*?<\/\1>/g, "")
  const paths = [...drawn.matchAll(/<path\b[^>]*\bd="([^"]+)"[^>]*>/g)].map((m) => m[1] ?? "")

  return `<svg viewBox="${box}" fill="currentColor" aria-hidden="true">${paths.map((d) => `<path d="${d}"/>`).join("")}</svg>`
}

/** opencode's mark (apps/www/assets/agents/opencode.svg) in two tones of the text's colour, as its own two greys. */
const OPENCODE = `<svg viewBox="0 0 240 300" fill="currentColor" aria-hidden="true"><path d="M180 60H60V240H180V60ZM240 300H0V0H240V300Z"/><path d="M180 240H60V120H180V240Z" opacity="0.45"/></svg>`

/** A mark kept in its own colours. */
const own = (svg: string) =>
  svg.replace(/<\?xml[^>]*>/, "").replace("<svg ", '<svg aria-hidden="true" ')

const MARKS_BY_ID: Readonly<Record<AgentId, string>> = {
  "claude-code": own(claudeCode),
  codex: mono(openai),
  cursor: mono(cursor),
  claude: own(claude),
  chatgpt: mono(openai),
  opencode: OPENCODE,
  pi: mono(pi),
  gemini: own(gemini),
}

const CLI_MARK = mono(slot)

/** The agents OpenBelt names, each with its mark: the ones the Change sheet and Agents show, in that order. */
export const AGENTS = AGENT_NAMES.map((agent) => ({
  id: agent.id,
  name: agent.name,
  mark: MARKS_BY_ID[agent.id],
}))

/** The agent a client's name is (its MCP client name, or a person's label for it), with its mark. */
export const agentOf = (client: string) => {
  const found = agentMetaOf(client)

  if (found === undefined) return undefined

  return {
    ...found,
    mark: found.id === CLI_AGENT.id ? CLI_MARK : MARKS_BY_ID[found.id],
  }
}

/** An agent's mark in a tile (`.agent-mark`), or the generic bot glyph `fallback` when OpenBelt has none for it. */
export const agentMark = (client: string, fallback: string) =>
  `<span class="agent-mark" aria-hidden="true">${agentOf(client)?.mark ?? fallback}</span>`

/** The tile around an agent's mark: the page's own tone, the mark in the text's colour. */
export const AGENT_MARK_CSS = `.agent-mark { --size: 28px; display: inline-grid; place-items: center; flex: none; width: var(--size); height: var(--size); border-radius: var(--openbelt-tile-radius); background: var(--openbelt-color-subtle); color: var(--openbelt-color-primary); }
.agent-mark svg { width: 58%; height: 58%; }
.agent-mark .icon { width: 58%; height: 58%; }`
