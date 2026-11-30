import { agentMark } from "../ui/agents.ts"
import { html, rawHtml, renderHtml, type SafeHtml } from "../ui/html.ts"
import { copyField, icon } from "./icons.ts"

/** Each agent's commands to add OpenBelt for every folder and sign in (OAuth): no token to paste. Codex signs in as it adds. */
const AGENT_COMMANDS = (address: string) =>
  [
    [
      "claude",
      "Claude Code",
      `claude mcp add --scope user --transport http openbelt ${address}\nclaude mcp login openbelt`,
    ],
    ["codex", "Codex", `codex mcp add openbelt --url ${address}`],
    ["pi", "Pi", `pi mcp add openbelt --url ${address}\npi mcp login openbelt`],
    [
      "opencode",
      "OpenCode",
      `opencode mcp add openbelt --url ${address} --global\nopencode mcp auth openbelt`,
    ],
  ] as const

/** What Copy prompt copies: any agent reads the workspace's /auth.md and connects itself. */
const connectPrompt = (origin: string) => `Read ${origin}/auth.md, then connect to my OpenBelt`

/** Styles for the shared Connect an agent sheet and empty-state picker (Home and Settings -> Agents). */
export const AGENT_CONNECT_CSS = `dialog.agent-connect [data-step]:not([hidden]) { display: grid; gap: var(--openbelt-space-md); }
.agent-connect .line { display: flex; align-items: center; gap: var(--openbelt-space-md); padding: var(--openbelt-space-md) var(--openbelt-space-md) var(--openbelt-space-md) var(--openbelt-space-lg); border-radius: var(--openbelt-radius-lg); clip-path: var(--openbelt-squircle-lg); background: var(--openbelt-color-surface); }
.mark-stack { display: inline-flex; margin-right: auto; gap: var(--openbelt-space-2xs); }
.mark-stack .agent-mark { --size: 28px; background: none; }
.agent-connect .way { display: grid; gap: var(--openbelt-space-sm); }
.agent-connect .way > h3, .agent-connect .lbl, .made-tabs .lbl { margin: 0; color: var(--openbelt-color-muted); font: var(--openbelt-type-label); }
.agent-tiles { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: var(--openbelt-space-xs); }
.agent-tiles :is(button, a) { display: grid; justify-items: center; align-content: start; gap: 6px; padding: var(--openbelt-space-sm) 4px; border: 0; border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-surface); color: var(--openbelt-color-primary); font: var(--openbelt-type-body-sm); text-decoration: none; cursor: pointer; transition: background-color var(--openbelt-duration) var(--openbelt-ease), transform var(--openbelt-duration) var(--openbelt-ease); }
.agent-tiles :is(button, a):hover { background: var(--openbelt-color-subtle); }
.agent-tiles :is(button, a):active { transform: scale(0.97); }
.agent-tiles .agent-mark { --size: 32px; background: none; }
.agent-connect .copy-field code, .made-panel .copy-field code { white-space: pre-wrap; }
.agent-connect .why { margin: calc(-1 * var(--openbelt-space-xs)) 0 0; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.agent-mark.key .icon { width: 50%; height: 50%; }
.agent-connect [data-step] > header { display: flex; align-items: center; gap: var(--openbelt-space-xs); }
.agent-connect [data-step] > header h2 { flex: 1; }
.agent-connect .end { display: flex; justify-content: flex-end; gap: var(--openbelt-space-xs); }
.agent-connect h2 { margin: 0; font: var(--openbelt-type-h5); letter-spacing: var(--openbelt-tracking-h5); }
dialog.agent-connect .line { background: var(--openbelt-color-surface); }
@media (max-width: 560px) {
  .agent-connect .line { flex-wrap: wrap; padding: var(--openbelt-space-md); }
  .agent-connect .line .btn { width: 100%; }
  .mark-stack .agent-mark { --size: 36px; }
  .agent-tiles { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .agent-connect .end .btn { flex: 1; }
}`

/** The first step of Connect an agent: agent icons + Copy prompt bar, then a tile per agent and one for API tokens. */
const agentConnectPick = (origin: string, address: string, tokenInline: boolean): SafeHtml => {
  const commands = AGENT_COMMANDS(address)
  const botSvg = renderHtml(icon("bot"))

  const tokenTile = tokenInline
    ? html`<button type="button" data-step-to="script">
        <span class="agent-mark key" aria-hidden="true">${icon("key")}</span><span>Token</span>
      </button>`
    : html`<a href="/agents"
        ><span class="agent-mark key" aria-hidden="true">${icon("key")}</span><span>Token</span></a
      >`

  return html`<div class="line">
      <span class="mark-stack" aria-hidden="true"
        >${commands.map(([, name]) => rawHtml(agentMark(name, botSvg)))}</span
      ><button
        type="button"
        class="btn btn-primary btn-lg"
        data-copy="${connectPrompt(origin)}"
        aria-label="Copy prompt"
      >
        ${icon("copy")}Copy prompt
      </button>
    </div>
    <div class="way">
      <h3>Or run a command</h3>
      <div class="agent-tiles">
        ${commands.map(([id, name]) => html`<button type="button" data-step-to="${id}">${rawHtml(agentMark(name, botSvg))}<span>${name}</span></button>`)}${tokenTile}
      </div>
    </div>`
}

/** The shared Connect an agent sheet (Home and Settings -> Agents): prompt + agent tiles, stepping into each agent's command. */
export const agentConnectDialog = (
  origin: string,
  address: string,
  tokenStep?: SafeHtml,
): SafeHtml => {
  const commands = AGENT_COMMANDS(address)
  // Claude Code and pi send a token over plain http only to the host localhost.
  const needsToken = address.startsWith("http://") && new URL(address).hostname !== "localhost"

  const viaHttp = (id: string): SafeHtml =>
    needsToken && (id === "claude" || id === "pi")
      ? html`<span class="small muted"
          >${id === "claude" ? "Claude Code" : "Pi"} signs in only over https or to localhost: here
          use a token.</span
        >`
      : html``

  const close = html`<button
    class="btn btn-ghost btn-square"
    type="button"
    data-close
    aria-label="Close"
  >
    ${icon("x")}
  </button>`

  const back = html`<button
    class="btn btn-ghost btn-square"
    type="button"
    data-step-to="pick"
    aria-label="Back"
  >
    ${icon("chevronLeft")}
  </button>`

  const pick = agentConnectPick(origin, address, tokenStep !== undefined)

  return html`<dialog
    class="sheet overlay agent-connect"
    id="connect"
    aria-labelledby="connect-title"
  >
    <div data-step="pick">
      <header>
        <h2 id="connect-title">Connect an agent</h2>
        ${close}
      </header>
      ${pick}
    </div>
    ${commands.map(
      ([id, name, command]) =>
        html`<div data-step="${id}" hidden>
          <header>
            ${back}
            <h2>${name}</h2>
            ${close}
          </header>
          <span class="lbl">Run this, then sign in</span
          >${copyField(command, "command")}${viaHttp(id)}
          <div class="end">
            <button class="btn btn-primary" type="button" data-close>Done</button>
          </div>
        </div>`,
    )}${
      tokenStep === undefined
        ? ""
        : html` <div data-step="script" class="newtoken-form" hidden>
            <header>
              ${back}
              <h2>New token</h2>
              ${close}
            </header>
            <p class="why">
              For code that calls OpenBelt with no one there to sign in, like a CI job or a server.
            </p>
            ${tokenStep}
          </div>`
    }
  </dialog>`
}
