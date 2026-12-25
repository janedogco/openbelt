import { accountSlot, accountScript, accountCss } from "../../../../web/home/ai-accounts.ts"
import * as Predicate from "effect/Predicate"
import * as Effect from "effect/Effect"
import type { PersonId, Workspace, Refused } from "@openbelt/model"
import { headingHtml, icon } from "../../../../web/home/icons.ts"
import { html } from "../../../../web/ui/html.ts"
import WorkspaceDO from "../../../../objects/workspace/index.ts"
import type { SettingsSlot } from "../../../contracts/index.ts"
import type { Entry } from "./actor.ts"
import type { Rule } from "./config.ts"
import type { Draft } from "./personal.ts"
import { automationsManifest } from "./manifest.ts"
import { css, script } from "./style.ts"

const path = "/settings/automations"

const names = {
  agent: "Agent",
  threshold: "Temperature rule",
}

const labels = new Map(
  Object.entries({
    on: "Switched on",
    off: "Switched off",
    held: "No change needed",
    stale: "Reading expired",
    duplicate: "Already processed",
    invalid: "Check the reading",
    complete: "Completed",
    failed: "Failed",
    waiting: "Scheduled",
    paused: "Paused",
    running: "Running",
    active: "Active",
    watching: "Watching",
    skipped: "Skipped",
  }),
)

const skipped = ["held", "stale", "duplicate", "invalid"]

const label = (s: string) => labels.get(s) ?? s

const providers = new Map(
  Object.entries({ opencode: "OpenCode Go", chatgpt: "ChatGPT", openai: "OpenAI" }),
)

const provider = (s: string) => providers.get(s) ?? s

const days = new Map(
  Object.entries({
    daily: "Daily",
    weekdays: "Weekdays",
    mon: "Mondays",
    tue: "Tuesdays",
    wed: "Wednesdays",
    thu: "Thursdays",
    fri: "Fridays",
    sat: "Saturdays",
    sun: "Sundays",
  }),
)

type Row = {
  id: string
  kind: Rule["kind"]
  name: string
  description: string
  sources: readonly string[]
  output: string | null
  collection: string | null
  paused: boolean
  live: Entry | null
  running: boolean
  status: string
  next: number | null
  timeZone: string
  at: string
  days: string
  model: string
  provider: string
  managed: boolean
  history: readonly Entry[]
}

type Load = (
  workspace: Workspace,
  owner: PersonId,
) => Effect.Effect<{ rows: readonly Row[]; draft: Draft | null }, Refused>

const title = (r: Row) => r.name || names[r.kind] + " · " + r.id

const when = (r: { at: string; days: string }) =>
  r.at ? days.get(r.days) + " at " + r.at : "When app data changes"

const stamp = (r: Row, ms: number) =>
  new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
    timeZone: r.timeZone,
  }).format(ms)

const duration = (ms?: number) =>
  ms === undefined ? "" : ms < 1000 ? ms + " ms" : Math.round(ms / 1000) + "s"

const marks = {
  threshold: "activity",
  agent: "bot",
} as const

const mark = (r: Row) => html`<span class="auto-mark ${r.kind}">${icon(marks[r.kind])}</span>`

const spinner = html`<span class="auto-spinner round" aria-hidden="true"></span>`

const badge = (s: string) =>
  html`<span class="auto-status ${s}"
    >${s === "running" ? spinner : icon(s === "failed" ? "circleX" : s === "paused" || s === "waiting" ? "clock" : s === "watching" ? "activity" : s === "skipped" ? "arrowRight" : "circleCheck")}${label(s)}</span
  >`

const result = (e: Entry) =>
  e.status === "running"
    ? (e.steps?.at(-1)?.name ?? "Starting")
    : (e.title ?? e.app ?? label(e.status))

const liveLink = (r: Row) => path + "?id=" + r.id + (r.live ? "&started=" + r.live.started : "")

const entries = (r: Row) => (r.live ? [r.live, ...r.history] : r.history)

const state = (r: Row) => {
  if (r.running) return "running"

  if (r.paused) return "paused"

  if (r.status === "failed") return "failed"

  if (r.kind === "threshold") return "watching"

  return r.status === "waiting" ? "waiting" : "active"
}

const outcome = (e: Entry) =>
  e.status === "running" || e.status === "paused"
    ? e.status
    : e.status === "failed"
      ? "failed"
      : skipped.includes(e.status)
        ? "skipped"
        : "complete"

const pair = (k: string, v: string) =>
  html`<div class="auto-pair"><span>${k}</span><b>${v}</b></div>`

const askBtn = (id = "") =>
  html`<a class="btn btn-secondary" href="${path}?ask=${id}">${icon("sparkles")}Ask agent</a>`

const shot = (e: Entry) => html`<img loading="lazy" alt="" src="/a/${e.app}/_shot" />`

const item = (r: Row) => {
  const last = r.live ?? r.history[0]

  return html`<a
    class="auto-row"
    data-state="${state(r)}"
    data-name="${title(r)}"
    href="${liveLink(r)}"
    >${mark(r)}
    <span class="auto-main"
      ><b>${title(r)}</b><small>${when(r)}</small
      ><small class="auto-mobile">${last ? result(last) : "No runs yet"}</small></span
    >
    <span class="auto-last"
      >${last ? result(last) : "No runs yet"}<small
        >${last ? stamp(r, last.updated) : ""}</small
      ></span
    >
    ${badge(state(r))}${icon("chevronRight")}</a
  >`
}

const runs = (rows: readonly Row[], all: boolean) => {
  const records = rows
    .flatMap((r) => entries(r).map((e) => ({ r, e })))
    .toSorted(
      (a, b) =>
        Number(b.e.status === "running") - Number(a.e.status === "running") ||
        b.e.updated - a.e.updated,
    )

  return html`<div class="auto-list">
      ${records.map(
        ({ r, e }) =>
          html`<a
            class="auto-row"
            data-row="${r.id}"
            data-state="${outcome(e)}"
            href="${path}?id=${r.id}&amp;${e.status === "running" ? "started" : "run"}=${e.updated}${all ? "&all=1" : ""}"
          >
            ${e.app ? shot(e) : mark(r)}<span class="auto-main"
              ><b>${all ? title(r) : result(e)}</b
              ><small
                >${e.manual ? "Manual · " : ""}${stamp(r, e.updated)} ·
                ${all ? result(e) : e.status === "running" ? "In progress" : duration(e.duration)}</small
              ></span
            >
            ${badge(outcome(e))}${icon("chevronRight")}</a
          >`,
      )}
    </div>
    <div class="auto-empty" ${records.length ? "hidden" : ""}>
      ${records.length ? "No runs match these filters." : "No runs yet."}
    </div>`
}

const filters = () =>
  html`<span class="select"
    ><select class="input" id="auto-state" aria-label="Filter results">
      <option value="">All results</option>
      <option value="running">Running</option>
      <option value="paused">Paused</option>
      <option value="complete">Completed</option>
      <option value="failed">Failed</option>
      <option value="skipped">Skipped</option></select
    >${icon("chevronDown")}</span
  >`

function overview(rows: readonly Row[], all: boolean) {
  return html`<nav class="tabs">
      <a href="${path}" aria-current="${all ? "false" : "page"}">Overview</a
      ><a href="${path}?runs=1" aria-current="${all ? "page" : "false"}">Runs</a>
    </nav>
    ${
      all
        ? html`<div class="auto-tools">
              <span class="select"
                ><select class="input" id="auto-scope" aria-label="Filter by automation">
                  <option value="">All automations</option>
                  ${rows.map((r) => html`<option value="${r.id}">${title(r)}</option>`)}</select
                >${icon("chevronDown")}</span
              >${filters()}
            </div>
            ${runs(rows, true)}`
        : rows.length
          ? html`<div class="auto-tools">
                <label class="find"
                  >${icon("search")}<input
                    type="search"
                    class="input"
                    id="auto-search"
                    placeholder="Search automations"
                    aria-label="Search automations"
                /></label>
                <span class="select"
                  ><select class="input" id="auto-state" aria-label="Filter status">
                    <option value="">All statuses</option>
                    <option value="active">Active</option>
                    <option value="running">Running</option>
                    <option value="failed">Failed</option>
                    <option value="watching">Watching</option>
                    <option value="waiting">Scheduled</option>
                    <option value="paused">Paused</option></select
                  >${icon("chevronDown")}</span
                >
              </div>
              <div class="auto-list">${rows.map(item)}</div>
              <div class="auto-empty" hidden>No automations match these filters.</div>`
          : html`<div class="auto-empty">
              You have no automations in this workspace.
              <a href="${path}?ask=">Ask an agent to schedule one.</a>
            </div>`
    }`
}

const back = (r?: Row, all = false) =>
  html`<a class="auto-back" href="${path}${all ? "?runs=1" : r ? "?id=" + r.id : ""}"
    >${icon("chevronLeft")}${all ? "All runs" : r ? title(r) : "All automations"}</a
  >`

const hidden = (form: string, id: string) =>
  html`<input type="hidden" name="form" value="${form}" /><input
      type="hidden"
      name="id"
      value="${id}"
    />`

function details(r: Row, form: string, collection: string) {
  return html`${back()}
    <div class="auto-title">
      ${mark(r)}${headingHtml("h2", title(r))}${r.live ? html`<a class="auto-job" href="${liveLink(r)}">${badge("running")}${icon("chevronRight")}</a>` : badge(state(r))}
    </div>
    <p class="auto-sub">
      ${when(r)}${r.at ? " · " + r.timeZone : ""}${r.next && !r.paused ? " · Next " + stamp(r, r.next) : ""}
    </p>
    <div class="auto-buttons">
      ${
        r.kind === "agent" && !r.paused
          ? html`<form class="auto-run" method="post" action="${path}/run">
              ${hidden(form, r.id)}
              <button class="btn btn-primary" ${r.running ? "disabled" : ""}>
                ${icon("play")}Run now
              </button>
            </form>`
          : ""
      }
      <form method="post" action="${path}/paused">
        ${hidden(form, r.id)}<input
          type="hidden"
          name="paused"
          value="${String(!r.paused)}"
        /><button class="btn btn-secondary">${r.paused ? "Resume" : "Pause"}</button>
      </form>
      ${r.managed ? askBtn(r.id) : ""}
    </div>
    ${r.managed && r.model ? accountSlot(form, r.id) : ""}
    <details class="auto-list">
      <summary>${icon("fileText")}Instructions and access ${icon("chevronDown")}</summary>
      <p>${r.description}</p>
      ${r.output ? pair("Output", r.output) : ""}${r.sources.map((url) => html`<p>${url}</p>`)}
      ${r.model && !r.managed ? pair("Model", provider(r.provider) + " · " + r.model) : ""}${r.collection ? pair("Collection", collection) : ""}${!r.managed ? pair("Managed by", "Server configuration") : ""}
    </details>
    <div class="auto-tools">${headingHtml("h3", "Runs")}${filters()}</div>
    ${runs([r], false)}`
}

const elapsed = (at: number, end?: number) =>
  end === undefined
    ? html`<span data-seconds="${Math.max(0, Math.floor((Date.now() - at) / 1000))}"></span>`
    : html`${duration(end - at)}`

function receipt(r: Row, e: Entry, all: boolean, form: string, collection: string) {
  const failed = e.status === "failed"
  const live = e.status === "running"
  const start = e.started ?? e.updated - (e.duration ?? 0)
  const steps = e.steps ?? []

  const events = steps.map((step, i) => {
    const last = i === steps.length - 1
    const end = steps[i + 1]?.at ?? (live ? undefined : e.updated)

    return html`<div class="auto-event">
      ${last && live ? spinner : icon(last && failed ? "circleX" : "circleCheck")}
      <div>${step.name}${step.detail ? html`<small>${step.detail}</small>` : ""}</div>
      <small>${elapsed(step.at, end)}</small>
    </div>`
  })

  const time = (at: number) =>
    new Intl.DateTimeFormat("en-US", { timeStyle: "medium", timeZone: r.timeZone }).format(at)

  return html`<div class="auto-receipt">
    <nav class="auto-crumb" aria-label="Breadcrumb">
      <a href="${path}">${icon("workflow")}Automations</a>
      ${all ? html`${icon("chevronRight")}<a href="${path}?runs=1">Runs</a>` : ""}
      ${icon("chevronRight")}<a href="${path}?id=${r.id}">${title(r)}</a>
    </nav>
    <div aria-live="polite">${headingHtml("h1", result(e))}</div>
    <div class="auto-info">
      ${badge(outcome(e))}
      ${live || e.duration !== undefined ? html`· ${elapsed(start, live ? undefined : e.updated)}` : ""}
      <button type="button" class="auto-expand" aria-expanded="false" aria-controls="auto-meta">
        Run details ${icon("chevronDown")}
      </button>
    </div>
    <div class="auto-list" id="auto-meta" hidden>
      ${pair("Started", (e.manual ? "Manual · " : "") + stamp(r, start))}
      ${e.attempt ? pair("Attempt", String(e.attempt)) : ""}
      ${collection && r.kind === "agent" ? pair("Collection", collection) : ""}
      ${e.model || (live && r.model) ? pair("Model", provider(e.provider ?? r.provider) + " · " + (e.model ?? r.model)) : ""}
      ${e.usage ? pair("Tokens", e.usage.input + " in · " + e.usage.output + " out") : ""}
    </div>
    <div class="auto-tabs">
      <button type="button" aria-pressed="true" aria-controls="auto-activity">Activity</button
      ><button type="button" aria-pressed="false" aria-controls="auto-log">Event log</button>
    </div>
    <div class="auto-list" id="auto-activity">
      ${events}
      ${
        live
          ? ""
          : e.app
            ? html`<a class="auto-row" href="/_apps/${e.app}?run=1"
                >${shot(e)}<span class="auto-main"><b>${result(e)}</b><small>${e.app}</small></span
                >${e.action || "Open"}${icon("externalLink")}</a
              >`
            : html`<p>${e.reason ?? e.output ?? result(e)}</p>`
      }
      ${failed && e === r.history[0] && !r.paused && !r.running ? html`<form class="auto-retry" method="post" action="${path}/retry">${hidden(form, r.id)}<input type="hidden" name="updated" value="${e.updated}" /><button class="btn btn-primary">${icon("refreshCw")}Retry run</button></form>` : ""}
    </div>
    <div class="auto-list" id="auto-log" hidden>
      ${pair(time(start), e.manual ? "Manual start" : "Started")}
      ${steps.map((s) => pair(time(s.at), s.name + (s.detail ? " · " + s.detail : "")))}
      ${live ? "" : pair(time(e.updated), label(e.status) + (e.reason ? " · " + e.reason : e.app ? " · " + e.app : ""))}
    </div>
    <details class="auto-list">
      <summary>${icon("fileText")}Instructions for this run ${icon("chevronDown")}</summary>
      <p>${e.instructions ?? r.description}</p>
    </details>
  </div>`
}

function askPage(form: string, r: Row | undefined, draft: Draft | null) {
  const plan = draft?.plan

  return html`${back(r)}
    <div class="auto-title">${icon("sparkles")}${headingHtml("h2", "Ask agent")}</div>
    ${r ? html`<p>${title(r)} · ${when(r)}</p>` : ""}
    ${
      draft && plan
        ? html`<div class="auto-message">${draft.message}</div>
            <div class="auto-list">
              ${pair("Name", plan.name)}${pair("When", when(plan) + " · " + plan.timeZone)}${pair("Model", provider(plan.provider) + " · " + plan.model)}${pair("Output", plan.output)}${pair("Save to", plan.collection || "Run history")}
              <p>${plan.instructions}</p>
              ${plan.sources?.map((url) => html`<p>${url}</p>`)}
            </div>
            <p>Reply yes to save, or describe a change.</p>`
        : html`<p class="auto-sub">
            Use your personal AI connection. <a href="/_ai/connect">Connect AI</a>
          </p>`
    }
    <form class="auto-prompt" method="post" action="${path}/ask">
      ${hidden(form, r?.id ?? "")}<input
        type="hidden"
        name="draft"
        value="${draft?.token ?? ""}"
      /><input type="hidden" name="timeZone" value="${plan?.timeZone ?? r?.timeZone ?? ""}" />
      <textarea
        rows="3"
        name="message"
        aria-label="Message the agent"
        required
        maxlength="2500"
        placeholder="${plan ? "Reply or change the plan…" : r ? "What should change?" : "What would you like to automate?"}"
      ></textarea>
      <button class="btn btn-primary" type="submit">Send ${icon("arrowRight")}</button>
    </form>`
}

export function settings(load: Load): SettingsSlot {
  return {
    nav: {
      place: "slot:automations",
      slug: "automations",
      name: "Automations",
      href: path,
      glyph: "workflow",
      admin: false,
    },
    adminOnly: false,
    actions: Object.keys(automationsManifest.settingsActionParity),
    navVisible: () => Effect.succeed(true),
    decodeAction: (action, f) => {
      const id = f["id"] ?? ""

      if (action === "automations/run") return { route: "me/automations/run", body: { id } }

      if (action === "automations/retry")
        return { route: "me/automations/retry", body: { id, updated: Number(f["updated"]) } }

      if (action === "automations/ask")
        return {
          route: "me/automations/ask",
          body: {
            id,
            message: f["message"] ?? "",
            draft: f["draft"] ?? "",
            timeZone: f["timeZone"] ?? "",
          },
        }
      const paused = f["paused"]

      if (paused !== "true" && paused !== "false") return undefined

      return { route: "me/automations/paused", body: { id, paused: paused === "true" } }
    },
    noticeFor: (action, _fields, answer) => {
      const draft = answer["draft"]
      const id = answer["id"]
      const started = answer["started"]

      return {
        ok: true,
        message: draft
          ? "Review the proposed automation."
          : action === "automations/ask"
            ? "Automation saved."
            : action === "automations/run"
              ? "Run queued."
              : action === "automations/retry"
                ? "Retry queued."
                : answer["paused"]
                  ? "Automation paused."
                  : "Automation resumed.",
        made: null,
        go:
          path +
          (Predicate.isString(draft)
            ? "?ask=&draft=" + encodeURIComponent(draft)
            : "?id=" +
              encodeURIComponent(Predicate.isString(id) ? id : "") +
              (Predicate.isNumber(started) ? "&started=" + started : "")),
      }
    },
    renderPage: Effect.fn("automations.settings")(function* (host) {
      const chrome = yield* host.loadChrome()
      const { workspace, viewer, url, notice } = host
      const holder = (yield* WorkspaceDO).getByName(workspace.id)

      const who =
        viewer && !viewer.viewedBy
          ? yield* holder
              .whoami(workspace.name, viewer.email)
              .pipe(Effect.orElseSucceed(() => null))
          : null

      const person = who?.person.status === "active" ? who.person : null
      const { rows, draft } = person ? yield* load(workspace, person.id) : { rows: [], draft: null }
      const form = yield* chrome.formToken()
      const query = url.searchParams
      const ask = query.has("ask") || url.pathname.endsWith("/ask")
      const id = query.get(ask ? "ask" : "id")
      const row = rows.find((r) => r.id === id)

      const e =
        row && !ask
          ? entries(row).find((h) =>
              query.has("started")
                ? h.started === Number(query.get("started"))
                : h.updated === Number(query.get("run")),
            )
          : undefined

      const collection =
        person && row?.collection
          ? ((yield* holder.appCollections(person.email, { id: row.collection }, [])).list[0]
              ?.name ?? "Missing collection")
          : ""

      const main = !row && !ask

      const live = e
        ? e.status === "running"
          ? String(e.steps?.at(-1)?.at) + result(e)
          : ""
        : ask
          ? ""
          : (row ? [row] : rows).flatMap((r) => (r.live ? [r.live.started] : [])).join(",")

      const content =
        ask && person
          ? askPage(form, row, draft && query.get("draft") === draft.token ? draft : null)
          : row
            ? e
              ? receipt(row, e, query.has("all"), form, collection)
              : details(row, form, collection)
            : overview(rows, query.has("runs"))

      return chrome.renderFrame({
        title: e && row ? title(row) + " · Automations · OpenBelt" : "Automations · OpenBelt",
        css: css + accountCss,
        script: script + "\n" + accountScript,
        address: "",
        nav: person?.role === "admin" ? "admin" : "member",
        here: "slot:automations",
        actionHtml: e ? undefined : main && person ? askBtn().value : "",
        bodyHtml: html`<div
          class="auto-page ${main ? "" : "auto-detail"}"
          data-run-progress="${live}"
        >
          ${notice && !(e && notice.ok) ? html`<div class="notice ${notice.ok ? "notice-success" : "notice-error"}" role="status">${notice.message}</div>` : ""}${content}
        </div>`.value,
      })
    }),
  }
}
