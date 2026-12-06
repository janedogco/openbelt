import * as Match from "effect/Match"
import { headingHtml, icon, sub } from "../home/index.ts"
import { html } from "../ui/html.ts"
import { catalogEntries, type Provider, providerById } from "../../connections/providers.ts"
import { appSteps, clientFields } from "./connection.ts"
import { connectionsImportPage } from "./connections-import.ts"
import { groupsPage } from "./groups.ts"
import { shell } from "./layout.ts"
import { peoplePage, syncPage } from "./people.ts"
import {
  choices,
  crumbs,
  FIND_SCRIPT,
  form,
  levelChoices,
  markHtml,
  noMatch,
  saidHtml,
} from "./shared.ts"
import type { Notice, SettingsTop, WorkspaceData, WorkspacePage } from "./types.ts"

const catalogPage = (workspace: string, top: SettingsTop, data: WorkspaceData) => {
  const added = new Set(data.connections.map((c) => c.connection))
  const entries = catalogEntries()

  const rows = entries
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .map((p) => {
      const there = added.has(p.id)
      const href = there ? `/connections/${p.id}` : `/admin/connections/add/${p.id}`

      return html`<a
        class="crow"
        href="${href}"
        data-provider="${p.id}"
        data-find="${`${p.name} ${p.maker ?? ""} ${p.about} ${p.id}`.toLowerCase()}"
        >${markHtml({ connection: p.id, provider: p.id }, p.name, undefined)}<span class="name"
          ><b>${p.name}</b><small>${p.about}</small></span
        >${there ? html`<span class="state is-success">Added</span>` : ""}${icon("chevronRight")}</a
      >`
    })

  const body = html`<div class="top">
      ${crumbs([
        ["Connections", "/connections?tab=workspace"],
        ["Add a connection", null],
      ])}
      <div class="head"><h1>Add a connection</h1></div>
    </div>
    <section id="catalog">
      <label class="find"
        >${icon("search")}<input
          class="input"
          id="find"
          type="search"
          placeholder="Search ${entries.length} services"
          autocomplete="off"
          aria-label="Search services"
      /></label>
      <div class="list">${rows}</div>
      ${noMatch("services")}
      <p class="small">
        Not here? <a href="/admin/connections/address">Add one by its address</a>.
      </p>
    </section>`

  return shell(workspace, top, "admin", "connections", body, "/admin/connections/add", FIND_SCRIPT)
}

const providerPage = (
  workspace: string,
  top: SettingsTop,
  origin: string,
  data: WorkspaceData,
  p: Provider,
  formToken: string,
  notice: Notice | null,
  fields: Readonly<Record<string, string>>,
) => {
  const taken = data.connections.some((c) => c.connection === p.id)
  const name = fields["name"] ?? (taken ? `${p.id}-2` : p.id)
  const maker = p.maker ?? p.name

  const chosenCredential =
    p.signIn === "none"
      ? "none"
      : (fields["credential"] ?? (p.credential === "workspace" ? "workspace" : "person"))

  const whose =
    p.signIn === "none"
      ? html``
      : choices(
          "credential",
          `Whose ${maker} account`,
          [
            [
              "person",
              "Each person connects their own",
              `Agents and apps see what that person sees in ${maker}.`,
            ],
            [
              "workspace",
              "One account for everyone",
              "An admin connects it once. Good for a shared bot account.",
            ],
          ],
          chosenCredential,
        )

  const workspaceKey =
    p.signIn !== "token"
      ? html``
      : html`<div
          class="field ws-key-field"
          data-ws-only${chosenCredential === "person" ? html` hidden` : ""}
        >
          <div class="key-label-row">
            <label for="ws-add-key">Workspace API key <span class="opt">Optional</span></label>
            <a class="key-help" href="${p.tokenAt}" target="_blank" rel="noopener noreferrer"
              >Get a key${icon("externalLink")}</a
            >
          </div>
          <input
            class="input"
            id="ws-add-key"
            name="token"
            type="password"
            autocomplete="off"
            placeholder="Paste ${maker} API key"
            ${chosenCredential === "person" ? html` disabled` : ""}
          />
          <span class="small">Leave blank to add later.</span>
        </div>`

  const registered = p.signIn === "oauth" && data.registered.includes(p.issuer.replace(/\/+$/, ""))

  const register =
    p.signIn !== "oauth" ||
    p.registration.kind !== "admin" ||
    data.platform.includes(p.issuer.replace(/\/+$/, ""))
      ? html``
      : registered
        ? html`<p class="small">It uses the ${maker} OAuth app your workspace already set up.</p>`
        : html`<section class="setup">
            <header>
              ${headingHtml("h2", `Register an OAuth app at ${maker}`, sub("Once per workspace. You can also do it later, on its page."))}
            </header>
            ${appSteps(origin, p, clientFields(fields["clientId"] ?? ""))}
          </section>`

  const named = taken || name !== p.id

  const nameField = named
    ? html`<label class="field"
        >Name<input
          class="input"
          name="name"
          required
          maxlength="30"
          pattern="[a-z][a-z0-9\\-]*"
          value="${name}"
          autocomplete="off"
          spellcheck="false"
        />${taken ? html`<span class="small">${p.name} is already added as ${p.id}. Add it again under another name, for a second account or workspace.</span>` : ""}</label
      >`
    : html``

  const inner = html`${nameField}${whose}${workspaceKey}${levelChoices(fields["everyone"] ?? p.level)}${register}
    <div class="actions">
      <button class="btn btn-primary" type="submit">Add ${p.name}</button
      ><a class="btn btn-secondary" href="/admin/connections/add">Cancel</a>
    </div>`

  const body = html`<div class="top">
      ${crumbs([
        ["Connections", "/connections?tab=workspace"],
        ["Add a connection", "/admin/connections/add"],
        [p.name, null],
      ])}
      <div class="head">
        ${headingHtml("h1", `Add ${p.name}`, p.note === undefined ? null : sub(p.note))}
      </div>
      ${saidHtml(notice, "")}
    </div>
    ${form("connections/add", formToken, named ? { provider: p.id } : { provider: p.id, name, c: name }, inner, "addform")}`

  return shell(workspace, top, "admin", "connections", body, `/admin/connections/add/${p.id}`)
}

const addressPage = (
  workspace: string,
  top: SettingsTop,
  formToken: string,
  notice: Notice | null,
  fields: Readonly<Record<string, string>>,
) => {
  const inner = html`<label class="field"
      >Name<input
        class="input"
        name="name"
        required
        maxlength="30"
        pattern="[a-z][a-z0-9\\-]*"
        title="Lowercase letters, digits and dashes, starting with a letter"
        placeholder="team-wiki"
        value="${fields["name"] ?? ""}"
        autocomplete="off"
        spellcheck="false"
    /></label>
    <label class="field"
      >MCP address<input
        class="input"
        name="url"
        type="url"
        required
        placeholder="https://mcp.example.com/mcp"
        value="${fields["url"] ?? ""}"
        autocomplete="off"
        spellcheck="false"
    /></label>
    ${choices(
      "credential",
      "Whose account",
      [
        [
          "person",
          "Each person connects their own",
          "OpenBelt finds out whether it signs in or takes a token.",
        ],
        ["workspace", "One account for everyone", "An admin connects it, or sets its token, once."],
        ["none", "No account", "The server takes no sign-in."],
      ],
      fields["credential"] ?? "person",
    )}${levelChoices(fields["everyone"] ?? "read")}
    <div class="actions">
      <button class="btn btn-primary" type="submit">Add</button
      ><a class="btn btn-secondary" href="/admin/connections/add">Cancel</a>
    </div>`

  const body = html`<div class="top">
      ${crumbs([
        ["Connections", "/connections?tab=workspace"],
        ["Add a connection", "/admin/connections/add"],
        ["By address", null],
      ])}
      <div class="head"><h1>Add by address</h1></div>
      ${saidHtml(notice, "")}
    </div>
    ${form("connections/add", formToken, {}, inner, "addform")}`

  return shell(workspace, top, "admin", "connections", body, "/admin/connections/address")
}

export const workspaceSettingsPage = (
  workspace: string,
  top: SettingsTop,
  origin: string,
  data: WorkspaceData,
  page: Exclude<
    WorkspacePage,
    { readonly kind: "events" | "requests" | "request" | "person" | "group" | "billing" }
  >,
  formToken: string,
  notice: Notice | null,
  fields: Readonly<Record<string, string>>,
): { readonly html: string; readonly status: number } =>
  Match.value(page).pipe(
    Match.discriminatorsExhaustive("kind")({
      people: () => ({
        html: peoplePage(workspace, top, origin, data, formToken, notice, "people"),
        status: 200,
      }),
      settings: () => ({
        html: peoplePage(workspace, top, origin, data, formToken, notice, "settings"),
        status: 200,
      }),
      groups: () => ({ html: groupsPage(workspace, top, data, formToken, notice), status: 200 }),
      sync: () => ({
        html: syncPage(workspace, top, origin, data, formToken, notice),
        status: 200,
      }),
      catalog: () => ({ html: catalogPage(workspace, top, data), status: 200 }),
      import: () => ({ html: connectionsImportPage(workspace, top, data, formToken), status: 200 }),
      address: () => ({
        html: addressPage(workspace, top, formToken, notice, fields),
        status: 200,
      }),
      provider: ({ id }) => {
        const p = providerById(id)

        return p === undefined
          ? { html: catalogPage(workspace, top, data), status: 404 }
          : {
              html: providerPage(workspace, top, origin, data, p, formToken, notice, fields),
              status: 200,
            }
      },
    }),
  )
