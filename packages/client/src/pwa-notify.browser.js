{
  const init = () => {
    if (
      !("serviceWorker" in navigator) ||
      !("PushManager" in window) ||
      !("Notification" in window)
    )
      return

    /**
     * @param {string} method
     * @param {string} path
     * @param {unknown} [body]
     */
    const send = (method, path, body) =>
      fetch(path, {
        method,
        credentials: "same-origin",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }).then(async (response) => {
        const answer = await response.json()

        if (!response.ok) throw Error(answer.error || "refused")

        return answer
      })

    /** @param {ArrayBuffer} bytes */
    const b64 = (bytes) =>
      btoa(String.fromCharCode(...new Uint8Array(bytes)))
        .replace(/[+]/g, "-")
        .replace(/[/]/g, "_")
        .replace(/=+$/, "")

    const subscription = async () => {
      const registration = await navigator.serviceWorker.getRegistration("/")

      return registration ? registration.pushManager.getSubscription() : null
    }

    const deviceOn = async () => {
      if (Notification.permission !== "granted") return false

      const current = await subscription()

      return current !== null && Boolean((await send("POST", "/_push/status", current)).on)
    }

    const turnOnDevice = async () => {
      if ((await Notification.requestPermission()) !== "granted") return false

      const registration = await navigator.serviceWorker
        .register("/_pwa/sw.js", { scope: "/" })
        .then(() => navigator.serviceWorker.ready)

      /** @type {{ key: string }} */
      const { key } = await send("GET", "/_push")
      let current = await registration.pushManager.getSubscription()

      if (
        current &&
        current.options.applicationServerKey &&
        b64(current.options.applicationServerKey) !== key
      ) {
        await current.unsubscribe()
        current = null
      }

      current ??= await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: Uint8Array.from(
          atob(key.replace(/-/g, "+").replace(/_/g, "/")),
          (c) => c.charCodeAt(0),
        ),
      })

      return Boolean((await send("POST", "/_push", current)).on)
    }

    /** @param {string} app */
    const state = async (app) => {
      /** @type {{ state: string }} */
      const { state: currentState } = await send("GET", "/_push/apps/" + encodeURIComponent(app))

      return {
        state: currentState,
        on: currentState === "on" && (await deviceOn()),
        blocked: Notification.permission === "denied",
      }
    }

    /**
     * @param {string} app
     * @param {boolean} on
     */
    const answer = async (app, on) => {
      if (on && !(await turnOnDevice())) return state(app)

      await send("POST", "/_push/apps/" + encodeURIComponent(app), { on })
      const now = await state(app)

      dispatchEvent(new CustomEvent("openbelt:notify", { detail: now }))

      return now
    }

    window.openbeltNotify = { state, answer }

    const prompt = () => {
      const host = document.querySelector("dialog.launcher[open]") ?? document.body
      const frame = host.querySelector("main.stage > .frame, .launch-frame")
      const app = decodeURIComponent(location.pathname.split("/")[2] || "")

      if (!frame || !app || !/^\/(?:a|_apps)\//.test(location.pathname)) return

      state(app)
        .then((now) => {
          if (
            !frame.isConnected ||
            now.state !== "asked" ||
            now.blocked ||
            host.querySelector(".notify-ask")
          )
            return undefined

          const ask = document.createElement("div")
          const iframe = frame.querySelector("iframe")

          const appTile = host.querySelector(".launch-overview header .app-tile")

          const appName = iframe?.title?.trim() || ""

          ask.className = "toast notify-ask"
          ask.setAttribute("role", "dialog")
          ask.setAttribute("aria-labelledby", "notify-ask-title")

          if (appTile && appName) {
            ask.setAttribute("aria-describedby", "notify-ask-what")
            ask.innerHTML =
              '<h2 class="toast-title" id="notify-ask-title"></h2><p class="toast-detail" id="notify-ask-what">' +
              __PWA_BELL__.replace('class="toast-icon"', 'class="icon"') +
              '<span>Wants to send you notifications</span></p><div class="toast-actions"><button type="button" class="btn btn-primary allow">Allow</button><button type="button" class="btn btn-ghost later">Not now</button></div>'
            const badge = /** @type {HTMLElement} */ (appTile.cloneNode(true))

            badge.style.removeProperty("--size")
            ask.prepend(badge)

            const heading = ask.querySelector(".toast-title")

            if (heading) heading.textContent = appName
          } else {
            ask.innerHTML =
              __PWA_BELL__ +
              '<h2 class="toast-title" id="notify-ask-title">Get notifications from this app?</h2><div class="toast-actions"><button type="button" class="btn btn-primary allow">Allow</button><button type="button" class="btn btn-ghost later">Not now</button></div>'
          }

          host.append(ask)

          const statusTarget =
            ask.querySelector("#notify-ask-what span") ?? ask.querySelector(".toast-title")

          /**
           * @param {HTMLButtonElement} button
           * @param {boolean} on
           */
          const pick = async (button, on) => {
            ask.querySelectorAll("button").forEach((b) => {
              b.disabled = true
            })
            button.setAttribute("aria-busy", "true")

            try {
              const updated = await answer(app, on)

              if (!on || updated.on) {
                ask.remove()

                return
              }

              if (statusTarget)
                statusTarget.textContent = updated.blocked
                  ? "Notifications are blocked in the browser settings"
                  : "Could not turn on notifications. Try again"
            } catch {
              if (statusTarget) statusTarget.textContent = "Could not save. Try again"
            }

            button.removeAttribute("aria-busy")
            ask.querySelectorAll("button").forEach((b) => {
              b.disabled = false
            })
          }

          const allow = /** @type {HTMLButtonElement | null} */ (ask.querySelector(".allow"))
          const later = /** @type {HTMLButtonElement | null} */ (ask.querySelector(".later"))

          allow?.addEventListener("click", () => {
            pick(allow, true).catch(() => {})
          })
          later?.addEventListener("click", () => {
            pick(later, false).catch(() => {})
          })

          return undefined
        })
        .catch(() => {})
    }

    addEventListener("openbelt:launch", prompt)
    prompt()
  }

  init()
}
