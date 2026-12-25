import baseCss from "../../../../../../../brand/css/base.css" with { type: "text" }
import componentsCss from "../../../../../../../brand/css/components.css" with { type: "text" }
import logoCss from "../../../../../../../brand/css/logo.css" with { type: "text" }
import tokensCss from "../../../../../../../brand/css/tokens.css" with { type: "text" }
import { appIconSvg } from "@openbelt/model/app-icons"
import { AVATAR_CSS, colorOfName } from "../../../../lib/colors.ts"
import { connectionLabel, headingHtml, icon } from "../../../../web/home/index.ts"
import { FOOT_LOGO, markHtml } from "../../../../web/pages/shared.ts"
import { ALONE } from "../../../../web/pages/styles.ts"
import { FAVICON_URL } from "../../../../web/ui/favicon.ts"
import { FONTS_CSS } from "../../../../web/ui/fonts.ts"
import { html, joinHtml, rawHtml, renderHtml, type SafeHtml } from "../../../../web/ui/html.ts"
import { MARK_CSS } from "../../../../web/ui/marks.ts"
import { THEME_SCRIPT } from "../../../../web/ui/theme.ts"

const OWNER_SCHED_CSS = `
main.alone.os{max-width:25.5rem;gap:16px}
.os-hdr{display:flex;flex-direction:column;align-items:center;gap:5px;margin-bottom:4px}
.os-emblem{position:relative;width:58px;height:58px;margin:0 auto 6px;display:grid;place-items:center}
.os-emblem .app-tile{--size:52px;border-radius:14px;font-size:22px;font-weight:600;box-shadow:0 2px 10px rgb(0 0 0 / 0.14)}
.os-emblem .app-tile > svg{width:24px;height:24px}
.os-orbit{position:absolute;right:-2px;bottom:-2px;width:24px;height:24px;border-radius:999px;background:var(--openbelt-color-surface);border:1.5px solid var(--openbelt-color-border-strong);color:var(--openbelt-color-primary);display:grid;place-items:center;box-shadow:0 2px 6px rgb(0 0 0 / 0.12)}
.os-orbit .icon{width:13px;height:13px}
.os-kicker{margin:-2px 0 2px;font:600 13px/1.25 var(--openbelt-font-body);color:var(--openbelt-color-muted);letter-spacing:-0.005em}
.os-body{display:flex;flex-direction:column;align-items:stretch;text-align:left;width:100%}
.os-sec{margin:18px 0 8px;padding:0 2px;font:400 12.5px/1.35 var(--openbelt-font-body);color:var(--openbelt-color-muted)}
.os-sec b{color:var(--openbelt-color-primary);font-weight:500}
.os-perms{display:flex;flex-direction:column;gap:10px}
.os-node{display:flex;align-items:center;gap:12px;padding:12px 14px;border-radius:var(--openbelt-radius-md);border:1px solid var(--openbelt-color-border);background:var(--openbelt-color-surface)}
.os-ic{width:34px;height:34px;border-radius:10px;display:grid;place-items:center;flex:none;background:var(--openbelt-color-subtle);color:var(--openbelt-color-primary);overflow:hidden}
.os-ic .icon{width:18px;height:18px}
.os-ic.clock{color:#3b82f6;background:color-mix(in srgb,#3b82f6 12%,transparent)}
.os-ic.ai{color:#8b5cf6;background:color-mix(in srgb,#8b5cf6 12%,transparent)}
.os-ic .mark{display:grid;place-items:center;width:34px;height:34px;border-radius:10px;font-size:15px;font-weight:600}
.os-text{display:grid;gap:2px;min-width:0}
.os-text strong{font:600 14px/1.3 var(--openbelt-font-body);color:var(--openbelt-color-primary)}
.os-text span{font:400 12.5px/1.4 var(--openbelt-font-body);color:var(--openbelt-color-muted);overflow-wrap:anywhere}
.os-text code{font:var(--openbelt-type-mono-sm);color:var(--openbelt-color-primary)}
.os-well{border-radius:var(--openbelt-radius-md);border:1px solid var(--openbelt-color-border);background:var(--openbelt-color-surface);overflow:hidden}
.os-well-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:11px 14px 9px;border-bottom:1px solid var(--openbelt-color-border)}
.os-well-head strong{font:600 13.5px/1.3 var(--openbelt-font-body);color:var(--openbelt-color-primary)}
.os-well-badge{font:500 11.5px/1.2 var(--openbelt-font-body);color:var(--openbelt-color-muted);padding:2px 7px;border-radius:999px;background:var(--openbelt-color-subtle);white-space:nowrap}
.os-well-list.is-scroll{max-height:172px;overflow-y:auto;scrollbar-width:thin}
.os-well-row{border-bottom:1px solid color-mix(in srgb,var(--openbelt-color-border) 65%,transparent)}
.os-well-row:last-child{border-bottom:0}
.os-well-row > summary{list-style:none;cursor:pointer;display:flex;align-items:center;gap:10px;padding:8px 14px;min-height:43px;box-sizing:border-box;user-select:none}
.os-well-row > summary::-webkit-details-marker{display:none}
.os-well-row > summary:hover{background:color-mix(in srgb,var(--openbelt-color-subtle) 55%,transparent)}
.os-well-ic{width:26px;height:26px;border-radius:8px;display:grid;place-items:center;flex:none;background:var(--openbelt-color-subtle);color:var(--openbelt-color-primary);overflow:hidden}
.os-well-ic .mark{display:grid;place-items:center;width:26px;height:26px;border-radius:8px;font-size:12px;font-weight:600}
.os-well-name{font:500 13px/1.3 var(--openbelt-font-body);color:var(--openbelt-color-primary);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.os-well-ct{font:400 12px/1.2 var(--openbelt-font-body);color:var(--openbelt-color-muted);display:inline-flex;align-items:center;gap:3px;white-space:nowrap}
.os-chev{width:13px;height:13px;transition:transform 150ms ease}
.os-well-row[open] > summary .os-chev,.os-one-acc[open] > summary .os-chev{transform:rotate(180deg)}
.os-well-tools{padding:0 14px 10px 50px;display:flex;flex-wrap:wrap;gap:4px}
.os-tool-pill{display:inline-block;padding:1px 6px;border-radius:5px;background:var(--openbelt-color-subtle);font:var(--openbelt-type-mono-sm);font-size:12px;color:var(--openbelt-color-muted)}
.os-well-foot{border-top:1px solid var(--openbelt-color-border);padding:7px 14px;font:400 11.5px/1.2 var(--openbelt-font-body);color:var(--openbelt-color-muted);text-align:center;background:color-mix(in srgb,var(--openbelt-color-subtle) 45%,transparent)}
.os-one-acc{border-radius:var(--openbelt-radius-md);border:1px solid var(--openbelt-color-border);background:var(--openbelt-color-surface);overflow:hidden}
.os-one-acc > summary{list-style:none;cursor:pointer;display:flex;align-items:center;gap:12px;padding:12px 14px;user-select:none}
.os-one-acc > summary::-webkit-details-marker{display:none}
.os-one-acc > summary:hover{background:color-mix(in srgb,var(--openbelt-color-subtle) 55%,transparent)}
.os-one-acc .os-chev{margin-left:auto;color:var(--openbelt-color-muted);flex:none}
.os-one-acc .os-well-tools{padding:0 14px 12px 60px}
.os-form{margin-top:12px;display:grid;gap:10px;width:100%}
.os-form .btn{width:100%;height:44px;justify-content:center}
.os-pair{display:grid;grid-template-columns:1fr 1fr;gap:var(--openbelt-space-xs);width:100%}
.os-cancel{display:inline-flex;align-items:center;justify-content:center;height:38px;border:0;background:none;color:var(--openbelt-color-muted);font:500 13px/1.3 var(--openbelt-font-body);text-decoration:none;border-radius:var(--openbelt-radius-sm)}
.os-cancel:hover{color:var(--openbelt-color-primary);background:var(--openbelt-color-subtle)}
`

const formatHour = (h: number, m: number) => {
  const period = h >= 12 ? "PM" : "AM"
  const hr = h % 12 === 0 ? 12 : h % 12

  return `${String(hr)}:${String(m).padStart(2, "0")} ${period}`
}

const describeCron = (cron: string) => {
  const parts = cron.trim().split(/\s+/)

  if (parts.length !== 5) return { label: cron, phrase: null }

  const [min = "", hour = "", dom = "", month = "", dow = ""] = parts

  if (dom === "*" && month === "*" && dow === "*") {
    if (min === "*" && hour === "*") return { label: "Every minute", phrase: "every minute" }

    const stepMin = /^\*\/(\d+)$/.exec(min)

    if (stepMin !== null && hour === "*") {
      const n = Number(stepMin[1])

      if (n === 1) return { label: "Every minute", phrase: "every minute" }

      return { label: `Every ${String(n)} minutes`, phrase: `every ${String(n)} minutes` }
    }

    if (min === "0" && hour === "*") return { label: "Every hour", phrase: "every hour" }

    const stepHr = /^\*\/(\d+)$/.exec(hour)

    if (min === "0" && stepHr !== null) {
      const n = Number(stepHr[1])

      if (n === 1) return { label: "Every hour", phrase: "every hour" }

      return { label: `Every ${String(n)} hours`, phrase: `every ${String(n)} hours` }
    }

    if (/^\d+$/.test(min) && /^\d+$/.test(hour)) {
      const t = formatHour(Number(hour), Number(min))

      return { label: `Daily at ${t}`, phrase: `daily at ${t}` }
    }
  }

  if (dom === "*" && month === "*" && dow === "1-5" && /^\d+$/.test(min) && /^\d+$/.test(hour)) {
    const t = formatHour(Number(hour), Number(min))

    return { label: `Weekdays at ${t}`, phrase: `weekdays at ${t}` }
  }

  return { label: cron, phrase: null }
}

const shortTimezone = (tz: string) => {
  if (tz === "UTC" || tz === "Etc/UTC") return "UTC"

  const city = tz.split("/").at(-1)?.replaceAll("_", " ")

  return city === undefined || city === "" ? tz : `${city} time`
}

const plural = (n: number, word: string) => `${String(n)} ${word}${n === 1 ? "" : "s"}`

const groupTools = (tools: ReadonlyArray<string>) => {
  const grouped = new Map<string, Array<string>>()

  for (const qualified of tools) {
    const dot = qualified.indexOf(".")

    if (dot <= 0) continue

    const conn = qualified.slice(0, dot)
    const tool = qualified.slice(dot + 1)
    const list = grouped.get(conn)

    if (list === undefined) grouped.set(conn, [tool])
    else list.push(tool)
  }

  return [...grouped.entries()]
}

const connectionsCard = (grouped: ReadonlyArray<readonly [string, ReadonlyArray<string>]>) => {
  if (grouped.length === 0) return null

  const first = grouped[0]

  if (grouped.length === 1 && first !== undefined) {
    const [conn, toolNames] = first
    const label = connectionLabel(conn)

    if (toolNames.length <= 3) {
      return html`<div class="os-node">
        <span class="os-ic">${markHtml({ connection: conn }, label, undefined)}</span>
        <div class="os-text">
          <strong>Uses your ${label}</strong>
          <span>${toolNames.join(", ")}</span>
        </div>
      </div>`
    }

    return html`<details class="os-one-acc">
      <summary>
        <span class="os-ic">${markHtml({ connection: conn }, label, undefined)}</span>
        <div class="os-text">
          <strong>Uses your ${label}</strong>
          <span>${plural(toolNames.length, "tool")}</span>
        </div>
        ${icon("chevronDown", "icon os-chev")}
      </summary>
      <div class="os-well-tools">
        ${joinHtml(
          toolNames.map((t) => html`<span class="os-tool-pill">${t}</span>`),
          "",
        )}
      </div>
    </details>`
  }

  const totalTools = grouped.reduce((sum, [, list]) => sum + list.length, 0)
  const scrollable = grouped.length > 4

  return html`<div class="os-well">
    <div class="os-well-head">
      <strong>Uses ${String(grouped.length)} of your connections</strong>
      <span class="os-well-badge">${plural(totalTools, "tool")}</span>
    </div>
    <div class="os-well-list${scrollable ? " is-scroll" : ""}">
      ${joinHtml(
        grouped.map(([conn, toolNames]) => {
          const label = connectionLabel(conn)

          return html`<details class="os-well-row">
            <summary>
              <span class="os-well-ic">${markHtml({ connection: conn }, label, undefined)}</span>
              <span class="os-well-name">${label}</span>
              <span class="os-well-ct"
                >${plural(toolNames.length, "tool")} ${icon("chevronDown", "icon os-chev")}</span
              >
            </summary>
            <div class="os-well-tools">
              ${joinHtml(
                toolNames.map((t) => html`<span class="os-tool-pill">${t}</span>`),
                "",
              )}
            </div>
          </details>`
        }),
        "",
      )}
    </div>
    ${
      scrollable
        ? html`<div class="os-well-foot">Scroll for ${String(grouped.length - 4)} more</div>`
        : ""
    }
  </div>`
}

export const ownerSchedulePage = (p: {
  readonly app: string
  readonly fn: string
  readonly email: string
  readonly color: string | null
  readonly icon: string | null
  readonly cron: string
  readonly timezone: string
  readonly tools: ReadonlyArray<string>
  readonly aiEnabled: boolean
  readonly aiFunctions: ReadonlyArray<string>
  readonly codeDigest: string
  readonly epoch: number
  readonly approved: boolean
  readonly form: string
  readonly back: string
}) => {
  const cadence = describeCron(p.cron)

  const tileColor =
    p.color !== null && /^#[0-9a-f]{6}$/i.test(p.color) ? p.color : colorOfName(p.app)

  const appSvg = p.icon === null ? null : appIconSvg(p.icon)

  const headline = p.approved
    ? cadence.phrase === null
      ? "Runs on a schedule"
      : `Runs ${cadence.phrase}`
    : cadence.phrase === null
      ? "Run on a schedule?"
      : `Run ${cadence.phrase}?`

  const grouped = groupTools(p.tools)
  const connCard = connectionsCard(grouped)

  const permCards: Array<SafeHtml> = []

  if (connCard !== null) permCards.push(connCard)

  if (p.aiEnabled) {
    permCards.push(
      html`<div class="os-node">
        <span class="os-ic ai">${icon("sparkles")}</span>
        <div class="os-text">
          <strong>Uses your personal AI</strong>
          <span
            >${
              p.aiFunctions.length === 0
                ? "No tool functions"
                : `App database only (${p.aiFunctions.join(", ")})`
            }</span
          >
        </div>
      </div>`,
    )
  }

  return renderHtml(
    html`<!doctype html>
      <html lang="en" data-theme="system">
        <head>
          <script>
            ${rawHtml(THEME_SCRIPT)}
          </script>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
          <meta name="referrer" content="same-origin" />
          <title>Approve personal schedule · ${p.app} · OpenBelt</title>
          <link rel="icon" href="${FAVICON_URL}" type="image/svg+xml" />
          <style>
            ${rawHtml(FONTS_CSS)}${rawHtml(tokensCss)}${rawHtml(baseCss)}${rawHtml(componentsCss)}${rawHtml(AVATAR_CSS)}${rawHtml(MARK_CSS)}${rawHtml(logoCss)}${rawHtml(ALONE)}${rawHtml(OWNER_SCHED_CSS)}
          </style>
        </head>
        <body>
          <main class="alone os">
            <header class="os-hdr">
              <div class="os-emblem">
                <span class="app-tile" style="--tile:${tileColor}" aria-hidden="true"
                  >${appSvg === null ? p.app.slice(0, 1).toUpperCase() : rawHtml(appSvg)}</span
                >
                <span class="os-orbit" aria-hidden="true">${icon("clock")}</span>
              </div>
              <p class="os-kicker">${p.app}</p>
              ${headingHtml("h1", headline)}
            </header>
            <div class="os-body">
              <div class="os-node">
                <span class="os-ic clock">${icon("clock")}</span>
                <div class="os-text">
                  <strong>${cadence.label}</strong>
                  <span>Runs <code>${p.fn}</code> · ${shortTimezone(p.timezone)}</span>
                </div>
              </div>
              <p class="os-sec">
                ${p.approved ? "Approved as" : "Uses your credentials as"} <b>${p.email}</b>
              </p>
              ${
                permCards.length > 0
                  ? html`<div class="os-perms">${joinHtml(permCards, "")}</div>`
                  : ""
              }
            </div>
            <form class="os-form" method="POST">
              <input type="hidden" name="form" value="${p.form}" />
              <input type="hidden" name="codeDigest" value="${p.codeDigest}" />
              <input type="hidden" name="epoch" value="${String(p.epoch)}" />
              ${
                p.approved
                  ? html`<div class="os-pair">
                        <button
                          class="btn btn-secondary"
                          type="submit"
                          name="decision"
                          value="revoke"
                        >
                          Revoke
                        </button>
                        <button
                          class="btn btn-primary"
                          type="submit"
                          name="decision"
                          value="approve"
                        >
                          Re-approve
                        </button>
                      </div>
                      <a class="os-cancel" href="${p.back}">Back to ${p.app}</a>`
                  : html`<button
                        class="btn btn-primary"
                        type="submit"
                        name="decision"
                        value="approve"
                      >
                        Turn on schedule
                      </button>
                      <a class="os-cancel" href="${p.back}">Cancel</a>`
              }
            </form>
            ${FOOT_LOGO}
          </main>
        </body>
      </html>`,
  )
}
