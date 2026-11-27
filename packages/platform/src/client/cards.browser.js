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

    /** @param {string} h */
    const rgbOf = (h) => [1, 3, 5].map((i) => Number.parseInt(h.slice(i, i + 2), 16))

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

    /** @param {string} h */
    const lum = (h) => {
      const [r = 0, g = 0, b = 0] = rgbOf(h)
        .map((v) => v / 255)
        .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))

      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }

    /**
     * @param {string} a
     * @param {string} b
     * @param {number} t
     */
    const mix = (a, b, t) => {
      const x = rgbOf(a)
      const y = rgbOf(b)

      return hex(x.map((v, i) => v * (1 - t) + (y[i] ?? 0) * t))
    }

    // A colour with its OKLCH chroma cut to ask.calm, its lightness and hue kept (Björn Ottosson's OKLab).
    /** @param {string} h */
    const calm = (h) => {
      /** @param {number} c */
      const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)

      /** @param {number} c */
      const gam = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)
      const [r = 0, g = 0, b = 0] = rgbOf(h).map((v) => lin(v / 255))
      const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
      const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
      const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
      const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s
      const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
      const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
      const c = Math.hypot(A, B)

      if (c <= ask.calm) return h

      const a = (A * ask.calm) / c
      const bb = (B * ask.calm) / c
      const x = (L + 0.3963377774 * a + 0.2158037573 * bb) ** 3
      const y = (L - 0.1055613458 * a - 0.0638541728 * bb) ** 3
      const z = (L - 0.0894841775 * a - 1.291485548 * bb) ** 3

      return hex(
        [
          4.0767416621 * x - 3.3077115913 * y + 0.2309699292 * z,
          -1.2684380046 * x + 2.6097574011 * y - 0.3413193965 * z,
          -0.0041960863 * x - 0.7034186147 * y + 1.707614701 * z,
        ].map((v) => gam(Math.max(0, Math.min(1, v))) * 255),
      )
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

    const img = /** @type {HTMLImageElement | null} */ (document.querySelector(".shot img"))

    if (img) await img.decode()

    /** @type {[string, string]} */
    const chosen = ask.color
      ? [ask.color, ask.source]
      : (() => {
          const p = ask.picture ? picked(img) : null

          return p ? [p, "picture"] : [hsl(ask.hue, 0.62, 0.52), "name"]
        })()

    const bg = calm(chosen[0])
    const light = lum(bg) > 0.32

    document.body.style.setProperty("--bg", bg)
    document.body.style.setProperty("--bg2", mix(bg, "#ffffff", 0.28))
    document.body.style.setProperty("--fg", light ? "#0c0b0a" : "#fffefb")

    const t = /** @type {HTMLElement | null} */ (document.querySelector(".title"))
    const text = /** @type {HTMLElement | null} */ (document.querySelector(".text"))
    const mid = /** @type {HTMLElement | null} */ (document.querySelector(".mid"))

    if (t && text && mid) {
      /**
       * @param {number} size
       * @param {number} most
       */
      const fits = (size, most) => {
        t.style.fontSize = size + "px"

        const lines = Math.round(t.offsetHeight / (size * 1.04))

        return (
          lines <= most &&
          t.scrollWidth <= t.clientWidth + 1 &&
          text.offsetHeight <= mid.clientHeight
        )
      }

      const SIZES = [84, 77, 71, 65, 60, 56, 53]
      const size = [2, 3].flatMap((most) => SIZES.filter((s) => fits(s, most)))[0]

      if (size === undefined) {
        t.style.fontSize = (SIZES.at(-1) ?? 53) + "px"
        t.classList.add("cut")
      } else {
        t.style.fontSize = size + "px"
      }
    }

    window.card = { color: chosen[0], source: chosen[1] }
  }

  run().catch(() => {})
}
