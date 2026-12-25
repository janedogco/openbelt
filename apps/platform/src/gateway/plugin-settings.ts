// Safe declarative renderer and action dispatcher for public plugin settings pages
// (`host.ui.registerSettingsPage` / `host.onSettingsPage`), mounted inside OpenBelt's standard
// settings frame with CSRF form tokens, admin/member access checks, and SafeHtml escaping.
import type { Viewer, Workspace } from "@openbelt/model"
import type { PluginSettingsPageView } from "@openbelt/plugin"
import * as Effect from "effect/Effect"
import { htmlOf, WORKSPACE_PAGE } from "../lib/http.ts"
import { platformPlugins, type RegisteredSettingsPage } from "../plugins/kernel/index.ts"
import { headingHtml } from "../web/home/index.ts"
import { deniedPage, frame, type Notice, type SettingsTop } from "../web/pages/index.ts"
import { html, type SafeHtml } from "../web/ui/html.ts"
import { adminsOnly, type GatewayContext } from "./context.ts"
import { pluginSettingsHref } from "./helpers.ts"

const PLUGIN_SETTINGS_CSS = `
.ps-stack { display: flex; flex-direction: column; gap: 16px; max-width: 720px; }
.ps-card { border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-radius-md); background: var(--openbelt-color-surface); padding: 18px 20px; display: flex; flex-direction: column; gap: 14px; }
.ps-card h2 { margin: 0; font-size: 1rem; font-weight: 600; }
.ps-desc { margin: 0; color: var(--openbelt-color-muted); font-size: 0.9rem; }
.ps-list { margin: 0; display: grid; grid-template-columns: minmax(140px, 220px) 1fr; gap: 8px 16px; }
.ps-list dt { color: var(--openbelt-color-muted); font-size: 0.875rem; }
.ps-list dd { margin: 0; font-size: 0.875rem; word-break: break-word; }
.ps-form { display: flex; flex-direction: column; gap: 12px; }
.ps-check { display: inline-flex; align-items: center; gap: 8px; font-size: 0.875rem; }
.ps-actions { display: flex; gap: 8px; padding-top: 2px; }
`

export const resolvePluginSettingsAction = (
  action: string,
): { readonly page: RegisteredSettingsPage; readonly action: string } | undefined => {
  const slash = action.indexOf("/")

  if (slash <= 0) return undefined
  const page = platformPlugins.getSettingsPage(action.slice(0, slash))

  if (page === undefined) return undefined

  const rawAction = action.slice(slash + 1)

  if (rawAction === "") return undefined

  try {
    return { page, action: decodeURIComponent(rawAction) }
  } catch {
    return undefined
  }
}

const renderNoticeHtml = (notice: Notice | null): SafeHtml | string => {
  if (notice === null) return ""

  return html`<div class="notice ${notice.ok ? "notice-success" : "notice-error"}" role="status">
    <div><span>${notice.message}</span></div>
  </div>`
}

const renderViewHtml = (
  page: RegisteredSettingsPage,
  view: PluginSettingsPageView,
  formToken: string,
  notice: Notice | null,
): SafeHtml => {
  const baseHref = pluginSettingsHref(page)

  return html`<div class="top">
      <div class="head">${headingHtml("h1", view.title)}</div>
      ${view.subtitle === undefined ? "" : html`<p class="ps-desc">${view.subtitle}</p>`}
    </div>
    <div class="ps-stack">
      ${renderNoticeHtml(notice)}
      ${view.sections.map(
        (section) =>
          html`<section class="ps-card">
            <h2>${section.title}</h2>
            ${section.description === undefined ? "" : html`<p class="ps-desc">${section.description}</p>`}
            ${
              section.items === undefined || section.items.length === 0
                ? ""
                : html`<dl class="ps-list">
                    ${section.items.map(
                      (item) =>
                        html`<dt>${item.label}</dt>
                          <dd>${item.value}</dd>`,
                    )}
                  </dl>`
            }
            ${
              section.form === undefined
                ? ""
                : html`<form
                    class="ps-form"
                    method="post"
                    action="${baseHref}/${encodeURIComponent(section.form.action)}"
                  >
                    <input type="hidden" name="form" value="${formToken}" />
                    ${(section.form.fields ?? []).map((field) =>
                      field.kind === "checkbox"
                        ? html`<label class="ps-check"
                            ><input
                              type="checkbox"
                              name="${field.name}"
                              value="1"
                              ${field.checked === true ? html`checked` : ""}
                            /><span>${field.label}</span></label
                          >`
                        : html`<label class="field"
                            ><span>${field.label}</span
                            ><input
                              class="input"
                              type="text"
                              name="${field.name}"
                              value="${field.value ?? ""}"
                              placeholder="${field.placeholder ?? ""}"
                          /></label>`,
                    )}
                    <div class="ps-actions">
                      <button class="btn btn-primary" type="submit">
                        ${section.form.submitLabel}
                      </button>
                    </div>
                  </form>`
            }
          </section>`,
      )}
    </div>`
}

const renderPluginSettingsPage = Effect.fn("gateway.pluginSettingsPage")(function* (
  ctx: GatewayContext,
  page: RegisteredSettingsPage,
  workspace: Workspace,
  url: URL,
  trace: string,
  notice: Notice | null,
  top: SettingsTop,
  viewer: Viewer,
) {
  const standing = yield* ctx.workspaces.getByName(workspace.id).standing(viewer.email)

  if (standing.status !== "active") {
    return htmlOf(
      deniedPage(
        workspace.name,
        top,
        page.name,
        "Active workspace membership is required to open this page.",
        trace,
      ),
      { status: 403, headers: WORKSPACE_PAGE },
    )
  }

  const isAdmin = standing.admin

  if (page.adminOnly !== false && !isAdmin) {
    return adminsOnly(workspace.name, top, page.name, standing.admins, trace)
  }

  const formToken =
    top.sidebar?.form !== null && top.sidebar?.form !== undefined
      ? top.sidebar.form
      : yield* ctx.session.formToken(viewer.email, url.host)

  const storage = platformPlugins.storageFor(page.pluginId, workspace.id)

  const view = yield* Effect.suspend(() =>
    page.render({
      workspaceId: workspace.id,
      workspaceName: workspace.name,
      viewerEmail: viewer.email,
      isAdmin,
      trace,
      storage,
    }),
  ).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        `plugin settings page ${page.pluginId}:${page.slug} render failed`,
        cause,
      ).pipe(
        Effect.as<PluginSettingsPageView>({
          title: page.name,
          subtitle: `This plugin settings page failed to render (trace ${trace}).`,
          sections: [],
        }),
      ),
    ),
  )

  const baseHref = pluginSettingsHref(page)

  return htmlOf(
    frame({
      title: `${view.title} · ${workspace.name}`,
      css: PLUGIN_SETTINGS_CSS,
      top,
      workspace: workspace.name,
      nav: isAdmin ? "admin" : "member",
      here: `slot:${page.slug}`,
      body: renderViewHtml(page, view, formToken, notice),
      address: `if (location.pathname !== ${JSON.stringify(baseHref)}) history.replaceState(history.state, "", ${JSON.stringify(baseHref)} + location.hash)`,
      script: "",
    }),
    { headers: WORKSPACE_PAGE },
  )
})

export const pluginSettingsPageResponse = Effect.fn("gateway.pluginSettingsPageResponse")(
  function* (
    ctx: GatewayContext,
    page: RegisteredSettingsPage,
    workspace: Workspace,
    url: URL,
    trace: string,
    notice: Notice | null,
    withAdmission = false,
  ) {
    const who = yield* ctx.pageWhoOf(workspace, url)

    if (withAdmission) {
      const refusal = yield* ctx.admit(workspace, who, false, trace)

      if (refusal !== undefined) return refusal
    }

    if (who.viewer === null) return undefined

    const top = yield* ctx.topOf(workspace, url, who)

    return yield* renderPluginSettingsPage(
      ctx,
      page,
      workspace,
      url,
      trace,
      notice,
      top,
      who.viewer,
    )
  },
)

export const tryPluginSettingsGet = Effect.fn("gateway.tryPluginSettingsGet")(function* (
  ctx: GatewayContext,
  slug: string | undefined,
  adminOnly: boolean,
  workspace: Workspace,
  url: URL,
  trace: string,
  notice: Notice | null,
) {
  if (slug === undefined) return undefined
  const page = platformPlugins.getSettingsPage(slug)

  if (page === undefined || (page.adminOnly !== false) !== adminOnly) return undefined

  return yield* pluginSettingsPageResponse(ctx, page, workspace, url, trace, notice, true)
})

export const handlePluginSettingsAction = Effect.fn("gateway.pluginSettingsAction")(function* (
  ctx: GatewayContext,
  page: RegisteredSettingsPage,
  action: string,
  fields: Readonly<Record<string, string>>,
  workspace: Workspace,
  viewer: Viewer,
  trace: string,
): Effect.fn.Return<Notice> {
  const standing = yield* ctx.workspaces.getByName(workspace.id).standing(viewer.email)

  if (standing.status !== "active") {
    return { ok: false, message: "Only active workspace members can make this change.", made: null }
  }

  if (page.adminOnly !== false && !standing.admin) {
    return { ok: false, message: "Only workspace admins can make this change.", made: null }
  }

  if (page.handleAction === undefined) {
    return { ok: false, message: `No action handler registered for ${page.name}.`, made: null }
  }

  const storage = platformPlugins.storageFor(page.pluginId, workspace.id)
  const onAction = page.handleAction

  const result = yield* Effect.suspend(() =>
    onAction(action, fields, {
      workspaceId: workspace.id,
      workspaceName: workspace.name,
      viewerEmail: viewer.email,
      isAdmin: standing.admin,
      trace,
      storage,
    }),
  ).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        `plugin settings action ${page.pluginId}:${page.slug}/${action} failed`,
        cause,
      ).pipe(
        Effect.as({
          ok: false,
          message: `Action failed (trace ${trace}).`,
        }),
      ),
    ),
  )

  return { ok: result.ok, message: result.message, made: null }
})
