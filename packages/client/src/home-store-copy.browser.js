{
  document.addEventListener("click", (e) => {
    const target = e.target

    if (!(target instanceof Element)) return

    const b = /** @type {HTMLElement | null} */ (target.closest("[data-copy]"))

    if (!b) return

    navigator.clipboard?.writeText(b.dataset.copy ?? "").then(
      () => {
        b.dataset.done = ""
        setTimeout(() => delete b.dataset.done, 1600)

        return undefined
      },
      () => undefined,
    )
  })

  /**
   * @param {string} app
   * @param {string} form
   * @param {Record<string, unknown>} payload
   */
  const postClassify = (app, form, payload) =>
    fetch("/a/" + encodeURIComponent(app) + "/_classify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ form, ...payload }),
    }).then((r) => (r.ok ? r.json() : null))

  const catSelect = /** @type {HTMLSelectElement | null} */ (
    document.getElementById("store-category")
  )

  const catHint = document.getElementById("store-cat-hint")
  const catHintText = document.getElementById("store-cat-hint-text")
  const crumbWrap = document.getElementById("store-crumb-cat")

  const crumbLink = /** @type {HTMLAnchorElement | null} */ (
    document.getElementById("store-crumb-cat-link")
  )

  catSelect?.addEventListener("change", () => {
    const app = catSelect.dataset.app ?? ""
    const form = catSelect.dataset.form ?? ""

    if (!app || !form) return

    const picked = catSelect.value
    const label = catSelect.selectedOptions[0]?.textContent?.trim() ?? ""

    catSelect.disabled = true
    void postClassify(app, form, { category: picked })
      .then((res) => {
        if (!res) return undefined

        const nextCat = res.category ?? null

        if (crumbWrap && crumbLink) {
          crumbWrap.hidden = !nextCat

          if (nextCat) {
            crumbLink.href = "/?category=" + encodeURIComponent(nextCat)
            crumbLink.textContent = label
          }
        }

        if (catHint && catHintText) {
          const text =
            res.categorySource === "manual"
              ? "Pinned"
              : res.categorySource === "config"
                ? "openbelt.json"
                : res.categorySource === "auto"
                  ? "Auto"
                  : ""

          catHint.hidden = text === ""
          catHintText.textContent = text
        }

        return undefined
      })
      .catch(() => undefined)
      .finally(() => {
        catSelect.disabled = false
      })
  })

  const tagsWrap = document.getElementById("store-tags")
  const tagsText = document.getElementById("store-tags-text")
  const tagsEdit = document.getElementById("store-tags-edit")
  const tagsBox = document.getElementById("store-tags-box")

  const tagAddInput = /** @type {HTMLInputElement | null} */ (
    document.getElementById("store-tag-add")
  )

  const tagAddBtn = document.getElementById("store-tag-add-btn")

  const syncTags = () => {
    if (!tagsWrap || !tagsBox) return

    const app = tagsWrap.dataset.app ?? ""
    const form = tagsWrap.dataset.form ?? ""

    if (!app || !form) return

    const activeButtons = [...tagsBox.querySelectorAll('[data-tag-toggle][aria-pressed="true"]')]

    const tags = activeButtons.flatMap((el) => {
      const id = el instanceof HTMLElement ? (el.dataset.tagToggle ?? "") : ""

      return id ? [id] : []
    })

    const labels = activeButtons.flatMap((el) => {
      const text = el.textContent?.trim() ?? ""

      return text ? [text] : []
    })

    if (tagsText) tagsText.textContent = labels.length > 0 ? labels.join(", ") : "None"

    void postClassify(app, form, { tags }).catch(() => undefined)
  }

  tagsEdit?.addEventListener("click", () => {
    if (!tagsBox) return

    tagsBox.hidden = !tagsBox.hidden
    tagsEdit.textContent = tagsBox.hidden ? "Edit tags" : "Done"
  })

  tagsBox?.addEventListener("click", (e) => {
    const target = e.target

    if (!(target instanceof Element)) return

    const toggle = /** @type {HTMLElement | null} */ (target.closest("[data-tag-toggle]"))

    if (!toggle) return

    const pressed = toggle.getAttribute("aria-pressed") === "true"

    toggle.setAttribute("aria-pressed", pressed ? "false" : "true")
    syncTags()
  })

  const addCustomTag = () => {
    if (!tagAddInput || !tagsBox) return

    const clean = tagAddInput.value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9 -]+/g, "")
      .replace(/\s+/g, " ")
      .slice(0, 32)
      .trim()

    if (!clean) return

    const existing = tagsBox.querySelector('[data-tag-toggle="' + clean + '"]')

    if (existing instanceof HTMLElement) {
      existing.setAttribute("aria-pressed", "true")
    } else {
      const btn = document.createElement("button")

      btn.type = "button"
      btn.className = "tag-toggle"
      btn.dataset.tagToggle = clean
      btn.setAttribute("aria-pressed", "true")
      btn.textContent = clean.replace(/(^|[\s-])([a-z])/g, (_, sep, ch) => sep + ch.toUpperCase())
      const customRow = tagsBox.querySelector(".tag-custom-row")

      if (customRow) tagsBox.insertBefore(btn, customRow)
      else tagsBox.append(btn)
    }

    tagAddInput.value = ""
    syncTags()
  }

  tagAddBtn?.addEventListener("click", addCustomTag)
  tagAddInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault()
      addCustomTag()
    }
  })

  const deleteBtn = document.getElementById("store-delete")

  const confirmBox = /** @type {HTMLDialogElement | null} */ (
    document.getElementById("confirm-delete")
  )

  deleteBtn?.addEventListener("click", () => {
    if (!confirmBox) return

    const error = /** @type {HTMLElement | null} */ (confirmBox.querySelector(".error"))

    if (error) {
      error.hidden = true
      error.textContent = ""
    }

    confirmBox.showModal()

    const keepBtn = confirmBox.querySelector("[data-keep]")

    if (keepBtn instanceof HTMLElement) keepBtn.focus()
  })

  confirmBox?.addEventListener("click", (e) => {
    const run = async () => {
      const box = confirmBox.getBoundingClientRect()

      const outside =
        e.target === confirmBox &&
        (e.clientX < box.left ||
          e.clientX > box.right ||
          e.clientY < box.top ||
          e.clientY > box.bottom)

      if (outside || (e.target instanceof Element && e.target.closest("[data-keep]"))) {
        confirmBox.close()

        return
      }

      const go = e.target instanceof Element ? e.target.closest("[data-confirm]") : null

      if (!go || go.getAttribute("aria-busy") === "true" || !deleteBtn) return

      const name = deleteBtn.dataset.app ?? ""
      const form = deleteBtn.dataset.form ?? ""
      const error = /** @type {HTMLElement | null} */ (confirmBox.querySelector(".error"))

      go.setAttribute("aria-busy", "true")

      if (error) error.hidden = true

      try {
        const response = await fetch("/a/" + encodeURIComponent(name) + "/_delete", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ form }),
        })

        const said = await response.json().catch(() => ({}))

        if (!response.ok || said.ok === false)
          throw new Error(said.error || "Couldn't delete " + name + ". Try again.")

        location.href = "/"
      } catch (failed) {
        if (error) {
          error.textContent = failed instanceof Error ? failed.message : String(failed)
          error.hidden = false
        }
      } finally {
        go.removeAttribute("aria-busy")
      }
    }

    run().catch(() => {})
  })
}
