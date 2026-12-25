import { agentMark } from "../ui/agents.ts"
import { html, rawHtml, renderHtml, type SafeHtml } from "../ui/html.ts"
import { headingHtml, icon, sub } from "./icons.ts"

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

/** Styles for the shared Connect an agent sheet, New app choice list, and Settings -> Agents token panel. */
export const AGENT_CONNECT_CSS = `dialog.agent-connect { width: min(408px, calc(100vw - 32px)); padding: 20px 22px 22px; }
dialog.agent-connect:has([data-step="script"]:not([hidden])) { width: min(520px, calc(100vw - 32px)); }
dialog.agent-connect [data-step]:not([hidden]) { display: grid; gap: 14px; }
dialog.agent-connect [data-step="script"]:not([hidden]) { gap: 10px; }
.agent-connect .newtoken-form .make { gap: var(--openbelt-space-md); }
.choice-list { border: 1px solid var(--openbelt-color-border); border-radius: 13px; corner-shape: round; overflow: hidden; background: var(--openbelt-color-surface); }
.choice-row { display: flex; align-items: center; gap: 12px; width: 100%; padding: 13px 14px; border: 0; background: transparent; color: inherit; text-align: left; text-decoration: none; cursor: pointer; transition: background-color 120ms var(--openbelt-ease), transform 90ms ease; }
.choice-row + .choice-row { border-top: 1px solid var(--openbelt-color-border); }
.choice-row:hover { background: var(--openbelt-color-subtle); }
.choice-row:active { transform: scale(0.995); }
.choice-row:focus-visible { outline: var(--openbelt-focus-ring); outline-offset: -2px; }
.choice-row-ic { display: inline-grid; place-items: center; width: 34px; height: 34px; border-radius: 9px; corner-shape: round; flex: none; background: light-dark(#fff, var(--openbelt-color-subtle)); color: var(--openbelt-color-primary); box-shadow: light-dark(0 0 0 1px rgb(0 0 0 / 0.06), inset 0 0 0 1px var(--openbelt-color-border)); }
.choice-row-ic .icon { width: 16px; height: 16px; stroke-width: 1.75; }
.choice-row-txt { flex: 1; min-width: 0; display: grid; gap: 1px; }
.choice-row-txt b { font: 590 14.5px/1.25 var(--openbelt-font-body); color: var(--openbelt-color-primary); }
.choice-row-txt span { font: var(--openbelt-type-body-sm); color: var(--openbelt-color-muted); }
.choice-row > .icon { width: 15px; height: 15px; flex: none; color: var(--openbelt-color-muted); }
.choice-list.compact .choice-row { padding: 10px 13px; gap: 11px; }
.choice-list.compact .choice-row b { flex: 1; min-width: 0; font: 550 14px/1.25 var(--openbelt-font-body); }
.choice-list.compact .agent-mark { --size: 24px; border-radius: 6px; corner-shape: round; background: light-dark(#fff, var(--openbelt-color-subtle)); box-shadow: light-dark(0 0 0 1px rgb(0 0 0 / 0.06), inset 0 0 0 1px var(--openbelt-color-border)); }
.choice-list.compact .agent-mark svg, .choice-list.compact .agent-mark .icon { width: 13px; height: 13px; }
.agent-connect .step-back-bar { display: flex; align-items: center; justify-content: space-between; margin: -4px 0 -6px; }
.agent-connect .step-back { display: inline-flex; align-items: center; gap: 4px; padding: 4px 0; border: 0; background: none; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); font-weight: 500; cursor: pointer; }
.agent-connect .step-back:hover { color: var(--openbelt-color-primary); }
.agent-connect .step-back .icon { width: 15px; height: 15px; }
.agent-connect [data-step] > header { display: flex; align-items: center; justify-content: space-between; gap: var(--openbelt-space-xs); }
.agent-connect [data-step] > header.with-sub { align-items: flex-start; }
.agent-connect .step-head-stack { display: grid; gap: 3px; min-width: 0; }
.agent-connect .step-head-stack > h2:has(.agent-mark) { display: flex; align-items: center; gap: 9px; }
.agent-connect .step-head-stack > h2 .agent-mark { --size: 28px; border-radius: 7px; corner-shape: round; background: light-dark(#fff, var(--openbelt-color-subtle)); box-shadow: light-dark(0 0 0 1px rgb(0 0 0 / 0.06), inset 0 0 0 1px var(--openbelt-color-border)); }
.agent-connect .step-head-stack > h2 .agent-mark svg { width: 15px; height: 15px; }
.agent-connect h2 { margin: 0; font: var(--openbelt-type-h4); letter-spacing: var(--openbelt-tracking-h4); }
.agent-connect .step-sub, .agent-connect .why { margin: 0; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
.agent-connect .code-box { padding: 12px 14px; border: 1px solid var(--openbelt-color-border); border-radius: 12px; corner-shape: round; background: var(--openbelt-color-surface); font: var(--openbelt-type-mono-sm); line-height: 1.55; color: var(--openbelt-color-primary); white-space: pre-wrap; word-break: break-word; user-select: all; }
.agent-connect .code-box.prompt-text { font: 430 13.5px/1.5 var(--openbelt-font-body); }
.agent-connect .end { display: flex; justify-content: flex-end; gap: var(--openbelt-space-xs); margin-top: 2px; }
.agent-connect .end .btn .icon { width: 15px; height: 15px; }
.agent-connect .lbl, .made-tabs .lbl { margin: 0; color: var(--openbelt-color-muted); font: var(--openbelt-type-label); }
.made-panel .copy-field code { white-space: pre-wrap; }
.agent-mark.key .icon { width: 50%; height: 50%; }
@media (max-width: 740px) {
  dialog.agent-connect, dialog.agent-connect:has([data-step="script"]:not([hidden])) { width: 100%; padding: 20px 18px 26px; }
  .choice-row { padding: 14px; }
  .choice-list.compact .choice-row { padding: 12px 14px; }
  .agent-connect .end { flex-direction: column-reverse; align-items: stretch; }
  .agent-connect .end .btn { width: 100%; height: 40px; }
}`

/** The shared Connect an agent sheet (Home and Settings -> Agents): two-row picker -> prompt preview or agent CLI commands / API token. */
export const agentConnectDialog = (
  origin: string,
  address: string,
  tokenStep?: SafeHtml,
): SafeHtml => {
  const commands = AGENT_COMMANDS(address)
  const botSvg = renderHtml(icon("bot"))
  const prompt = connectPrompt(origin)
  // Claude Code and Pi send a token over plain http only to the host localhost.
  const needsToken = address.startsWith("http://") && new URL(address).hostname !== "localhost"

  const viaHttp = (id: string): SafeHtml =>
    needsToken && (id === "claude" || id === "pi")
      ? html`<span class="small muted"
          >${id === "claude" ? "Claude Code" : "Pi"} needs HTTPS or localhost. Use a token.</span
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

  const backTo = (step: string): SafeHtml =>
    html`<div class="step-back-bar">
      <button class="step-back" type="button" data-step-to="${step}">
        ${icon("chevronLeft")}Back</button
      >${close}
    </div>`

  const tokenRow =
    tokenStep !== undefined
      ? html`<button type="button" class="choice-row" data-step-to="script">
          <span class="agent-mark key" aria-hidden="true">${icon("key")}</span
          ><b>API token</b>${icon("chevronRight")}
        </button>`
      : html`<a class="choice-row" href="/agents"
          ><span class="agent-mark key" aria-hidden="true">${icon("key")}</span
          ><b>API token</b>${icon("chevronRight")}</a
        >`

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
      <div class="choice-list">
        <button type="button" class="choice-row" data-step-to="prompt">
          <span class="choice-row-ic" aria-hidden="true">${icon("messageSquare")}</span>
          <span class="choice-row-txt">
            <b>Use a setup prompt</b>
            <span>Paste into Claude Code, Codex, or Cursor</span>
          </span>
          ${icon("chevronRight")}
        </button>
        <button type="button" class="choice-row" data-step-to="commands">
          <span class="choice-row-ic" aria-hidden="true">${icon("terminal")}</span>
          <span class="choice-row-txt">
            <b>Run a command</b>
            <span>CLI setup or API tokens</span>
          </span>
          ${icon("chevronRight")}
        </button>
      </div>
    </div>
    <div data-step="prompt" hidden>
      ${backTo("pick")}
      <header class="with-sub">
        <div class="step-head-stack">
          ${headingHtml("h2", "Use a setup prompt", sub("Paste into Claude Code, Codex, or Cursor."), { cls: "step-sub" })}
        </div>
      </header>
      <div class="code-box prompt-text">${prompt}</div>
      <div class="end">
        <button class="btn btn-ghost" type="button" data-close>Done</button
        ><button
          class="btn btn-primary"
          type="button"
          data-copy="${prompt}"
          aria-label="Copy prompt"
        >
          ${icon("copy")}<span>Copy prompt</span>
        </button>
      </div>
    </div>
    <div data-step="commands" hidden>
      ${backTo("pick")}
      <header class="with-sub">
        <div class="step-head-stack">
          ${headingHtml("h2", "Run a command", sub("Choose your agent."), { cls: "step-sub" })}
        </div>
      </header>
      <div class="choice-list compact">
        ${commands.map(
          ([id, name]) =>
            html`<button type="button" class="choice-row" data-step-to="${id}">
              ${rawHtml(agentMark(name, botSvg))}<b>${name}</b>${icon("chevronRight")}
            </button>`,
        )}${tokenRow}
      </div>
    </div>
    ${commands.map(
      ([id, name, command]) =>
        html`<div data-step="${id}" hidden>
          ${backTo("commands")}
          <header class="with-sub">
            <div class="step-head-stack">
              ${headingHtml(
                "h2",
                html`${rawHtml(agentMark(name, botSvg))}<span>${name}</span>`,
                sub("Run this in your terminal, then sign in."),
                { cls: "step-sub" },
              )}
            </div>
          </header>
          <div class="code-box">${command}</div>
          ${viaHttp(id)}
          <div class="end">
            <button class="btn btn-ghost" type="button" data-close>Done</button
            ><button
              class="btn btn-primary"
              type="button"
              data-copy="${command}"
              aria-label="Copy command"
            >
              ${icon("copy")}<span>Copy command</span>
            </button>
          </div>
        </div>`,
    )}${
      tokenStep === undefined
        ? ""
        : html`<div data-step="script" class="newtoken-form" hidden>
            ${backTo("commands")}
            <header class="with-sub">
              <div class="step-head-stack">
                ${headingHtml("h2", "New token", sub("For scripts or CI without sign-in."), { cls: "why" })}
              </div>
            </header>
            ${tokenStep}
          </div>`
    }
  </dialog>`
}
