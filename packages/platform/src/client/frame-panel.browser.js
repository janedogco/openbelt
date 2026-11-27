{
  const init = () => {
    const C = JSON.parse(document.getElementById("panel-config")?.textContent ?? "{}")

    /** @type {Record<string, string>} */
    const I = C.icons
    const panel = document.getElementById("panel")
    const shell = document.getElementById("ob-shell")
    const toggle = document.getElementById("panel-toggle")
    const frame = /** @type {HTMLElement | null} */ (document.querySelector(".frame"))
    const inner = frame?.querySelector("iframe") ?? null

    if (!panel || !toggle || !frame || !inner) return

    /**
     * @typedef {{
     *   open: boolean
     *   nav: Array<string>
     *   data: any
     *   error: string | null
     *   saving: boolean
     *   busy: string | null
     *   installingDevice: string | null
     *   failedDevice: string | null
     *   saveError: string | null
     *   copied: string | null
     *   range: string
     *   everyone: boolean
     *   notify: { state: string; on: boolean; blocked: boolean } | null
     *   notifying: boolean
     *   updating: boolean
     *   installing: boolean
     *   installed: boolean
     *   share: boolean
     *   vis: boolean
     *   pending: string | null
     *   secrets: { found: Array<{ kind: string; file: string; line: number; excerpt: string }>; prompt: string } | null
     *   prompted: boolean
     *   fresh: boolean
     *   flash: boolean
     *   seen: string | null
     *   seeing: boolean
     *   making: boolean
     *   made: { label: string; was: string | null } | null
     *   versionError: string | null
     * }} PanelState
     */

    /** @type {PanelState} */
    const S = {
      open: false,
      nav: [],
      data: null,
      error: null,
      saving: false,
      busy: null,
      installingDevice: null,
      failedDevice: null,
      saveError: null,
      copied: null,
      range: "30",
      everyone: false,
      notify: null,
      notifying: false,
      updating: false,
      installing: false,
      installed: false,
      share: false,
      vis: false,
      pending: null,
      secrets: null,
      prompted: false,
      fresh: false,
      flash: false,
      seen: null,
      seeing: false,
      making: false,
      made: null,
      versionError: null,
    }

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

    const ios =
      /iPhone|iPad|iPod/.test(navigator.userAgent) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)

    const mobile = ios || /Android/.test(navigator.userAgent)

    /** @type {Record<string, string>} */
    const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }

    /** @param {unknown} s */
    const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => entities[c] ?? c)

    /** @type {Array<[Intl.RelativeTimeFormatUnit, number]>} */
    const units = [
      ["year", 31536000],
      ["month", 2592000],
      ["week", 604800],
      ["day", 86400],
      ["hour", 3600],
      ["minute", 60],
    ]

    const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" })

    /** @param {string | undefined | null} iso */
    const ago = (iso) => {
      if (!iso) return ""

      const s = (new Date(iso).getTime() - Date.now()) / 1000

      for (const [u, n] of units) {
        if (Math.abs(s) >= n) return rtf.format(Math.round(s / n), u)
      }

      return "just now"
    }

    /** @param {string | undefined | null} iso */
    const day = (iso) =>
      iso
        ? new Date(iso).toLocaleDateString(undefined, {
            year: "numeric",
            month: "short",
            day: "numeric",
          })
        : ""

    const manage = C.access === "manage"

    const PAGES = [
      { id: "about", icon: "info", title: "About" },
      { id: "stats", icon: "stats", title: "Stats", manage: true },
      { id: "history", icon: "history", title: "History", manage: true },
      { id: "data", icon: "data", title: "Data", manage: true },
      { id: "logs", icon: "logs", title: "Logs", manage: true },
    ].filter((p) => manage || !p.manage)

    /** @type {Record<string, { icon: string; title: string; value: string; sub: string }>} */
    const VIEW = {
      private: {
        icon: "lock",
        title: "Private",
        value: "Private",
        sub: "Only you and workspace admins",
      },
      workspace: {
        icon: "building",
        title: "Workspace",
        value: "Workspace",
        sub: "Anyone with a link and in the " + C.workspace + " workspace",
      },
      public: {
        icon: "globe",
        title: "Public",
        value: "Public",
        sub: "Anyone with the link, no sign-in",
      },
    }

    const OPS = [
      ["read", "Read"],
      ["create", "Add"],
      ["update", "Edit"],
      ["delete", "Delete"],
    ]

    const chev = (I.right ?? "").replace('class="icon"', 'class="icon chev"')

    const close =
      '<button class="iconbtn" data-act="close" aria-label="Close">' + I.panel + "</button>"

    const back = '<button class="iconbtn" data-act="back" aria-label="Back">' + I.left + "</button>"

    const errors = () =>
      S.data && S.data.details
        ? S.data.details.logs.filter((/** @type {{ level: string }} */ l) => l.level === "error")
            .length
        : 0

    /** @param {string} id */
    const valueOf = (id) => {
      const d = S.data

      if (!d) return ""

      if (id === "about") return d.live ? "Live " + esc(ago(d.live.at)) : "Not live yet"

      if (id === "remixes") return String(d.remixes.count)

      if (id === "devices") {
        const on = d.devices.filter(
          (/** @type {{ install?: { want: boolean; state: string } | null }} */ c) =>
            c.install && c.install.want && c.install.state === "installed",
        )

        return on.length === 0
          ? ""
          : on.length === 1
            ? "On " + esc(on[0].name)
            : "On " + on.length + " computers"
      }

      if (id === "history") {
        return (
          d.details.versions.length + (d.details.versions.length === 1 ? " version" : " versions")
        )
      }

      if (id === "data") {
        return (
          d.details.collections.length +
          (d.details.collections.length === 1 ? " collection" : " collections")
        )
      }

      if (id === "stats") {
        const p = d.details.usage.windows["7"].people

        return p ? p + (p === 1 ? " person" : " people") + " this week" : "No opens this week"
      }

      if (id === "logs") {
        return errors()
          ? errors() + (errors() === 1 ? " error" : " errors")
          : '<span class="okdot"></span>No errors'
      }

      return ""
    }

    /** @param {{ id: string; icon: string; title: string }} p */
    const row = (p) =>
      '<button class="row" data-act="go" data-page="' +
      p.id +
      '">' +
      I[p.icon] +
      '<span class="l">' +
      p.title +
      '</span><span class="v' +
      (p.id === "logs" && errors() ? " warn" : "") +
      '">' +
      valueOf(p.id) +
      "</span>" +
      chev +
      "</button>"

    const appLabel = () => (S.data && S.data.title) || C.title || C.app

    const appTile = () => {
      const d = S.data

      return (
        '<div class="app-tile" style="--tile:' +
        esc(d ? d.color : "var(--openbelt-color-muted)") +
        '">' +
        (d && d.icon ? d.icon : esc(appLabel().slice(0, 1))) +
        "</div>"
      )
    }

    /**
     * @param {string} url
     * @param {string} key
     */
    const copy = (url, key) =>
      '<button class="btn btn-secondary" data-act="copy" data-url="' +
      esc(url) +
      '" data-key="' +
      key +
      '">' +
      I.copy +
      (S.copied === key ? "Copied" : S.fresh ? "Copy new link" : "Copy") +
      "</button>"

    /**
     * @param {string} from
     * @param {string | null} to
     */
    const confirmOf = (from, to) =>
      to === "public"
        ? "Make public"
        : to === "private"
          ? "Make private"
          : from === "public"
            ? "Turn off public link"
            : "Share with workspace"

    const effectOf = () =>
      "Anyone can view this app and remix it: its code and the data visitors can read."

    /** @param {any} d */
    const exposed = (d) => {
      const block = d.details.public || {}

      const n =
        Object.values(block.collections || {}).reduce(
          (sum, /** @type {any} */ ops) => sum + ops.length,
          0,
        ) + Object.keys(block.functions || {}).length

      return n === 0 ? "Pages only" : n + (n === 1 ? " thing" : " things")
    }

    /** @param {any} d */
    const visitors = (d) => {
      const block = d.details.public || {}

      const files =
        '<div class="row">' +
        I.logs +
        '<span class="l">Pages and files<span class="sub">Always, when public</span></span></div>'

      const collections = d.details.collections
        .map((/** @type {{ name: string }} */ c) => {
          const has = (block.collections && block.collections[c.name]) || []

          return (
            '<div class="row">' +
            I.data +
            '<span class="l mono">' +
            esc(c.name) +
            '</span><div class="ops">' +
            OPS.map(
              ([op, label]) =>
                '<button class="op' +
                (S.busy === "op:" + c.name + ":" + op ? " busy" : "") +
                '" data-act="op" data-c="' +
                esc(c.name) +
                '" data-op="' +
                op +
                '" aria-pressed="' +
                has.includes(op) +
                '"' +
                (S.saving ? " disabled" : "") +
                ">" +
                label +
                "</button>",
            ).join("") +
            "</div></div>"
          )
        })
        .join("")

      const functions = d.details.functions
        .map((/** @type {string} */ f) => {
          const active = Boolean(block.functions && block.functions[f])

          return (
            '<div class="row">' +
            I.stats +
            '<span class="l mono">' +
            esc(f) +
            '</span><button class="switch' +
            (S.busy === "fn:" + f ? " busy" : "") +
            '" role="switch" data-act="fn" data-f="' +
            esc(f) +
            '" aria-checked="' +
            active +
            '" aria-label="Visitors can run ' +
            esc(f) +
            '"' +
            (S.saving ? " disabled" : "") +
            "></button></div>"
          )
        })
        .join("")

      return (
        '<div class="list">' +
        files +
        collections +
        functions +
        "</div>" +
        (S.saveError ? '<p class="note error">' + esc(S.saveError) + "</p>" : "")
      )
    }

    /** @param {any} d */
    const whoChoices = (d) => {
      const chosen = S.pending || d.view
      const views = ["private", "workspace"].concat(d.publicHost ? ["public"] : [])
      const changing = S.pending !== null && S.pending !== d.view

      const opts = views
        .map((k) => {
          const c = VIEW[k]

          if (!c) return ""

          const active = chosen === k
          const nowTag = changing && k === d.view ? '<span class="who-now">Now</span>' : ""

          return (
            '<button class="row" role="radio" data-act="pick" data-value="' +
            k +
            '" aria-checked="' +
            active +
            '"' +
            (S.saving ? " disabled" : "") +
            ">" +
            I[c.icon] +
            '<span class="l"><span class="wtt">' +
            esc(c.title) +
            nowTag +
            '</span><span class="sub">' +
            esc(c.sub) +
            '</span></span><span class="who-dot" aria-hidden="true"></span></button>'
          )
        })
        .join("")

      const note =
        changing && S.pending === "public" && !S.secrets
          ? '<p class="who-note">' + esc(effectOf()) + "</p>"
          : ""

      const found =
        changing && S.secrets
          ? '<div class="found"><div class="h">' +
            I.alert +
            "<span>" +
            esc(
              S.secrets.found.length === 1
                ? "This looks like " + S.secrets.found[0]?.kind
                : "These look like keys",
            ) +
            "</span></div><div>" +
            S.secrets.found
              .map(
                (f) =>
                  '<div class="codeline"><div class="f"><span>' +
                  esc(f.file) +
                  "</span><span>line " +
                  f.line +
                  '</span></div><div class="ln">' +
                  esc(f.excerpt) +
                  "</div></div>",
              )
              .join("") +
            "</div><p>A remix copies this file. Move the key to a secret first.</p></div>"
          : ""

      const buttons = S.secrets
        ? '<button class="btn btn-secondary' +
          (S.saving ? " busy" : "") +
          '" data-act="anyway"' +
          (S.saving ? " disabled" : "") +
          ">" +
          (S.saving ? "Saving\u2026" : "Make public anyway") +
          '</button><button class="btn btn-primary" data-act="fixprompt">' +
          (S.prompted ? "Copied" : "Copy fix prompt") +
          "</button>"
        : '<button class="btn btn-secondary" data-act="cancel"' +
          (S.saving ? " disabled" : "") +
          ">Cancel</button>" +
          '<button class="btn btn-primary' +
          (S.saving ? " busy" : "") +
          '" data-act="confirm"' +
          (S.saving ? " disabled" : "") +
          ">" +
          (S.saving ? "Saving\u2026" : confirmOf(d.view, S.pending)) +
          "</button>"

      const confirm = changing
        ? note +
          found +
          (S.saveError ? '<p class="note error who-err">' + esc(S.saveError) + "</p>" : "") +
          '<div class="who-confirm">' +
          buttons +
          "</div>"
        : ""

      return (
        '<div class="who-opts" role="radiogroup" aria-label="Who can view it">' +
        opts +
        "</div>" +
        confirm
      )
    }

    const sharePop = () => {
      const d = S.data

      if (S.vis) {
        return (
          '<div class="sp-h"><button class="iconbtn" data-act="vback" aria-label="Back">' +
          I.left +
          "</button><h3>What visitors can use</h3></div>" +
          (d ? visitors(d) : "")
        )
      }

      const head = '<div class="sp-h"><h3>Share</h3></div>'

      if (S.error) return head + '<p class="note error">' + esc(S.error) + "</p>"

      if (!d) return head + '<p class="note">Loading</p>'

      const changing = S.pending !== null && S.pending !== d.view

      if (changing) return head + whoChoices(d)

      const link = d.publicUrl || d.url

      const linkRow =
        '<div class="link"><input readonly value="' +
        esc(link) +
        '" aria-label="Link"' +
        (S.flash ? ' class="flash"' : "") +
        ">" +
        copy(link, "share") +
        "</div>"

      const vis =
        d.view === "public" && d.publicUrl !== null && d.details
          ? '<div class="sp-sep"></div><button class="row" data-act="vis">' +
            I.data +
            '<span class="l">What visitors can use</span><span class="v">' +
            exposed(d) +
            "</span>" +
            chev +
            "</button>"
          : ""

      return head + whoChoices(d) + linkRow + vis
    }

    /** @param {any} d */
    const prefsRows = (d) => {
      const rows = []
      const n = S.notify

      if (n) {
        const sub = n.blocked
          ? "Blocked in this browser's settings"
          : n.on
            ? "On for this device"
            : ""

        const label = sub
          ? '<span class="l one"><span class="tt">Notifications</span><span class="sub">' +
            sub +
            "</span></span>"
          : '<span class="l">Notifications</span>'

        rows.push(
          '<div class="row">' +
            I.bell +
            label +
            '<button class="switch' +
            (S.notifying ? " busy" : "") +
            '" role="switch" data-act="notify" aria-checked="' +
            n.on +
            '" aria-label="Notifications from ' +
            esc(appLabel()) +
            '"' +
            (S.notifying || n.blocked ? " disabled" : "") +
            "></button></div>",
        )
      }

      if (typeof d.autoUpdate === "boolean") {
        const active = d.autoUpdate

        rows.push(
          '<div class="row">' +
            I.refresh +
            '<span class="l">Auto-update</span><button class="switch' +
            (S.updating ? " busy" : "") +
            '" role="switch" data-act="auto-update" aria-checked="' +
            active +
            '" aria-label="Auto-update ' +
            esc(appLabel()) +
            '"' +
            (S.updating ? " disabled" : "") +
            "></button></div>",
        )
      }

      return rows.join("")
    }

    /** @param {string} iso */
    const when = (iso) => {
      const at = new Date(iso)
      const time = at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })

      const days = Math.round(
        (new Date().setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 864e5,
      )

      if (days === 0) return "Today, " + time

      if (days === 1) return "Yesterday, " + time

      return (
        at.toLocaleDateString(undefined, {
          month: "short",
          day: "numeric",
          year: at.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
        }) +
        ", " +
        time
      )
    }

    /** @param {string} cls */
    const makeButton = (cls) =>
      '<button class="' +
      cls +
      (S.making ? " busy" : "") +
      '" data-act="make"' +
      (S.making || S.seeing ? " disabled" : "") +
      ">" +
      (S.making ? "Making live\u2026" : "Make live") +
      "</button>"

    /** @param {string} v */
    const versionOf = (v) =>
      S.data && S.data.details
        ? S.data.details.versions.find((/** @type {{ version: string }} */ x) => x.version === v)
        : undefined

    /** @type {Record<string, { id: string; icon: string; title: string }>} */
    const TITLES = {
      visitors: { id: "visitors", icon: "data", title: "What visitors can use" },
      remixes: { id: "remixes", icon: "remix", title: "Remixes" },
      devices: { id: "devices", icon: "laptop", title: "Devices" },
    }

    for (const p of PAGES) TITLES[p.id] = p

    const root = () => {
      const d = S.data

      const status = d
        ? d.live
          ? '<span class="okdot"></span>Live ' + esc(ago(d.live.at))
          : "Not live yet"
        : S.error
          ? ""
          : "Loading"

      const label = appLabel()

      const head =
        '<button class="headcard" data-act="go" data-page="about" aria-label="About ' +
        esc(label) +
        '">' +
        appTile() +
        '<span class="l"><span class="t">' +
        esc(label) +
        '</span><span class="s">' +
        status +
        "</span></span></button>"

      let body = '<p class="note">Loading</p>'

      if (S.error) {
        body = '<p class="note error">' + esc(S.error) + "</p>"
      } else if (d) {
        const from = d.remixedFrom
          ? '<a class="row" href="' +
            esc(d.remixedFrom.url) +
            '">' +
            I.remix +
            '<span class="l">Remixed from</span><span class="v">' +
            esc(d.remixedFrom.app + (d.remixedFrom.by ? " by " + d.remixedFrom.by : "")) +
            "</span>" +
            chev +
            "</a>"
          : ""

        const remixes =
          d.remixes && d.remixes.count > 0 && TITLES.remixes ? row(TITLES.remixes) : ""

        const rows =
          (manage ? ["stats", "logs", "data", "history"] : [])
            .map((id) => (TITLES[id] ? row(TITLES[id]) : ""))
            .join("") +
          from +
          remixes

        const device =
          '<div class="list">' +
          (TITLES.devices ? row(TITLES.devices) : "") +
          prefsRows(d) +
          "</div>"

        body =
          (rows ? '<div class="list">' + rows + "</div>" : "") +
          '<div class="gapped">' +
          device +
          "</div>"
      }

      return (
        '<div class="page"><div class="ph">' +
        head +
        close +
        '</div><div class="pb">' +
        body +
        "</div></div>"
      )
    }

    /** @type {Record<string, (d: any) => string>} */
    const PAGE = {
      about(d) {
        const live = d.live

        return (
          (d.description
            ? "<p>" + esc(d.description) + "</p>"
            : '<p class="note">No description yet.</p>') +
          '<dl class="kv">' +
          (d.title
            ? '<dt>Address</dt><dd><span class="mono">/a/' + esc(C.app) + "</span></dd>"
            : "") +
          "<dt>Owner</dt><dd>" +
          esc(d.owner.name || d.owner.email) +
          (d.owner.name
            ? '<span class="note" style="display:block;padding:0">' + esc(d.owner.email) + "</span>"
            : "") +
          "</dd>" +
          "<dt>Live version</dt><dd>" +
          (live
            ? '<span class="mono">' +
              esc(live.version) +
              '</span> <span class="pill live">Live</span>'
            : "Not live yet") +
          "</dd>" +
          (live ? "<dt>Went live</dt><dd>" + esc(ago(live.at)) + "</dd>" : "") +
          "<dt>Created</dt><dd>" +
          esc(day(d.created)) +
          "</dd></dl>"
        )
      },
      visitors,
      /**
       * Where this app is: this browser (its installer, as before) and each of the viewer's computers that run OpenBelt Desktop, which
       * install or remove it when asked (Settings › Devices, for this one app). The computer approves an install itself.
       */
      devices(d) {
        const browser =
          '<div class="row">' +
          I.globe +
          '<span class="l">' +
          (mobile ? "This phone" : "This browser") +
          '</span><button class="btn ' +
          (S.installed ? "btn-secondary" : "btn-primary") +
          " dbtn" +
          (S.installing ? " busy" : "") +
          '" data-act="install"' +
          (S.installing || S.installed ? " disabled" : "") +
          ">" +
          (S.installed
            ? "Installed"
            : S.installing
              ? "Opening\u2026"
              : mobile
                ? "Add"
                : "Install") +
          "</button></div>"

        const computers = d.devices
          .map(
            (
              /** @type {{ id: string; name: string; platform: string; online: boolean; install: { want: boolean; state: string } | null }} */ c,
            ) => {
              const i = c.install
              const busy = S.busy === "device:" + c.id
              const installingHere = S.installingDevice === c.id

              const failedHere =
                S.failedDevice === c.id && (!i || (i.want && i.state === "waiting"))

              const sub = installingHere
                ? "Installing\u2026"
                : failedHere
                  ? "Desktop didn't answer"
                  : !i
                    ? c.online
                      ? "Online"
                      : "Offline"
                    : !i.want
                      ? "Removing\u2026"
                      : i.state === "installed"
                        ? "Installed"
                        : "Approve on " + esc(c.name)

              /** @type {[string, boolean, string] | null} */
              const ask = installingHere
                ? [
                    '<span class="dspin" aria-hidden="true"></span>Installing',
                    true,
                    "btn-secondary loading",
                  ]
                : failedHere
                  ? ["Retry", true, "btn-secondary"]
                  : !i
                    ? ["Install", true, "btn-secondary"]
                    : !i.want
                      ? null
                      : i.state === "installed"
                        ? ["Remove", false, "btn-secondary"]
                        : ["Cancel", false, "btn-ghost"]

              const label =
                installingHere && ask ? ask[0] : busy ? "Saving\u2026" : ask ? ask[0] : ""

              const button =
                ask === null
                  ? ""
                  : '<button class="btn ' +
                    ask[2] +
                    " dbtn" +
                    (busy && !installingHere ? " busy" : "") +
                    '" data-act="device" data-id="' +
                    esc(c.id) +
                    '" data-want="' +
                    ask[1] +
                    '"' +
                    (S.busy || installingHere ? " disabled" : "") +
                    ">" +
                    label +
                    "</button>"

              return (
                '<div class="row">' +
                (c.platform === "darwin" ? I.laptop : I.monitor) +
                '<span class="l one"><span class="tt">' +
                esc(c.name) +
                '</span><span class="sub' +
                (failedHere ? " err" : "") +
                '">' +
                sub +
                "</span></span>" +
                button +
                "</div>"
              )
            },
          )
          .join("")

        const lh = localHost || null

        const localRegistered = Boolean(
          lh && d.devices.some((/** @type {{ id: string }} */ c) => c.id === lh.device),
        )

        const localInstalling = Boolean(lh && S.installingDevice === lh.device)
        const localFailed = Boolean(lh && S.failedDevice === lh.device)

        const localRow =
          lh && !localRegistered && !mobile
            ? '<div class="row" data-local-device="' +
              esc(lh.device) +
              '">' +
              (lh.platform === "darwin" ? I.laptop : I.monitor) +
              '<span class="l one"><span class="tt">' +
              esc(lh.name) +
              '</span><span class="sub' +
              (localFailed ? " err" : "") +
              '">' +
              (localInstalling
                ? "Connecting\u2026"
                : localFailed
                  ? "Desktop didn't answer"
                  : "This computer") +
              '</span></span><button class="btn ' +
              (localInstalling ? "btn-secondary loading" : "btn-secondary") +
              ' dbtn" data-act="connect-install"' +
              (S.busy || localInstalling ? " disabled" : "") +
              ">" +
              (localInstalling
                ? '<span class="dspin" aria-hidden="true"></span>Installing'
                : localFailed
                  ? "Retry"
                  : "Install") +
              "</button></div>"
            : ""

        const desktopRow =
          d.devices.length === 0 && !lh && !mobile
            ? '<div class="row">' +
              I.laptop +
              '<span class="l one"><span class="tt">OpenBelt Desktop</span><span class="sub">macOS \u00b7 Apple Silicon</span></span>' +
              '<a class="btn btn-secondary dbtn" href="/_desktop/download">Download</a>' +
              "</div>"
            : ""

        const none =
          d.devices.length === 0 && mobile ? '<p class="note">No computers connected yet.</p>' : ""

        return (
          '<div class="list">' +
          browser +
          computers +
          localRow +
          desktopRow +
          "</div>" +
          none +
          (S.saveError ? '<p class="note error">' + esc(S.saveError) + "</p>" : "") +
          '<a class="textbtn" href="/settings/devices">' +
          I.settings +
          "All devices in Settings</a>"
        )
      },
      remixes(d) {
        const hidden = d.remixes.looked - d.remixes.shown.length
        const older = d.remixes.count - d.remixes.looked

        const rows = d.remixes.shown
          .map(
            (/** @type {{ url: string; app: string; by?: string; at: string }} */ r) =>
              '<a class="row" href="' +
              esc(r.url) +
              '"><span class="app-tile" style="--tile:var(--openbelt-color-muted)">' +
              esc(r.app.slice(0, 1)) +
              '</span><span class="l"><span class="t">' +
              esc(r.app) +
              '</span><span class="s">' +
              esc((r.by ? r.by + " \u00b7 " : "") + ago(r.at)) +
              "</span></span>" +
              chev +
              "</a>",
          )
          .join("")

        const notes = [
          hidden > 0
            ? rows
              ? hidden + " more " + (hidden === 1 ? "is" : "are") + " private."
              : hidden === 1
                ? "1 remix, and it is private."
                : hidden + " remixes, all private."
            : "",
          older > 0
            ? older + " older " + (older === 1 ? "one is" : "ones are") + " not listed."
            : "",
        ]
          .filter(Boolean)
          .join(" ")

        return (
          (rows ? '<div class="rlist">' + rows + "</div>" : "") +
          (notes ? '<p class="note">' + notes + "</p>" : "")
        )
      },
      history(d) {
        const live = d.live ? d.live.version : null

        /** @param {string} by */
        const who = (by) => (by === d.owner.email && d.owner.name ? d.owner.name : by)

        const versions = d.details.versions
          .toSorted(
            (/** @type {{ deployedAt: string }} */ x, /** @type {{ deployedAt: string }} */ y) =>
              y.deployedAt.localeCompare(x.deployedAt),
          )
          .map((/** @type {{ version: string; deployedAt: string; by: string }} */ v) => {
            const active = S.seen === v.version

            const text =
              '<span class="l">' +
              esc(when(v.deployedAt)) +
              '<span class="sub">' +
              esc(who(v.by)) +
              "</span></span>"

            if (v.version === live) {
              return (
                '<div class="vrow">' +
                (S.seen
                  ? '<button class="row" data-act="unsee" aria-label="Back to the live version">' +
                    text +
                    '<span class="pill live">Live</span></button>'
                  : '<div class="row">' + text + '<span class="pill live">Live</span></div>') +
                "</div>"
              )
            }

            const right = active
              ? S.seeing
                ? '<span class="spin" aria-label="Opening"></span>'
                : '<span class="pill seen">' + I.eye + "Viewing</span>"
              : ""

            const act = active
              ? '<div class="vact">' +
                (S.versionError ? '<p class="note error">' + esc(S.versionError) + "</p>" : "") +
                makeButton("btn btn-primary") +
                "</div>"
              : ""

            return (
              '<div class="vrow' +
              (active ? " on" : "") +
              '"><button class="row" data-act="see" data-version="' +
              esc(v.version) +
              '"' +
              (S.making ? " disabled" : "") +
              ">" +
              text +
              right +
              "</button>" +
              act +
              "</div>"
            )
          })
          .join("")

        const made = S.made
          ? '<div class="made"><span class="okdot"></span><span class="l">' +
            esc(S.made.label) +
            " is live. Open pages reloaded.</span>" +
            (S.made.was
              ? '<button class="textbtn" data-act="undo"' +
                (S.making ? " disabled" : "") +
                ">" +
                I.undo +
                (S.making ? "Undoing\u2026" : "Undo") +
                "</button>"
              : "") +
            "</div>"
          : ""

        const envs = d.details.environments
          .filter((/** @type {{ env: string }} */ e) => !e.env.startsWith("history-"))
          .map(
            (/** @type {{ env: string; note?: string; lastWrite?: string; by?: string }} */ e) =>
              '<div class="row"><span class="l">' +
              esc(e.env) +
              '<span class="sub">' +
              [esc(e.note), esc(ago(e.lastWrite)), esc(e.by)].filter((x) => x).join(" \u00b7 ") +
              "</span></span></div>",
          )
          .join("")

        return (
          made +
          (S.versionError && !S.seen
            ? '<p class="note error">' + esc(S.versionError) + "</p>"
            : "") +
          (versions
            ? '<div class="list">' + versions + "</div>"
            : '<p class="note">No versions yet.</p>') +
          (envs
            ? '<div><div class="glabel">Preview environments</div><div class="list">' +
              envs +
              "</div></div>"
            : "")
        )
      },
      data(d) {
        const cs = d.details.collections

        if (!cs.length) return '<p class="note">No collections yet.</p>'

        return (
          '<div class="list">' +
          cs
            .map(
              (
                /** @type {{ name: string; lastWrite?: string; ruled?: boolean; writable?: boolean; docs: number }} */ c,
              ) =>
                '<div class="row">' +
                I.data +
                '<span class="l"><span class="mono">' +
                esc(c.name) +
                '</span><span class="sub">' +
                [
                  c.lastWrite ? "Last write " + esc(ago(c.lastWrite)) : "No writes yet",
                  c.ruled ? "rules set" : "",
                  c.writable ? "other apps can write" : "",
                ]
                  .filter((x) => x)
                  .join(" \u00b7 ") +
                '</span></span><span class="v">' +
                c.docs +
                (c.docs === 1 ? " doc" : " docs") +
                "</span></div>",
            )
            .join("") +
          "</div>"
        )
      },
      stats(d) {
        const u = d.details.usage
        const r = S.range
        const w = u.windows[r]
        const was = u.before[r]

        /** @param {number} n */
        const num = (n) => (n || 0).toLocaleString()

        /**
         * @param {number} n
         * @param {string} one
         * @param {string} many
         */
        const plural = (n, one, many) => num(n) + " " + (n === 1 ? one : many)

        /**
         * @param {number} nowVal
         * @param {number} before
         */
        const change = (nowVal, before) => {
          if (!was || !before) return ""

          const p = Math.round(((nowVal - before) / before) * 100)

          return (p >= 0 ? "\u25B2 " : "\u25BC ") + Math.abs(p) + "% on the " + r + " days before"
        }

        /**
         * @param {string} k
         * @param {string} n
         * @param {string} line
         * @param {string} cls
         */
        const kpiTile = (k, n, line, cls) =>
          '<div class="kpi"><div class="k">' +
          k +
          '</div><div class="n">' +
          n +
          "</div>" +
          (line ? '<div class="d' + (cls ? " " + cls : "") + '">' + line + "</div>" : "") +
          "</div>"

        const seg =
          '<div class="seg" role="group" aria-label="Days shown">' +
          ["7", "30", "90"]
            .map(
              (n) =>
                '<button data-act="range" data-value="' +
                n +
                '" aria-pressed="' +
                (r === n) +
                '">' +
                n +
                " days</button>",
            )
            .join("") +
          "</div>"

        const peopleChange = was ? change(w.people, was.people) : ""
        const opensChange = was ? change(w.opens, was.opens) : ""

        const tiles =
          '<div class="kpis">' +
          kpiTile(
            "People",
            num(w.people),
            peopleChange,
            peopleChange.startsWith("\u25B2") ? "up" : "",
          ) +
          kpiTile(
            "Opens",
            num(w.opens),
            opensChange,
            opensChange.startsWith("\u25B2") ? "up" : "",
          ) +
          kpiTile(
            "Function runs",
            num(w.runs),
            w.failed ? plural(w.failed, "failed", "failed") : "none failed",
            w.failed ? "bad" : "",
          ) +
          kpiTile(
            "Last opened",
            u.lastOpened
              ? esc(
                  u.lastOpened.length === 10
                    ? new Date(u.lastOpened + "T00:00:00Z").toLocaleDateString(undefined, {
                        month: "short",
                        day: "numeric",
                        timeZone: "UTC",
                      })
                    : ago(u.lastOpened),
                )
              : "Never",
            w.visitors ? plural(w.visitors, "public visitor", "public visitors") : "",
            "",
          ) +
          "</div>"

        const count = Number(r)

        /** @type {Map<string, { day: string; people: number; visitors: number; opens: number }>} */
        const byDay = new Map(
          u.days.map(
            (/** @type {{ day: string; people: number; visitors: number; opens: number }} */ x) => [
              x.day,
              x,
            ],
          ),
        )

        const series = []

        for (let i = count - 1; i >= 0; i--) {
          const at = new Date(Date.now() - i * 864e5).toISOString().slice(0, 10)
          const x = byDay.get(at)

          series.push({ at, n: x ? x.people + x.visitors : 0, opens: x ? x.opens : 0 })
        }

        const most = Math.max(1, ...series.map((x) => x.n))
        const W = 300
        const H = 96
        const gap = count > 30 ? 1 : 2
        const bw = (W - gap * (count - 1)) / count

        /** @param {string} at */
        const md = (at) =>
          new Date(at + "T00:00:00Z").toLocaleDateString(undefined, {
            month: "short",
            day: "numeric",
            timeZone: "UTC",
          })

        const bars = series
          .map((x, i) => {
            const h = x.n ? Math.max(2, (x.n / most) * (H - 4)) : 0

            return (
              '<rect class="bar' +
              (i === count - 1 ? " now" : "") +
              '" x="' +
              (i * (bw + gap)).toFixed(2) +
              '" y="' +
              (H - h).toFixed(2) +
              '" width="' +
              bw.toFixed(2) +
              '" height="' +
              h.toFixed(2) +
              '" rx="1.5"><title>' +
              esc(md(x.at)) +
              ": " +
              plural(x.n, "person", "people") +
              ", " +
              plural(x.opens, "open", "opens") +
              "</title></rect>"
            )
          })
          .join("")

        const chart =
          '<div class="chart"><div class="top"><b>People a day</b><span>Most: ' +
          num(most) +
          '</span></div><svg viewBox="0 0 ' +
          W +
          " " +
          H +
          '" preserveAspectRatio="none" role="img" aria-label="People who opened it each day">' +
          '<line class="grid" x1="0" x2="' +
          W +
          '" y1="' +
          H / 2 +
          '" y2="' +
          H / 2 +
          '"/>' +
          bars +
          '</svg><div class="axis"><span>' +
          esc(md(series[0]?.at ?? "")) +
          "</span><span>Today</span></div></div>"

        const people = u.people.filter(
          (/** @type {{ opens: Record<string, number> }} */ p) => (p.opens[r] ?? 0) > 0,
        )

        const shown = S.everyone ? people : people.slice(0, 5)
        const tint = __TINT_STYLE_FN__

        /** @param {{ name: string; email: string }} p */
        const initials = (p) =>
          esc(
            (p.name || p.email)
              .split(/[\s@.]+/)
              .filter((x) => x)
              .slice(0, 2)
              .map((x) => x[0])
              .join(""),
          )

        const who = people.length
          ? '<div><div class="glabel">Who opens it</div><div class="list">' +
            shown
              .map(
                (
                  /** @type {{ email: string; name: string; opens: Record<string, number>; last: string }} */ p,
                ) =>
                  '<div class="row"><span class="avatar" style="' +
                  tint(p.email) +
                  '">' +
                  initials(p) +
                  '</span><span class="l">' +
                  esc(p.name) +
                  '<span class="sub">' +
                  plural(p.opens[r] ?? 0, "open", "opens") +
                  '</span></span><span class="v">' +
                  esc(ago(p.last)) +
                  "</span></div>",
              )
              .join("") +
            (people.length > 5 && !S.everyone
              ? '<button class="row" data-act="everyone">' +
                I.users +
                '<span class="l">All ' +
                plural(people.length, "person", "people") +
                "</span>" +
                chev +
                "</button>"
              : "") +
            "</div></div>"
          : ""

        const sources = u.sources.filter(
          (/** @type {{ visitors: Record<string, number> }} */ x) => (x.visitors[r] ?? 0) > 0,
        )

        const linked = sources.reduce(
          (/** @type {number} */ a, /** @type {{ visitors: Record<string, number> }} */ x) =>
            a + (x.visitors[r] ?? 0),
          0,
        )

        /** @param {{ source: string }} x */
        const label = (x) =>
          x.source === "direct" ? "Direct" : x.source === "other" ? "Other links" : esc(x.source)

        const from = sources.length
          ? '<div><div class="glabel">Public link</div><div class="list"><div class="row">' +
            I.globe +
            '<span class="l">Visitors</span><span class="v">' +
            num(w.visitors) +
            "</span></div>" +
            sources
              .map((/** @type {{ source: string; visitors: Record<string, number> }} */ x) => {
                const p = Math.round(((x.visitors[r] ?? 0) / linked) * 100)

                return (
                  '<div class="row"><span class="l">' +
                  label(x) +
                  '<span class="meter"><i style="width:' +
                  p +
                  '%"></i></span></span><span class="v">' +
                  p +
                  "%</span></div>"
                )
              })
              .join("") +
            "</div></div>"
          : ""

        const none =
          !w.opens && !w.runs
            ? '<p class="note">Nobody opened it in the last ' + r + " days.</p>"
            : ""

        return seg + tiles + chart + none + who + from
      },
      logs(d) {
        const lines = d.details.logs

        if (!lines.length) return '<p class="note">No log lines yet.</p>'

        /** @param {string} iso */
        const time = (iso) =>
          new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })

        return (
          "<p>" +
          (errors()
            ? '<span class="okdot bad"></span>' + errors() + (errors() === 1 ? " error" : " errors")
            : '<span class="okdot"></span>No errors') +
          '</p><pre class="log">' +
          lines
            .map(
              (/** @type {{ level: string; at: string; message: string }} */ l) =>
                '<span class="' +
                esc(l.level) +
                '">' +
                esc(time(l.at)) +
                " " +
                esc(l.level.padEnd(5)) +
                " " +
                esc(l.message) +
                "</span>",
            )
            .join("\n") +
          "</pre>"
        )
      },
    }

    /** @param {string} id */
    const page = (id) => {
      const t = TITLES[id]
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

    const shareValue = () => {
      const v = document.querySelector("#name-share .mv")

      if (v) v.textContent = S.data ? (VIEW[S.data.view]?.title ?? "") : ""
    }

    const drawBar = () => {
      if (!S.seen) {
        bar.remove()
        frame.classList.remove("previewing")

        return
      }

      const v = versionOf(S.seen)

      bar.innerHTML =
        I.eye +
        '<span class="l"><b>Viewing</b> \u00b7 ' +
        esc(v ? when(v.deployedAt) : "") +
        ' <span class="s">\u00b7 a copy of the live data</span></span>' +
        (narrow.matches
          ? '<button class="pvbtn" data-act="versions">Versions</button>' +
            makeButton("pvbtn primary")
          : '<button class="pvbtn" data-act="unsee">Close</button>')

      if (!bar.isConnected) frame.prepend(bar)

      frame.classList.add("previewing")
    }

    const DESKTOP = "http://127.0.0.1:47821"

    /**
     * OpenBelt Desktop on this computer, asked when Devices shows: its device id, name, platform, and synced workspaces, plus a
     * background prefetch of this app's desktop metadata so clicking Install opens the prewarmed sheet right away.
     */
    /** @type {{ device: string; name: string; platform: string; workspaces: Array<string> } | null | false} */
    let localHost = false

    /** @type {string | null | false} */
    let localDevice = false

    /** @type {Promise<void>} */
    let localAsked = Promise.resolve()
    let localAskedAt = 0

    const prefetchLocal = () => {
      const origin = new URL(inner.dataset.src ?? "", location.href).origin

      fetch(DESKTOP + "/prefetch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ origin }),
      }).catch(() => {})
    }

    const askLocal = () => {
      if (Date.now() - localAskedAt < 5000) return

      const prevKey = localHost ? localHost.device + "|" + localHost.workspaces.join(",") : ""

      localAskedAt = Date.now()
      localDevice = null
      localAsked = fetch(DESKTOP + "/health")
        .then((r) => (r.ok ? r.json() : null))
        .then(
          (h) => {
            if (h && h.ok && typeof h.device === "string" && h.device !== "") {
              const platform = typeof h.platform === "string" ? h.platform : "darwin"

              localHost = {
                device: h.device,
                name:
                  typeof h.deviceName === "string" && h.deviceName !== ""
                    ? h.deviceName
                    : platform === "darwin"
                      ? "This Mac"
                      : "This computer",
                platform,
                workspaces: Array.isArray(h.workspaces) ? h.workspaces : [],
              }
              localDevice = localHost.device

              if (localHost.workspaces.includes(location.origin)) prefetchLocal()
            } else {
              localHost = false
              localDevice = false
            }

            const nextKey = localHost ? localHost.device + "|" + localHost.workspaces.join(",") : ""

            if (nextKey !== prevKey && S.open && S.nav[S.nav.length - 1] === "devices") render()

            return undefined
          },
          () => {
            localHost = false
            localDevice = false

            if (prevKey !== "" && S.open && S.nav[S.nav.length - 1] === "devices") render()

            return undefined
          },
        )
    }

    /** Connect the running local OpenBelt Desktop to this workspace so it registers and gets a session. */
    const connectLocal = async () => {
      if (localDevice === null) await localAsked

      if (!localHost) return null

      const cRes = await fetch("/_desktop/connect", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ form: C.form, device: localHost.device }),
      })

      const cBody = await cRes.json().catch(() => null)

      if (!cRes.ok || !cBody || !cBody.ok) return null

      const dRes = await fetch(DESKTOP + "/connect", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workspace: cBody.workspace, ticket: cBody.ticket ?? null }),
      })

      const dBody = await dRes.json().catch(() => null)

      if (!dRes.ok || !dBody || !dBody.ok) return null

      if (!localHost.workspaces.includes(location.origin)) {
        localHost = { ...localHost, workspaces: [...localHost.workspaces, location.origin] }
      }

      return localHost.device
    }

    /**
     * Center of the viewport in OS screen coordinates, so Desktop centers the permission sheet on this browser window.
     * @param {MouseEvent} ev
     */
    const screenCenterFor = (ev) => {
      const hasEvScreen =
        ev.isTrusted &&
        Number.isFinite(ev.screenX) &&
        Number.isFinite(ev.screenY) &&
        (ev.screenX !== 0 || ev.screenY !== 0)

      const originX = hasEvScreen
        ? Math.round(ev.screenX - ev.clientX)
        : Math.round(
            (screenX || 0) + Math.max(0, Math.round(((outerWidth || innerWidth) - innerWidth) / 2)),
          )

      const originY = hasEvScreen
        ? Math.round(ev.screenY - ev.clientY)
        : Math.round((screenY || 0) + Math.max(0, (outerHeight || innerHeight) - innerHeight))

      return { x: Math.round(originX + innerWidth / 2), y: Math.round(originY + innerHeight / 2) }
    }

    /**
     * Ask Desktop on this computer to open its prewarmed permission sheet for this app right away.
     * @param {string} deviceId
     * @param {MouseEvent} ev
     */
    const openLocal = (deviceId, ev) => {
      const origin = new URL(inner.dataset.src ?? "", location.href).origin

      S.installingDevice = deviceId
      S.failedDevice = null

      /** @param {boolean} ok */
      const finish = (ok) => {
        if (S.installingDevice === deviceId) S.installingDevice = null

        if (!ok) S.failedDevice = deviceId

        render()
      }

      fetch(DESKTOP + "/open-install", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          origin,
          slug: C.app,
          clickAt: Date.now(),
          center: screenCenterFor(ev),
        }),
      })
        .then((r) =>
          r
            .json()
            .then((b) => ({ statusOk: r.ok, b }))
            .catch(() => ({ statusOk: false, b: null })),
        )
        .then(
          ({ statusOk, b }) => {
            const ok = Boolean(statusOk && b && b.ok && b.shown !== false)

            finish(ok)

            if (!ok) {
              // Roll back a server-side "waiting" intent when Desktop failed to show the prompt on this computer.
              const dev = S.data?.devices?.find(
                (/** @type {{ id: string }} */ c) => c.id === deviceId,
              )

              if (dev?.install && dev.install.want && dev.install.state === "waiting") {
                fetch("/a/" + encodeURIComponent(C.app) + "/_panel", {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({ form: C.form, device: { id: deviceId, want: false } }),
                })
                  .then((r) => (r.ok ? r.json() : null))
                  .then((body) => {
                    if (body && body.devices && S.data) {
                      S.data.devices = body.devices
                      render()
                    }

                    return undefined
                  })
                  .catch(() => {})
              }

              return null
            }

            return fetch(DESKTOP + "/wait-install", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ origin }),
            })
              .then((r) => (r.ok ? r.json() : null))
              .then(
                (w) => {
                  if (w && w.ok && S.open && S.nav[S.nav.length - 1] === "devices") {
                    load().catch(() => {})
                  }

                  return w
                },
                () => null,
              )
          },
          () => {
            finish(false)

            return null
          },
        )
    }

    /**
     * Wake Desktop on this computer right after Remove/Cancel so it acts immediately instead of waiting for its 3 s poll.
     * @param {string} deviceId
     */
    const syncLocal = async (deviceId) => {
      if (localDevice === null) await localAsked

      if (localDevice !== deviceId) return

      const ok = await fetch(DESKTOP + "/sync-now", { method: "POST" }).then(
        (r) => r.ok,
        () => false,
      )

      if (ok && S.open && S.nav[S.nav.length - 1] === "devices") await load()
    }

    const render = () => {
      toggle.setAttribute("aria-expanded", String(S.open))

      if (S.open && S.nav[S.nav.length - 1] === "devices") askLocal()

      if (shell) shell.classList.toggle("panel-open", S.open)

      panel.classList.toggle("open", S.open)
      panel.innerHTML = S.open ? (S.nav.length ? page(S.nav[S.nav.length - 1] ?? "") : root()) : ""
      pop.hidden = !S.share
      scrim.hidden = !S.share
      pop.innerHTML = S.share ? sharePop() : ""
      shareValue()
      drawBar()
    }

    const load = async () => {
      S.error = null

      try {
        const answer = await fetch("/a/" + encodeURIComponent(C.app) + "/_panel", {
          headers: { accept: "application/json" },
        })

        const body = await answer.json().catch(() => null)

        if (!answer.ok || !body) {
          throw new Error(
            body && body.error
              ? body.error
              : "Couldn't load this app's details. Reload the page to try again.",
          )
        }

        S.data = body

        if (window.openbeltNotify)
          S.notify = await window.openbeltNotify.state(C.app).catch(() => null)
      } catch (e) {
        S.error = e instanceof Error ? e.message : String(e)
      }

      render()
    }

    const openShare = () => {
      S.share = true
      S.vis = false
      S.pending = null
      S.secrets = null
      S.saveError = null

      if (!S.data) load().catch(() => {})

      render()
    }

    const closeShare = () => {
      S.share = false
      S.vis = false
      S.pending = null
      S.secrets = null
      S.saveError = null
    }

    const signal = window.openbeltFrame?.signal
    const sig = signal ? { signal } : undefined

    document.getElementById("name-btn")?.addEventListener("click", () => {
      if (S.data) shareValue()
      else if (manage) {
        load()
          .then(() => {
            shareValue()

            return undefined
          })
          .catch(() => {})
      }
    })
    scrim.addEventListener(
      "click",
      () => {
        if (S.share && !S.saving) {
          closeShare()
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
          closeShare()
          render()
        }
      },
      sig,
    )

    /** @param {Record<string, unknown>} change */
    const versionPost = async (change) => {
      const answer = await fetch("/a/" + encodeURIComponent(C.app) + "/_panel", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(Object.assign({ form: C.form }, change)),
      })

      const body = await answer.json().catch(() => null)

      if (!answer.ok) {
        throw new Error(body && body.error ? body.error : "Couldn't do that. Try again.")
      }

      return body
    }

    // History's POSTs, one at a time: two quick clicks land in the order they were made, so the frame shows the last one clicked.
    /** @type {Promise<unknown>} */
    let queue = Promise.resolve()

    /** @param {Record<string, unknown>} change */
    const queued = (change) => {
      const next = queue.then(() => versionPost(change))

      queue = next.catch(() => {})

      return next
    }

    /** @param {string} version */
    const see = async (version) => {
      S.seen = version
      S.seeing = true
      S.versionError = null
      S.made = null

      if (narrow.matches) S.open = false

      render()

      try {
        const body = /** @type {{ previewUrl: string }} */ (await queued({ preview: version }))

        if (S.seen !== version) return

        frame.dataset.previewing = "1"
        inner.addEventListener(
          "load",
          () => {
            if (S.seen === version) {
              S.seeing = false
              render()
            }
          },
          { once: true },
        )
        inner.src = new URL(inner.dataset.src ?? "", location.href).origin + body.previewUrl
      } catch (e) {
        S.seen = null
        S.seeing = false
        S.versionError = e instanceof Error ? e.message : String(e)
        S.open = true
        render()
      }
    }

    const unsee = () => {
      S.seen = null
      S.seeing = false
      delete frame.dataset.previewing
      inner.src = inner.dataset.src ?? ""
      render()
    }

    /**
     * @param {string} version
     * @param {boolean} undo
     */
    const makeLive = async (version, undo) => {
      if (S.making) return

      const v = versionOf(version)

      S.making = true
      S.versionError = null
      render()

      try {
        const body = /** @type {{ previous: string | null }} */ (
          await queued({
            live: version,
            from: S.data && S.data.live ? S.data.live.version : undefined,
          })
        )

        S.making = false
        S.made = undo ? null : { label: v ? when(v.deployedAt) : "It", was: body.previous }
        S.seen = null
        S.seeing = false
        delete frame.dataset.previewing
        inner.src = inner.dataset.src ?? ""
        S.open = true
        S.nav = ["history"]
        await load()
      } catch (e) {
        S.making = false
        S.versionError = e instanceof Error ? e.message : String(e)
        render()
      }
    }

    narrow.addEventListener("change", () => render(), sig)

    // While Devices shows a computer still approving or removing this app, it asks again every few seconds.
    const pollDevices = setInterval(() => {
      const waiting =
        S.data &&
        S.data.devices.some(
          (/** @type {{ install?: { want: boolean; state: string } | null }} */ c) =>
            c.install && (!c.install.want || c.install.state !== "installed"),
        )

      if (
        S.open &&
        S.nav[S.nav.length - 1] === "devices" &&
        waiting &&
        !S.busy &&
        !document.hidden
      ) {
        load().catch(() => {})
      }
    }, 3000)

    signal?.addEventListener("abort", () => clearInterval(pollDevices))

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
        await load()
      } catch (e) {
        S.saving = false
        S.busy = null
        S.saveError = e instanceof Error ? e.message : String(e)
        render()
      }
    }

    /**
     * @param {"op" | "fn"} kind
     * @param {string} name
     * @param {string} [op]
     */
    const toggled = (kind, name, op) => {
      const block = JSON.parse(JSON.stringify(S.data.details.public || {}))
      const part = kind === "op" ? "collections" : "functions"
      const all = block[part] || {}

      if (kind === "op") {
        /** @type {Array<string>} */
        const has = all[name] || []

        const next =
          op !== undefined && has.includes(op)
            ? has.filter((x) => x !== op)
            : op !== undefined
              ? has.concat([op])
              : has

        if (next.length > 0) all[name] = next
        else delete all[name]
      } else if (all[name]) {
        delete all[name]
      } else {
        all[name] = { secrets: [], uses: [] }
      }

      if (Object.keys(all).length > 0) block[part] = all
      else delete block[part]

      return block
    }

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
          closeShare()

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
          openShare()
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
            { public: toggled("op", t.dataset.c ?? "", t.dataset.op) },
            "op:" + (t.dataset.c ?? "") + ":" + (t.dataset.op ?? ""),
          ).catch(() => {})
        } else if (act === "fn" && S.data) {
          save({ public: toggled("fn", t.dataset.f ?? "") }, "fn:" + (t.dataset.f ?? "")).catch(
            () => {},
          )
        } else if (act === "see" && !S.making) {
          see(t.dataset.version ?? "").catch(() => {})
        } else if (act === "unsee" && !S.making) {
          unsee()
        } else if (act === "make" && S.seen) {
          makeLive(S.seen, false).catch(() => {})
        } else if (act === "undo" && S.made && S.made.was) {
          makeLive(S.made.was, true).catch(() => {})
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
        } else if (act === "connect-install" && S.data && !S.busy && localHost) {
          const deviceId = localHost.device

          S.installingDevice = deviceId
          S.failedDevice = null
          S.saveError = null
          render()
          connectLocal()
            .then((connected) => {
              if (!connected) {
                if (S.installingDevice === deviceId) S.installingDevice = null

                S.failedDevice = deviceId
                render()

                return null
              }

              openLocal(deviceId, event)

              return fetch("/a/" + encodeURIComponent(C.app) + "/_panel", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ form: C.form, device: { id: deviceId, want: true } }),
              })
                .then((r) => (r.ok ? r.json() : null))
                .then((body) => {
                  if (body && body.devices && S.data) {
                    S.data.devices = body.devices
                    render()
                  }

                  return undefined
                })
                .catch(() => {})
            })
            .catch(() => {
              if (S.installingDevice === deviceId) S.installingDevice = null

              S.failedDevice = deviceId
              render()
            })
        } else if (act === "device" && S.data && !S.busy) {
          const deviceId = t.dataset.id ?? ""
          const want = t.dataset.want === "true"

          S.failedDevice = null

          const devRecord = S.data.devices.find(
            (/** @type {{ id: string; online?: boolean }} */ c) => c.id === deviceId,
          )

          const triggerLocalInstall = () => {
            if (localDevice !== deviceId) return

            if (
              localHost &&
              (!localHost.workspaces.includes(location.origin) || !devRecord?.online)
            ) {
              S.installingDevice = deviceId
              render()
              connectLocal()
                .then((ok) => {
                  if (ok) openLocal(deviceId, event)
                  else {
                    if (S.installingDevice === deviceId) S.installingDevice = null

                    S.failedDevice = deviceId
                    render()
                  }

                  return undefined
                })
                .catch(() => {
                  if (S.installingDevice === deviceId) S.installingDevice = null

                  S.failedDevice = deviceId
                  render()
                })

              return
            }

            openLocal(deviceId, event)
          }

          // Installing onto this computer: ask Desktop directly so the prewarmed sheet opens immediately.
          if (want && localDevice === deviceId) triggerLocalInstall()
          else if (want && localDevice === null) {
            localAsked
              .then(() => {
                triggerLocalInstall()

                return undefined
              })
              .catch(() => {})
          }

          S.busy = "device:" + deviceId
          S.saveError = null
          render()
          fetch("/a/" + encodeURIComponent(C.app) + "/_panel", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ form: C.form, device: { id: deviceId, want } }),
          })
            .then((r) =>
              r
                .json()
                .then((body) => ({ ok: r.ok, body }))
                .catch(() => ({ ok: false, body: null })),
            )
            .then(
              ({ ok, body }) => {
                if (ok && body && body.devices) {
                  S.data.devices = body.devices

                  if (!want) syncLocal(deviceId).catch(() => {})
                } else {
                  S.saveError = body && body.error ? body.error : "Couldn't do that. Try again."
                }

                return undefined
              },
              () => {
                S.saveError = "Couldn't do that. Try again."

                return undefined
              },
            )
            .finally(() => {
              S.busy = null
              render()
            })
        } else if (act === "install" && !S.installing) {
          const appOrigin = new URL(inner.dataset.src ?? "", location.href).origin

          const openPopup = () => {
            const targetUrl = appOrigin + "/_install"

            const opened = mobile
              ? window.open(targetUrl, "_blank")
              : window.open(targetUrl, "openbelt-install-" + C.app, "popup,width=460,height=540")

            if (!opened) location.href = targetUrl
          }

          if (typeof navigator.install === "function") {
            S.installing = true
            render()
            navigator
              .install({
                manifest: appOrigin + "/_pwa/manifest.webmanifest",
                manifestId: appOrigin + "/",
              })
              .then(
                () => {
                  S.installed = true

                  return undefined
                },
                (e) => {
                  if (!e || e.name !== "AbortError") openPopup()

                  return undefined
                },
              )
              .finally(() => {
                S.installing = false
                render()
              })
          } else {
            openPopup()
          }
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
        openShare()

        return
      }

      S.open = true
      closeShare()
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
            closeShare()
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
}
