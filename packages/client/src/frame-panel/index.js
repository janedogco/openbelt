import { createDesktopBridge } from "./desktop.js"
import { closeShare, openShare, sharePop, shareValue, toggled, visitors } from "./share.js"
import { buildTitles, buildViewMeta, createState, detectMobile, esc } from "./state.js"
import { renderData, renderLogs, renderStats } from "./views-data-logs.js"
import { createHistoryActions, drawBar, renderHistory } from "./views-history.js"
import { renderAbout, renderDevices, renderRemixes, renderRoot } from "./views-info.js"

/**
 * @typedef {import("./state.js").PanelConfig} PanelConfig
 * @typedef {import("./state.js").PanelContext} PanelContext
 */

const init = () => {
  /** @type {PanelConfig} */
  const C = JSON.parse(document.getElementById("panel-config")?.textContent ?? "{}")

  /** @type {Record<string, string>} */
  const I = C.icons
  const panel = document.getElementById("panel")
  const shell = document.getElementById("ob-shell")
  const toggle = document.getElementById("panel-toggle")
  const frame = /** @type {HTMLElement | null} */ (document.querySelector(".frame"))
  const inner = frame?.querySelector("iframe") ?? null

  if (!panel || !toggle || !frame || !inner) return

  const S = createState()

  // The Share popover hangs under the app's name (the name menu's Share opens it); a sheet on a phone.
  const pop = document.createElement("div")

  pop.className = "sharepop"
  pop.setAttribute("role", "dialog")
  pop.setAttribute("aria-label", "Share")
  pop.hidden = true

  const scrim = document.createElement("div")

  scrim.className = "share-scrim"
  scrim.hidden = true
  document.querySelector(".namemenu")?.append(pop)
  document.body.append(scrim)

  const bar = document.createElement("div")

  bar.className = "pvbar"

  const narrow = matchMedia("(max-width: 720px)")
  const mobile = detectMobile()
  const manage = C.access === "manage"
  const viewMeta = buildViewMeta(C.workspace)
  const titles = buildTitles(manage)
  const chev = (I.right ?? "").replace('class="icon"', 'class="icon chev"')

  const close =
    '<button class="iconbtn" data-act="close" aria-label="Close">' + I.panel + "</button>"

  const back = '<button class="iconbtn" data-act="back" aria-label="Back">' + I.left + "</button>"

  /** @type {PanelContext} */
  const ctx = {
    config: C,
    icons: I,
    state: S,
    manage,
    mobile,
    narrow,
    viewMeta,
    titles,
    chev,
    back,
    close,
    frame,
    inner,
    bar,
    render: () => render(),
    load: () => load(),
  }

  const desktop = createDesktopBridge(ctx)
  const historyActions = createHistoryActions(ctx)

  /** @type {Record<string, (d: any) => string>} */
  const PAGE = {
    about: (d) => renderAbout(ctx, d),
    visitors: (d) => visitors(ctx, d),
    devices: (d) => renderDevices(ctx, d, desktop.getLocalHost()),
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

    const body = S.error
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
      (t ? I[t.icon] + t.title : "") +
      "</h2>" +
      close +
      '</div><div class="pb">' +
      body +
      "</div></div>"
    )
  }

  const render = () => {
    toggle.setAttribute("aria-expanded", String(S.open))

    if (S.open && S.nav[S.nav.length - 1] === "devices") desktop.askLocal()

    if (shell) shell.classList.toggle("panel-open", S.open)

    panel.classList.toggle("open", S.open)
    panel.innerHTML = S.open
      ? S.nav.length
        ? page(S.nav[S.nav.length - 1] ?? "")
        : renderRoot(ctx)
      : ""
    pop.hidden = !S.share
    scrim.hidden = !S.share
    pop.innerHTML = S.share ? sharePop(ctx) : ""
    shareValue(ctx)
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

  const nameBtn = document.getElementById("name-btn")

  for (const trigger of [toggle, nameBtn]) {
    if (!trigger) continue

    trigger.addEventListener("mouseover", warmPanel, { ...sig, passive: true })
    trigger.addEventListener("focusin", warmPanel, sig)
    trigger.addEventListener("pointerdown", warmPanel, sig)
  }

  nameBtn?.addEventListener("click", () => {
    if (S.data) shareValue(ctx)
    else if (manage) {
      load()
        .then(() => {
          shareValue(ctx)

          return undefined
        })
        .catch(() => {})
    }
  })
  scrim.addEventListener(
    "click",
    () => {
      if (S.share && !S.saving) {
        closeShare(S)
        render()
      }
    },
    sig,
  )
  document.addEventListener(
    "pointerdown",
    (e) => {
      if (
        S.share &&
        !S.saving &&
        e.target instanceof Element &&
        !e.target.closest(".sharepop, #name-share, .share-scrim")
      ) {
        closeShare(S)
        render()
      }
    },
    sig,
  )

  narrow.addEventListener("change", () => render(), sig)
  desktop.startPolling(signal)

  document.addEventListener(
    "click",
    (event) => {
      const target = event.target

      if (!(target instanceof Element)) return

      const t = /** @type {HTMLElement | null} */ (target.closest("[data-act]"))

      if (!t) return

      const act = t.dataset.act

      if (act === "toggle") {
        S.open = !S.open
        S.nav = []
        closeShare(S)

        if (S.open) load().catch(() => {})

        render()
      } else if (act === "close") {
        S.open = false
        S.nav = []
        render()
      } else if (act === "back") {
        S.nav.pop()
        S.saveError = null
        render()
      } else if (act === "go") {
        S.nav.push(t.dataset.page ?? "")
        render()
      } else if (act === "share") {
        openShare(ctx)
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
        S.secrets = null
        S.saveError = null
        render()
      } else if (act === "cancel" && !S.saving) {
        S.pending = null
        S.secrets = null
        S.saveError = null
        render()
      } else if ((act === "confirm" || act === "anyway") && S.data && S.pending) {
        const before = S.data.publicUrl || S.data.url

        save(act === "anyway" ? { view: S.pending, anyway: true } : { view: S.pending }, "view")
          .then(() => {
            if (S.saveError || S.secrets) return undefined

            S.pending = null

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
      } else if (act === "connect-install") {
        desktop.handleConnectInstall(event)
      } else if (act === "device") {
        desktop.handleDevice(t, event)
      } else if (act === "install") {
        desktop.handleInstall()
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
    if (id === "who") {
      openShare(ctx)

      return
    }

    S.open = true
    closeShare(S)
    S.saveError = null
    S.nav = [id]
    load().catch(() => {})
    render()
  }

  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Escape") return

      if (S.share) {
        if (!S.saving) {
          closeShare(S)
          render()
        }

        return
      }

      if (!S.open) return

      if (S.nav.length) S.nav.pop()
      else S.open = false

      render()
    },
    sig,
  )
}

init()
