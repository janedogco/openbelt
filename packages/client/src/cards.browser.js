{
  const run = async () => {
    const ask = JSON.parse(document.getElementById("ask")?.textContent ?? "{}")

    /** @param {ReadonlyArray<number>} rgb */
    const hex = (rgb) =>
      "#" +
      rgb
        .map((v) =>
          Math.round(Math.max(0, Math.min(255, v)))
            .toString(16)
            .padStart(2, "0"),
        )
        .join("")

    /**
     * @param {number} h
     * @param {number} s
     * @param {number} l
     */
    const hsl = (h, s, l) => {
      /** @param {number} n */
      const k = (n) => (n + h / 30) % 12
      const a = s * Math.min(l, 1 - l)

      /** @param {number} n */
      const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))

      return hex([f(0), f(8), f(4)].map((v) => v * 255))
    }

    /** @param {ReadonlyArray<number>} rgb */
    const toHsl = (rgb) => {
      const r = (rgb[0] ?? 0) / 255
      const g = (rgb[1] ?? 0) / 255
      const b = (rgb[2] ?? 0) / 255
      const mx = Math.max(r, g, b)
      const mn = Math.min(r, g, b)
      const l = (mx + mn) / 2
      const d = mx - mn

      if (d === 0) return /** @type {[number, number, number]} */ ([0, 0, l])

      const s = d / (1 - Math.abs(2 * l - 1))
      const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4

      return /** @type {[number, number, number]} */ ([(h * 60 + 360) % 360, s, l])
    }

    // The picture's commonest strong colour: hues in 24 bins, greys and near-black and near-white left out, a bin that covers
    // under 1% of the picture not counted. Its saturation and lightness are kept in bounds, so a neon page gives a colour a feed can take.
    /** @param {HTMLImageElement | null} img */
    const picked = (img) => {
      if (!img) return null

      const c = document.createElement("canvas")
      const w = 160
      const h = Math.round((160 * img.naturalHeight) / img.naturalWidth) || 100

      c.width = w
      c.height = h

      const x = c.getContext("2d", { willReadFrequently: true })

      if (!x) return null

      x.drawImage(img, 0, 0, w, h)

      const px = x.getImageData(0, 0, w, h).data

      /** @type {Map<number, [number, number, number, number]>} */
      const bins = new Map()

      for (let i = 0; i < px.length; i += 4) {
        const rgb = [px[i] ?? 0, px[i + 1] ?? 0, px[i + 2] ?? 0]
        const [hue, s, l] = toHsl(rgb)

        if (s < 0.45 || l < 0.18 || l > 0.88) continue

        const k = Math.floor(hue / 15)

        /** @type {[number, number, number, number]} */
        const e = bins.get(k) ?? [0, 0, 0, 0]

        e[0]++
        e[1] += rgb[0] ?? 0
        e[2] += rgb[1] ?? 0
        e[3] += rgb[2] ?? 0
        bins.set(k, e)
      }

      const best = [...bins.values()].toSorted((a, b) => b[0] - a[0])[0]

      if (!best || best[0] < (w * h) / 100) return null

      const [hue, s, l] = toHsl([best[1] / best[0], best[2] / best[0], best[3] / best[0]])

      return hsl(hue, Math.min(s, 0.78), Math.max(0.2, Math.min(l, 0.58)))
    }

    let img = /** @type {HTMLImageElement | null} */ (document.querySelector(".shot img"))

    if (img) {
      try {
        await img.decode()
      } catch {
        img.parentElement?.remove()
        img = null
      }
    }

    /** @type {[string, string]} */
    const chosen = ask.color
      ? [ask.color, ask.source]
      : (() => {
          const p = ask.picture ? picked(img) : null

          return p ? [p, "picture"] : [hsl(ask.hue, 0.62, 0.52), "name"]
        })()

    document.body.style.setProperty("--app", chosen[0])

    /** @param {number} start */
    const linear = (start) => {
      const c = Number.parseInt(chosen[0].slice(start, start + 2), 16) / 255

      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    }

    const luminance = 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5)
    document.body.style.color = luminance < 0.18 ? "#fff" : "#000"

    await document.fonts.ready
    const title = /** @type {HTMLElement | null} */ (document.querySelector(".title"))
    const text = title?.parentElement

    if (title && text) {
      /** @param {number} size */
      const fits = (size) => {
        title.style.fontSize = size + "px"

        return (
          title.scrollWidth <= title.clientWidth &&
          title.scrollHeight <= 320 &&
          title.offsetHeight + 30 + (title.nextElementSibling?.clientHeight ?? 0) <=
            text.clientHeight
        )
      }

      let low = 58
      let high = 142

      if (!fits(low)) {
        title.classList.add("wrap")
        low = 36
        high = 78
      }

      while (low < high) {
        const mid = Math.ceil((low + high) / 2)

        if (fits(mid)) low = mid
        else high = mid - 1
      }

      if (!fits(low)) title.classList.add("cut")
    }

    /** @param {HTMLImageElement | null} image */
    const background = (image) => {
      if (!image?.naturalWidth) return null

      const canvas = document.createElement("canvas")
      canvas.width = canvas.height = 1
      const context = canvas.getContext("2d")

      if (!context) return null

      context.drawImage(image, 6, 6, 8, 8, 0, 0, 1, 1)

      return hex(Array.from(context.getImageData(0, 0, 1, 1).data).slice(0, 3))
    }

    const light = background(img)
    const dark = background(document.querySelector("img#dark")) ?? light
    window.card = {
      color: chosen[0],
      source: chosen[1],
      backgrounds: light && dark ? light + " " + dark : null,
    }
  }

  run().catch(() => {})
}
