// Completes system-browser sign-in handoff to OpenBelt Desktop on 127.0.0.1.
{
  const root = document.getElementById("desktop-signin")

  if (root instanceof HTMLElement) {
    const device = root.dataset.device ?? ""
    const form = root.dataset.form ?? ""
    const port = root.dataset.port || "47821"
    const next = root.dataset.next || "/"
    const desktopOrigin = `http://127.0.0.1:${port}`

    const heading = root.querySelector("h1")
    const message = root.querySelector("p.sub")
    const retryBtn = document.getElementById("ds-retry")
    const mark = document.getElementById("ds-mark")

    /** @param {string} title @param {string} sub @param {"working" | "done" | "error"} state */
    const setStatus = (title, sub, state) => {
      if (heading) heading.textContent = title

      if (message) message.textContent = sub

      if (retryBtn instanceof HTMLButtonElement) {
        retryBtn.hidden = state !== "error"
        retryBtn.disabled = state === "working"
      }

      if (mark instanceof HTMLElement) {
        mark.classList.toggle("failed", state === "error")
      }
    }

    const handoff = async () => {
      setStatus("Finishing sign-in…", "Handing your session to OpenBelt Desktop.", "working")

      try {
        const hRes = await fetch(`${desktopOrigin}/health`, { cache: "no-store" })
        const health = hRes.ok ? await hRes.json().catch(() => null) : null

        if (
          !health ||
          health.ok !== true ||
          health.host !== "openbelt-desktop" ||
          health.device !== device
        ) {
          throw new Error(
            "OpenBelt Desktop wasn't found running on this computer. Re-open it and try again.",
          )
        }

        const cRes = await fetch("/_desktop/connect", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ form, device }),
        })

        const cBody = await cRes.json().catch(() => null)

        if (!cRes.ok || !cBody || cBody.ok !== true) {
          throw new Error(cBody?.error || "Couldn't authorize OpenBelt Desktop.")
        }

        const dRes = await fetch(`${desktopOrigin}/connect`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            workspace: cBody.workspace,
            ticket: cBody.ticket ?? null,
            next,
          }),
        })

        const dBody = await dRes.json().catch(() => null)

        if (!dRes.ok || !dBody || dBody.ok !== true) {
          throw new Error(dBody?.error || "OpenBelt Desktop didn't finish signing in.")
        }

        setStatus(
          "Signed in to OpenBelt Desktop",
          "You can close this tab and return to OpenBelt Desktop.",
          "done",
        )

        try {
          window.close()
        } catch {}
      } catch (err) {
        setStatus(
          "Couldn't reach OpenBelt Desktop",
          err instanceof Error ? err.message : "Make sure OpenBelt Desktop is open and try again.",
          "error",
        )
      }
    }

    if (retryBtn instanceof HTMLButtonElement) {
      retryBtn.addEventListener("click", () => {
        void handoff()
      })
    }

    void handoff()
  }
}
