{
  const init = () => {
    const host = document.querySelector("dialog.launcher") ?? document.body

    const at = new URL(location.href)

    const result = at.searchParams.get("_ob_studio")
    const saved = result === "saved"
    const discarded = result === "discarded"

    if (!saved && !discarded && !at.searchParams.has("_ob_remixed")) return
    at.searchParams.delete("_ob_studio")

    const needs = (at.searchParams.get("_ob_remixed") ?? "")
      .split(",")
      .filter((n) => /^[A-Za-z0-9_]+$/.test(n))

    at.searchParams.delete("_ob_remixed")
    history.replaceState(history.state, "", at.pathname + at.search + at.hash)

    const app = decodeURIComponent(location.pathname.split("/")[2] || "")
    const toast = document.createElement("div")

    const close = () => toast.remove()

    if (needs.length === 0) {
      toast.className = "toast toast-status toast-success"
      toast.setAttribute("role", "status")
      toast.innerHTML =
        __ICON_CIRCLE_CHECK__ +
        '<span class="toast-title">' +
        (saved ? "Saved" : discarded ? "Draft discarded" : "Your remix is ready") +
        "</span>"
      host.append(toast)
      setTimeout(close, 4000)

      return
    }

    toast.className = "toast"
    toast.setAttribute("role", "dialog")
    toast.setAttribute("aria-labelledby", "remix-secret-title")
    toast.innerHTML =
      __ICON_KEY__ +
      '<h2 class="toast-title" id="remix-secret-title"></h2><div class="toast-actions"><a class="btn btn-primary">Add secret</a><button type="button" class="btn btn-ghost">Not now</button></div>'

    const title = toast.querySelector(".toast-title")

    if (title) title.textContent = "Add your " + needs.join(", ") + " to finish your remix?"

    const primary = /** @type {HTMLAnchorElement | null} */ (toast.querySelector(".btn-primary"))

    if (primary) {
      primary.href =
        "/secrets/" + encodeURIComponent(app) + "/" + encodeURIComponent(needs[0] ?? "")
    }

    toast.querySelector(".btn-ghost")?.addEventListener("click", close)
    host.append(toast)
  }

  init()
}
