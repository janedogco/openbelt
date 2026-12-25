import { bindAppMenu, bindPageMotion } from "./mobile.ts"
import { attachMobileSheet } from "../shared/sheet.ts"
import { closeShare, sharePop, toggled, visitors } from "./share.js"
import { appLabelOf, buildTitles, buildViewMeta, createState, esc } from "./state.js"
import { renderData, renderLogs, renderStats } from "./views-data-logs.js"
import { createHistoryActions, drawBar, renderHistory } from "./views-history.js"
import { launchAbout, launchSettings, launchManage, renderRemixes } from "./views-info.js"

/**
 * @typedef {import("./state.js").PanelConfig} PanelConfig
 * @typedef {import("./state.js").PanelContext} PanelContext
 */

const init = () => {
  const launcher = document.querySelector("dialog.launcher")
  const aside = launcher?.querySelector("aside")

  if (!launcher || !aside?.dataset.panel) return
  /** @type {PanelConfig} */
  const C = JSON.parse(aside.dataset.panel)

  /** @type {Record<string, string>} */
  const I = C.icons
  const panel = document.getElementById("panel")
  const toggle = aside.querySelector('[data-page="preferences"]')
  const frame = /** @type {HTMLElement | null} */ (launcher.querySelector(".frame"))
  const inner = frame?.querySelector("iframe") ?? null

  if (!panel || !toggle || !frame || !inner) return

  const template = aside.querySelector("template[data-install]")

  const install =
    template instanceof HTMLTemplateElement ? template.content.firstElementChild : null

  const S = createState()

  const bar = document.createElement("div")

  bar.className = "pvbar"

  const narrow = matchMedia("(max-width: 720px)")
  const manage = C.access === "manage"
  const viewMeta = buildViewMeta(C.workspace)
  const titles = buildTitles(manage)

  titles.install = { id: "install", title: "Install", icon: "download" }
  titles.preferences = { id: "preferences", title: "Preferences", icon: "settings" }

  if (manage) {
    titles.manage = { id: "manage", title: "Manage app", icon: "users" }
    titles.access = { id: "access", title: "Access", icon: "users" }
  }

  const chev = (I.right ?? "").replace('class="icon"', 'class="icon chev"')

  const back = '<button class="iconbtn" data-act="back" aria-label="Back">' + I.left + "</button>"

  /** @type {PanelContext} */
  const ctx = {
    config: C,
    icons: I,
    state: S,
    manage,
    narrow,
    viewMeta,
    titles,
    chev,
    back,
    frame,
    inner,
    bar,
    render: () => render(),
    load: () => load(),
  }

  const historyActions = createHistoryActions(ctx)

  /** @type {Record<string, (d: any) => string>} */
  const PAGE = {
    about: (d) => launchAbout(ctx, d),
    preferences: () => launchSettings(ctx),
    manage: (d) => (manage ? launchManage(ctx, d) : ""),
    access: () => (manage ? sharePop(ctx) : ""),
    visitors: (d) => visitors(ctx, d),
    remixes: (d) => renderRemixes(ctx, d),
    history: (d) => renderHistory(ctx, d),
    data: (d) => renderData(ctx, d),
    stats: (d) => renderStats(ctx, d),
    logs: (d) => renderLogs(ctx, d),
  }

  /** @param {string} id */
  const page = (id) => {
    const t = titles[id]
    const draw = PAGE[id]

    const body =
      id === "install"
        ? ""
        : S.error
          ? '<p class="note error">' + esc(S.error) + "</p>"
          : !S.data
            ? '<p class="note">Loading</p>'
            : draw
              ? draw(S.data)
              : ""

    return (
      '<div class="page"><div class="ph">' +
      back +
      "<h2>" +
      (t?.title ?? "") +
      "</h2>" +
      "<small>" +
      esc(appLabelOf(ctx)) +
      "</small>" +
      '</div><div class="pb">' +
      body +
      "</div></div>"
    )
  }

  const pageMotion = bindPageMotion(aside)

  const render = () => {
    const previous = panel.dataset.current

    S.open = S.nav.length > 0

    if (S.open && !previous && launcher.querySelector('#launch-actions[aria-expanded="true"]')) {
      aside.style.setProperty("--sheet-height", aside.getBoundingClientRect().height + "px")
    }

    panel.dataset.current = S.nav.at(-1) ?? ""
    const audience = launcher.querySelector("[data-audience]")

    if (audience && S.data)
      audience.textContent =
        S.data.view === "private" ? "Only owner" : S.data.view === "public" ? "Anyone" : "Workspace"

    panel.classList.toggle("open", S.open)
    panel.innerHTML = S.open ? page(S.nav.at(-1) ?? "") : ""
    const pageId = panel.dataset.current

    if (pageId === "install" && install) panel.querySelector(".pb")?.append(install)

    if (pageId !== previous) {
      aside.scrollTop = 0
      pageMotion?.move(S.nav.length)

      const focus = pageId
        ? panel.querySelector('[data-act="back"]')
        : previous === "about"
          ? aside.querySelector('[aria-controls="launch-menu"]')
          : aside.querySelector('[data-page="' + previous + '"]')

      if (focus instanceof HTMLElement) focus.focus({ preventScroll: true })
    }

    drawBar(ctx)
  }

  const PANEL_TTL = 15000

  /** @type {Promise<any> | null} */
  let panelReq = null
  let panelAt = 0

  /** @param {boolean} [force] */
  const fetchPanel = (force = false) => {
    if (!force && panelReq && Date.now() - panelAt < PANEL_TTL) return panelReq

    const req = fetch("/a/" + encodeURIComponent(C.app) + "/_panel", {
      headers: { accept: "application/json" },
      signal: signal ?? null,
    }).then(async (answer) => {
      const body = await answer.json().catch(() => null)

      if (!answer.ok || !body) {
        throw new Error(
          body && body.error
            ? body.error
            : "Couldn't load this app's details. Reload the page to try again.",
        )
      }

      return body
    })

    panelReq = req
    panelAt = Date.now()
    req.catch(() => {
      if (panelReq === req) panelReq = null
    })

    return req
  }

  /** @param {boolean} [force] */
  const load = async (force = false) => {
    S.error = null

    try {
      const body = await fetchPanel(force)

      S.data = body

      if (window.openbeltNotify)
        S.notify = await window.openbeltNotify.state(C.app).catch(() => null)
    } catch (e) {
      S.error = e instanceof Error ? e.message : String(e)
    }

    render()
  }

  /**
   * @param {Record<string, unknown>} change
   * @param {string} key
   */
  const save = async (change, key) => {
    if (S.saving) return

    S.saving = true
    S.busy = key
    S.saveError = null
    render()

    try {
      const answer = await fetch("/a/" + encodeURIComponent(C.app) + "/_panel", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(Object.assign({ form: C.form }, change)),
      })

      const body = await answer.json().catch(() => null)

      if (!answer.ok && body && body.secrets) {
        S.saving = false
        S.busy = null
        S.secrets = { found: body.secrets, prompt: body.prompt }
        S.prompted = false
        render()

        return
      }

      if (!answer.ok) {
        throw new Error(body && body.error ? body.error : "Couldn't save. Try again.")
      }

      S.saving = false
      S.busy = null
      S.secrets = null
      panelReq = null
      await load(true)
    } catch (e) {
      S.saving = false
      S.busy = null
      S.saveError = e instanceof Error ? e.message : String(e)
      render()
    }
  }

  const signal = window.openbeltFrame?.signal
  const sig = signal ? { signal } : undefined

  window.openbeltPanelData = () => fetchPanel(false).catch(() => null)

  const warmPanel = () => {
    if (!S.data) fetchPanel(false).catch(() => {})
  }

  toggle.addEventListener("mouseover", warmPanel, { ...sig, passive: true })
  toggle.addEventListener("focusin", warmPanel, sig)
  toggle.addEventListener("pointerdown", warmPanel, sig)
  narrow.addEventListener("change", () => render(), sig)

  document.addEventListener(
    "click",
    (event) => {
      const target = event.target

      if (!(target instanceof Element)) return

      const t = /** @type {HTMLElement | null} */ (target.closest("[data-act]"))

      if (!t || !launcher.contains(t)) return

      const act = t.dataset.act

      if (act === "back") {
        if (S.vis) S.vis = false
        else {
          S.nav.pop()
          closeShare(S)
        }

        S.saveError = null
        render()
      } else if (act === "go") {
        if (!S.nav.length && t.dataset.page !== "install") load().catch(() => {})
        pageMotion?.remember()
        S.nav.push(t.dataset.page ?? "")
        render()
      } else if (act === "vis") {
        S.vis = true
        render()
      } else if (act === "vback") {
        S.vis = false
        S.saveError = null
        render()
      } else if (act === "fixprompt" && S.secrets) {
        navigator.clipboard
          .writeText(S.secrets.prompt)
          .then(() => {
            S.prompted = true
            render()
            setTimeout(() => {
              S.prompted = false
              render()
            }, 1500)

            return undefined
          })
          .catch(() => {})
      } else if (act === "pick" && S.data && !S.saving) {
        const k = t.dataset.value ?? null

        S.pending = k === S.data.view ? null : k
        S.offered = S.pending === "public" && S.data.details ? S.data.details.public || {} : null
        S.secrets = null
        S.saveError = null
        render()
      } else if (act === "cancel" && !S.saving) {
        S.pending = null
        S.offered = null
        S.secrets = null
        S.saveError = null
        render()
      } else if ((act === "confirm" || act === "anyway") && S.data && S.pending) {
        const before = S.data.publicUrl || S.data.url

        save(
          Object.assign(
            { view: S.pending },
            S.offered ? { public: S.offered } : {},
            act === "anyway" ? { anyway: true } : {},
          ),
          "view",
        )
          .then(() => {
            if (S.saveError || S.secrets) return undefined

            S.pending = null
            S.offered = null

            if ((S.data.publicUrl || S.data.url) !== before) {
              S.fresh = true
              S.flash = true
              setTimeout(() => {
                S.flash = false
                render()
              }, 1700)
            }

            render()

            return undefined
          })
          .catch(() => {})
      } else if ((act === "op" || act === "fn") && S.data && S.offered) {
        S.offered =
          act === "op"
            ? toggled(S, "op", t.dataset.c ?? "", t.dataset.op)
            : toggled(S, "fn", t.dataset.f ?? "")
        render()
      } else if (act === "op" && S.data) {
        save(
          { public: toggled(S, "op", t.dataset.c ?? "", t.dataset.op) },
          "op:" + (t.dataset.c ?? "") + ":" + (t.dataset.op ?? ""),
        ).catch(() => {})
      } else if (act === "fn" && S.data) {
        save({ public: toggled(S, "fn", t.dataset.f ?? "") }, "fn:" + (t.dataset.f ?? "")).catch(
          () => {},
        )
      } else if (act === "see" && !S.making) {
        historyActions.see(t.dataset.version ?? "").catch(() => {})
      } else if (act === "unsee" && !S.making) {
        historyActions.unsee()
      } else if (act === "make" && S.seen) {
        historyActions.makeLive(S.seen, false).catch(() => {})
      } else if (act === "undo" && S.made && S.made.was) {
        historyActions.makeLive(S.made.was, true).catch(() => {})
      } else if (act === "versions") {
        S.open = true
        S.nav = ["history"]
        load().catch(() => {})
        render()
      } else if (act === "range") {
        S.range = t.dataset.value ?? "30"
        S.everyone = false
        render()
      } else if (act === "everyone") {
        S.everyone = true
        render()
      } else if (act === "notify" && S.notify && window.openbeltNotify && !S.notifying) {
        S.notifying = true
        render()
        window.openbeltNotify
          .answer(C.app, !S.notify.on)
          .then(
            (n) => {
              S.notify = n

              return undefined
            },
            () => undefined,
          )
          .finally(() => {
            S.notifying = false
            render()
          })
      } else if (
        act === "auto-update" &&
        S.data &&
        typeof S.data.autoUpdate === "boolean" &&
        !S.updating
      ) {
        const next = !S.data.autoUpdate

        S.updating = true
        render()
        fetch("/a/" + encodeURIComponent(C.app) + "/_panel", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ form: C.form, autoUpdate: next }),
        })
          .then((r) =>
            r
              .json()
              .then((body) => ({ ok: r.ok, body }))
              .catch(() => ({ ok: false, body: null })),
          )
          .then(
            ({ ok, body }) => {
              if (!ok || !body || typeof body.autoUpdate !== "boolean") return undefined

              S.data.autoUpdate = body.autoUpdate

              try {
                inner.contentWindow?.postMessage(
                  { openbelt: "autoUpdate", value: body.autoUpdate },
                  new URL(inner.dataset.src ?? "", location.href).origin,
                )
              } catch {}

              return undefined
            },
            () => undefined,
          )
          .finally(() => {
            S.updating = false
            render()
          })
      } else if (act === "copy") {
        navigator.clipboard
          .writeText(t.dataset.url ?? "")
          .then(() => {
            S.copied = t.dataset.key ?? null
            S.fresh = false
            render()
            setTimeout(() => {
              S.copied = null
              render()
            }, 1500)

            return undefined
          })
          .catch(() => {})
      }
    },
    sig,
  )
  addEventListener(
    "openbelt:notify",
    (event) => {
      S.notify = /** @type {CustomEvent} */ (event).detail
      render()
    },
    sig,
  )

  // ⌘K opens one of the panel's pages, or Who can view it on its first page (palette.ts).
  window.openbeltPanel = (id) => {
    const expand = launcher.querySelector("#launch-expand")
    const actions = launcher.querySelector("#launch-actions")

    if (
      expand instanceof HTMLElement &&
      expand.offsetWidth &&
      launcher.classList.contains("is-expanded")
    )
      expand.click()

    if (actions instanceof HTMLElement && actions.offsetWidth)
      actions.setAttribute("aria-expanded", "true")

    S.open = true
    closeShare(S)
    S.saveError = null
    S.nav = id !== "about" ? ["manage", id === "who" ? "access" : id] : [id]
    load().catch(() => {})
    render()
  }

  bindAppMenu(launcher, signal)
  const palette = window.openbeltPalette
  const grip = aside.querySelector(".launch-grip")
  const actions = launcher.querySelector("#launch-actions")

  if (grip instanceof HTMLElement && actions instanceof HTMLElement) {
    const sheet = attachMobileSheet({
      sheet: aside,
      grip,
      actions,
      onHidden: () => {
        if (S.nav.at(-1) === "install") {
          S.nav.pop()
          render()
        }
      },
    })

    signal?.addEventListener("abort", sheet.destroy)
  }

  if (palette) palette.app = { name: C.app, title: C.title ?? null, manage }
  signal?.addEventListener("abort", () => {
    if (palette) palette.app = null
    delete window.openbeltPanel
    delete window.openbeltPanelData
  })
}

init()
