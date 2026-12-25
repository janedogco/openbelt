{
  const at = new URL(location.href)

  if (at.searchParams.has("notice") || at.searchParams.has("error")) {
    at.searchParams.delete("notice")
    at.searchParams.delete("error")
    history.replaceState(history.state, "", at.pathname + at.search + at.hash)
  }

  const host = document.getElementById("ai-status")
  const formToken = __AI_FORM_TOKEN__
  const returnTo = __AI_RETURN_TO__
  const scope = __AI_SCOPE__
  const providers = __AI_PROVIDERS__
  const initialProvider = __AI_INITIAL_PROVIDER__
  const account = new URL(returnTo, location.origin).searchParams.get("account") || ""
  const updating = scope === "personal" && account !== "" && account !== "new"
  const workspace = __AI_WORKSPACE__
  const okIcon = __AI_OK_ICON__
  const errIcon = __AI_ERR_ICON__

  const mainEl = document.getElementById("ai-main")
  const stepPick = document.getElementById("step-pick")
  const stepKey = document.getElementById("step-key")
  const stepPaste = document.getElementById("step-paste")
  const grid = document.getElementById("ai-grid")

  const keyBackBtn = document.getElementById("key-back")
  const pasteBackBtn = document.getElementById("paste-back")
  const keyChip = document.getElementById("key-chip")
  const keyTitle = document.getElementById("key-title")
  const keyLead = keyTitle ? keyTitle.nextElementSibling : null
  const baseUrlField = document.getElementById("base-url-field")

  const baseUrlInput = /** @type {HTMLInputElement | null} */ (
    document.getElementById("key-base-url")
  )

  const keyLabel = document.getElementById("key-label")
  const keyHelp = /** @type {HTMLAnchorElement | null} */ (document.getElementById("key-help"))
  const keyHelpText = document.getElementById("key-help-text")
  const keySecret = /** @type {HTMLInputElement | null} */ (document.getElementById("key-secret"))
  const customModelField = document.getElementById("custom-model-field")

  const customModelInput = /** @type {HTMLInputElement | null} */ (
    document.getElementById("key-custom-model")
  )

  const modelAdv = /** @type {HTMLDetailsElement | null} */ (document.getElementById("model-adv"))
  const modelInput = /** @type {HTMLInputElement | null} */ (document.getElementById("key-model"))
  const keyForm = /** @type {HTMLFormElement | null} */ (document.getElementById("key-form"))
  const keySubmit = /** @type {HTMLButtonElement | null} */ (document.getElementById("key-submit"))

  const startBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById("start"))
  const reopenBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById("reopen"))
  const finishBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById("finish"))

  const disconnectBtn = /** @type {HTMLButtonElement | null} */ (
    document.getElementById("disconnect")
  )

  const pasteForm = /** @type {HTMLFormElement | null} */ (document.getElementById("paste-form"))
  const cbInput = /** @type {HTMLInputElement | null} */ (document.getElementById("cbUrl"))

  let selectedProvider = ""
  let lastAuthorizeUrl = ""

  /** @param {string} text @param {boolean} err */
  const show = (text, err) => {
    if (!host) return

    const box = document.createElement("div")

    box.className = "notice " + (err ? "notice-error" : "notice-success")
    box.setAttribute("role", err ? "alert" : "status")
    box.innerHTML = err ? errIcon : okIcon
    const wrap = document.createElement("div")
    const p = document.createElement("p")

    p.textContent = text
    wrap.appendChild(p)
    box.appendChild(wrap)
    host.replaceChildren(box)
  }

  const clearStatus = () => {
    host?.replaceChildren()
  }

  const showPickStep = () => {
    clearStatus()
    selectedProvider = ""

    if (mainEl) mainEl.classList.add("wide")

    if (stepPick) stepPick.hidden = false

    if (stepKey) stepKey.hidden = true

    if (stepPaste) stepPaste.hidden = true
  }

  /** @param {string} id */
  const showKeyStep = (id) => {
    const meta = providers.find((p) => p.id === id)

    if (!meta) return

    clearStatus()
    selectedProvider = meta.id

    if (mainEl) mainEl.classList.remove("wide")

    if (stepPick) stepPick.hidden = true

    if (stepPaste) stepPaste.hidden = true

    if (stepKey) stepKey.hidden = false

    if (keyChip) keyChip.innerHTML = meta.chipHtml

    if (keyTitle)
      keyTitle.textContent = meta.id === "custom" ? "Custom endpoint" : "Connect " + meta.name

    if (updating) {
      if (keyTitle) keyTitle.textContent = "Update " + meta.name + " API key"

      if (keySubmit) keySubmit.textContent = "Update API key"

      if (keyBackBtn) keyBackBtn.textContent = "Back to account"
    }

    if (keyLead) {
      keyLead.textContent =
        scope === "workspace"
          ? "Shared for everyone in " + workspace + ". Sealed at rest."
          : meta.id === "custom"
            ? "Connect OpenCode Zen, Ollama, or any OpenAI-compatible server."
            : "Paste your personal " + meta.name + " key. Sealed for your account only."
    }

    const isCustom = meta.id === "custom"
    const needsBaseUrl = meta.needsBaseUrl

    if (baseUrlField) baseUrlField.hidden = !needsBaseUrl

    if (customModelField) customModelField.hidden = !isCustom

    if (modelAdv) {
      modelAdv.hidden = isCustom
      modelAdv.open = false
    }

    if (keyLabel) keyLabel.textContent = isCustom ? "API key (optional)" : "API key"

    if (keySecret) {
      keySecret.value = ""
      keySecret.placeholder = meta.keyPlaceholder
    }

    if (baseUrlInput) baseUrlInput.value = ""

    if (modelInput) {
      modelInput.value = ""
      modelInput.placeholder = meta.defaultModel
    }

    if (customModelInput) {
      customModelInput.value = ""
      customModelInput.placeholder = meta.defaultModel
    }

    if (keyHelp && keyHelpText) {
      if (meta.keyUrl && meta.keyUrlLabel) {
        keyHelp.href = meta.keyUrl
        keyHelpText.textContent = meta.keyUrlLabel
        keyHelp.hidden = false
      } else {
        keyHelp.hidden = true
      }
    }

    if (needsBaseUrl) baseUrlInput?.focus()
    else keySecret?.focus()
  }

  /** @param {HTMLButtonElement | null} btn */
  const startOpenRouter = async (btn) => {
    clearStatus()

    if (btn) {
      btn.disabled = true
      btn.setAttribute("aria-busy", "true")
    }

    try {
      const params = new URLSearchParams({ scope, return: returnTo })

      const res = await fetch("/_ai/connect/openrouter/start?" + params.toString(), {
        method: "POST",
        headers: { "x-openbelt-form": formToken },
      })

      const data = await res.json().catch(() => ({}))

      if (!res.ok || !data.authorizeUrl) {
        show(data.error || "Could not start OpenRouter sign-in", true)

        return
      }

      location.href = String(data.authorizeUrl)
    } finally {
      if (btn) {
        btn.disabled = false
        btn.removeAttribute("aria-busy")
      }
    }
  }

  grid?.addEventListener("click", (e) => {
    const target = /** @type {HTMLElement | null} */ (e.target)
    const btn = /** @type {HTMLButtonElement | null} */ (target?.closest("button[data-provider]"))

    if (!btn) return

    const id = btn.dataset.provider || ""
    const auth = btn.dataset.auth || ""

    if (auth === "oauth" && id === "openrouter") {
      void startOpenRouter(btn)

      return
    }

    showKeyStep(id)
  })

  keyBackBtn?.addEventListener("click", () => {
    if (updating) location.href = returnTo
    else showPickStep()
  })

  pasteBackBtn?.addEventListener("click", () => {
    showPickStep()
  })

  const submitKey = async () => {
    if (!selectedProvider) return

    const isCustom = selectedProvider === "custom"
    const meta = providers.find((p) => p.id === selectedProvider)
    const needsBaseUrl = meta?.needsBaseUrl === true
    const apiKey = keySecret ? keySecret.value.trim() : ""
    const baseUrl = needsBaseUrl && baseUrlInput ? baseUrlInput.value.trim() : ""

    const model = isCustom
      ? customModelInput
        ? customModelInput.value.trim()
        : ""
      : modelInput
        ? modelInput.value.trim()
        : ""

    if (needsBaseUrl && baseUrl === "") {
      show("Enter a base URL (for example, https://api.example.com/v1)", true)
      baseUrlInput?.focus()

      return
    }

    if (isCustom && model === "") {
      show("Enter a model name for this endpoint", true)
      customModelInput?.focus()

      return
    }

    if (!isCustom && apiKey === "") {
      show("Paste your API key to continue", true)
      keySecret?.focus()

      return
    }

    clearStatus()

    if (keySubmit) {
      keySubmit.disabled = true
      keySubmit.setAttribute("aria-busy", "true")
    }

    try {
      const payload = {
        scope,
        provider: selectedProvider,
        apiKey,
      }

      if (needsBaseUrl && baseUrl !== "") Object.assign(payload, { baseUrl })

      if (model !== "") Object.assign(payload, { model })

      const res = await fetch("/_ai/connect/key?account=" + encodeURIComponent(account), {
        method: "POST",
        headers: { "content-type": "application/json", "x-openbelt-form": formToken },
        body: JSON.stringify(payload),
      })

      const data = await res.json().catch(() => ({}))

      if (!res.ok) {
        show(data.error || "Could not verify that API key", true)

        return
      }

      if (returnTo && returnTo !== "/_ai/connect") {
        location.href = returnTo
      } else {
        const next = new URL("/_ai/connect", location.origin)

        if (scope === "workspace") next.searchParams.set("scope", "workspace")
        next.searchParams.set("notice", (data.name || "AI") + " connected")
        location.href = next.pathname + next.search
      }
    } finally {
      if (keySubmit) {
        keySubmit.disabled = false
        keySubmit.removeAttribute("aria-busy")
      }
    }
  }

  keyForm?.addEventListener("submit", (e) => {
    e.preventDefault()
    void submitKey()
  })

  const showPasteStep = () => {
    if (mainEl) mainEl.classList.remove("wide")

    if (stepPick) stepPick.hidden = true

    if (stepKey) stepKey.hidden = true

    if (stepPaste) stepPaste.hidden = false
    stepPaste?.querySelector(".pair")?.classList.add("pulsing")
    cbInput?.focus()
  }

  /** @param {HTMLButtonElement | null} btn */
  const startChatGpt = async (btn) => {
    clearStatus()

    if (btn) {
      btn.disabled = true
      btn.setAttribute("aria-busy", "true")
    }

    try {
      const res = await fetch("/_ai/connect/start?return=" + encodeURIComponent(returnTo), {
        method: "POST",
        headers: { "x-openbelt-form": formToken },
      })

      const data = await res.json().catch(() => ({}))

      if (!res.ok) {
        show(data.error || "Could not start sign-in", true)

        return
      }

      if (data.loopback && data.loopback.startsWith(location.origin)) {
        location.href = data.authorizeUrl

        return
      }

      lastAuthorizeUrl = String(data.authorizeUrl || "")
      window.open(lastAuthorizeUrl, "_blank", "noopener")
      showPasteStep()
    } finally {
      if (btn) {
        btn.disabled = false
        btn.removeAttribute("aria-busy")
      }
    }
  }

  startBtn?.addEventListener("click", () => {
    void startChatGpt(startBtn)
  })

  reopenBtn?.addEventListener("click", () => {
    if (lastAuthorizeUrl !== "") {
      window.open(lastAuthorizeUrl, "_blank", "noopener")
    } else {
      void startChatGpt(reopenBtn)
    }
  })

  const submitPaste = async () => {
    const val = cbInput ? cbInput.value.trim() : ""

    if (val === "") {
      show("Paste the full redirect URL from your browser address bar", true)
      cbInput?.focus()

      return
    }

    clearStatus()

    if (finishBtn) {
      finishBtn.disabled = true
      finishBtn.setAttribute("aria-busy", "true")
    }

    try {
      const res = await fetch("/_ai/connect/finish", {
        method: "POST",
        headers: { "content-type": "application/json", "x-openbelt-form": formToken },
        body: JSON.stringify({ callbackUrl: val }),
      })

      const data = await res.json().catch(() => ({}))

      if (!res.ok) {
        show(data.error || "Sign-in failed", true)

        return
      }

      location.href =
        data.returnTo && data.returnTo !== "/_ai/connect"
          ? data.returnTo
          : "/_ai/connect?notice=ChatGPT+connected"
    } finally {
      if (finishBtn) {
        finishBtn.disabled = false
        finishBtn.removeAttribute("aria-busy")
      }
    }
  }

  pasteForm?.addEventListener("submit", (e) => {
    e.preventDefault()
    void submitPaste()
  })

  const disconnect = async () => {
    if (!disconnectBtn) return

    disconnectBtn.disabled = true
    disconnectBtn.setAttribute("aria-busy", "true")
    await fetch("/_ai/connect/disconnect", {
      method: "POST",
      headers: { "content-type": "application/json", "x-openbelt-form": formToken },
      body: JSON.stringify({ scope }),
    })
    location.reload()
  }

  disconnectBtn?.addEventListener("click", () => {
    void disconnect()
  })

  if (initialProvider === "openrouter" || initialProvider === "chatgpt") {
    for (const option of grid?.querySelectorAll("button[data-provider]") ?? []) {
      if (option instanceof HTMLElement) option.hidden = option.dataset.provider !== initialProvider
    }

    if (startBtn) startBtn.hidden = initialProvider !== "chatgpt"
  } else if (initialProvider && stepKey) {
    showKeyStep(initialProvider)
  }
}
