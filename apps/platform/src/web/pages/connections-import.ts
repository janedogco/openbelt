import bannerScriptSource from "@openbelt/client/pages-connections-banner.browser.js" with { type: "text" }
import importScriptSource from "@openbelt/client/pages-connections-import.browser.js" with { type: "text" }
import { catalogEntries } from "../../connections/providers.ts"
import { headingHtml, icon } from "../home/index.ts"
import { DESKTOP_DOWNLOAD_ROUTE, downloadsEnabled } from "../../lib/downloads.ts"
import { html, rawHtml, renderHtml, type SafeHtml } from "../ui/html.ts"
import { shell } from "./layout.ts"
import { crumbs, markHtml } from "./shared.ts"
import type { SettingsTop, WorkspaceData } from "./types.ts"

export const IMPORT_BANNER_SCRIPT = bannerScriptSource

const IMPORT_SCRIPT = importScriptSource

type ImportSeedPayload = {
  readonly formToken: string
  readonly existing: ReadonlyArray<{
    readonly name: string
    readonly url: string
    readonly provider: string | null
  }>
  readonly catalog: ReadonlyArray<{
    readonly id: string
    readonly name: string
    readonly url: string
    readonly signIn: "oauth" | "token" | "none"
    readonly about: string
    readonly mark: string
  }>
}

const safeJson = (payload: ImportSeedPayload) => JSON.stringify(payload).replace(/<\//g, "<\\/")

/** Shared JSON seed read by pages-connections-import.browser.js on Workspace tab and /admin/connections/import. */
export const importSeedHtml = (data: WorkspaceData, formToken: string): SafeHtml => {
  const payload: ImportSeedPayload = {
    formToken,
    existing: data.connections.map((c) => ({
      name: c.connection,
      url: c.url,
      provider: c.provider ?? null,
    })),
    catalog: catalogEntries()
      .filter((p) => p.api === undefined)
      .map((p) => ({
        id: p.id,
        name: p.name,
        url: p.url,
        signIn: p.signIn,
        about: p.about,
        mark: renderHtml(markHtml({ connection: p.id, provider: p.id }, p.name, undefined)),
      })),
  }

  return html`<script type="application/json" id="import-seed">
    ${rawHtml(safeJson(payload))}
  </script>`
}

/**
 * Admin › Connections › Import from agents (/admin/connections/import).
 * Asks for OpenBelt Desktop until its helper answers, then lists the agents' MCP servers with one
 * Connect (or Add key) button each.
 */
export const connectionsImportPage = (
  workspace: string,
  top: SettingsTop,
  data: WorkspaceData,
  formToken: string,
): string => {
  const body = html`<div id="agent-import-page" class="imp-page">
      <div class="top">
        ${crumbs([
          ["Connections", "/connections?tab=workspace"],
          ["Import from agents", null],
        ])}
        <div class="head">${headingHtml("h1", "Import from agents")}</div>
      </div>

      <section class="empty boxed imp-setup" data-imp-setup>
        <span class="imp-setup-ico">${icon("laptop")}</span>
        <b>Needs OpenBelt Desktop</b>
        <div class="imp-acts">
          ${
            downloadsEnabled()
              ? html`<a class="btn btn-primary" href="${DESKTOP_DOWNLOAD_ROUTE}"
                  >${icon("download")}Download for Mac</a
                >`
              : ""
          }
          <a class="btn btn-secondary" href="openbelt://">Open Desktop</a>
        </div>
      </section>

      <section class="imp-pane" data-imp-list hidden></section>
    </div>
    ${importSeedHtml(data, formToken)}`

  return shell(
    workspace,
    top,
    "admin",
    "connections",
    body,
    "/admin/connections/import",
    IMPORT_SCRIPT,
  )
}
