{
  for (const input of document.querySelectorAll("input[type=file][data-avatar]")) {
    if (!(input instanceof HTMLInputElement)) continue

    input.addEventListener("change", () => {
      const run = async () => {
        const chosen = input.files?.[0]

        if (chosen === undefined) return

        input.form?.setAttribute("aria-busy", "true")

        try {
          const bitmap = await createImageBitmap(chosen)
          const side = Math.min(bitmap.width, bitmap.height)
          const canvas = document.createElement("canvas")

          canvas.width = canvas.height = 256
          canvas
            .getContext("2d")
            ?.drawImage(
              bitmap,
              (bitmap.width - side) / 2,
              (bitmap.height - side) / 2,
              side,
              side,
              0,
              0,
              256,
              256,
            )

          /** @type {Blob | null} */
          const blob = await new Promise((done) => {
            canvas.toBlob(done, "image/jpeg", 0.85)
          })

          if (blob) {
            const files = new DataTransfer()

            files.items.add(new File([blob], "avatar.jpg", { type: "image/jpeg" }))
            input.files = files.files
          }
        } catch {}

        input.form?.submit()
      }

      run().catch(() => {})
    })
  }

  for (const more of document.querySelectorAll(".avatar-more")) {
    if (!(more instanceof HTMLButtonElement)) continue

    const wrap = more.parentElement
    const menu = wrap?.querySelector(".avatar-menu") ?? null

    if (!wrap || !(menu instanceof HTMLElement)) continue

    more.popoverTargetElement = menu
    menu.addEventListener("beforetoggle", (e) => {
      if (e.newState !== "open") return

      const at = wrap.getBoundingClientRect()

      menu.style.top = at.bottom + 6 + "px"
      menu.style.left = Math.min(at.left, innerWidth - 232) + "px"
    })
    menu.querySelector("[data-change]")?.addEventListener("click", () => {
      menu.hidePopover()

      const avatarInput = wrap.querySelector("input[data-avatar]")

      if (avatarInput instanceof HTMLElement) avatarInput.click()
    })
  }

  addEventListener("pageshow", () => {
    for (const f of document.querySelectorAll(".avatar-form[aria-busy]")) {
      f.removeAttribute("aria-busy")
    }
  })
}
