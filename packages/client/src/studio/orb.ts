// The draft pane on a new app's first build: a dot orb that moves with the agent's step, then spends its dots on the
// streamed page. Each block of the draft (a heading, a row, a card's edge) arrives as dots flying from the orb onto its
// text and edges, then fades in under them; the orb follows the newest block down the page and shrinks as it goes.

type Vec = readonly [number, number, number]

type Light = "idle" | "working" | "reasoning" | "searching"

type Dot = {
  readonly x: number
  readonly y: number
  readonly color: string
  readonly from: number
  readonly at: number
  readonly bend: number
}

type Seen = { readonly at: number; el: HTMLElement; shown: boolean }

export type DraftOrb = {
  /** Studio's current step ("Thinking", "Writing index.html"), or null: sets how the orb moves, never shown. */
  readonly setStep: (step: string | null) => void
  /** Whether streamed patches should go through the orb (the pane is still showing). */
  readonly active: () => boolean
  /** Whether a streamed page is on screen under the orb (kept up until the draft itself replaces it). */
  readonly building: () => boolean
  /** After each streamed patch of the draft page: new blocks take their dots and start hidden. */
  readonly patch: (doc: Document) => void
  /** The stream was cleared before a draft loaded: back to the orb alone. */
  readonly reset: () => void
  /** The draft (or live app) is showing: fade out, then hide the pane. */
  readonly finish: () => void
  readonly destroy: () => void
}

const POINTS = 720

const FLIGHT = 0.75

const SHOW_AFTER = 0.85

const SHOW_FOR = 0.4

const DOT_GAP = 6

const MAX_DOTS_PER_BLOCK = 320

const SKIP = new Set(["SCRIPT", "STYLE", "LINK", "META", "TEMPLATE", "NOSCRIPT", "BR"])

const INLINE = new Set(["inline", "inline-block", "inline-flex", "inline-grid", "contents", "none"])

const ease = (x: number) =>
  x <= 0 ? 0 : x >= 1 ? 1 : x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2

const sphere = (n: number): Array<Vec> => {
  const golden = Math.PI * (3 - Math.sqrt(5))
  const out: Array<Vec> = []

  for (let i = 0; i < n; i++) {
    const y = 1 - (i / (n - 1)) * 2
    const r = Math.sqrt(1 - y * y)

    out.push([Math.cos(golden * i) * r, y, Math.sin(golden * i) * r])
  }

  return out
}

/** Turned about y by `a`, tilted toward the viewer by `k`: [x, y up, z toward the viewer]. */
const turn = (p: Vec, a: number, k: number): Vec => {
  const x = p[0] * Math.cos(a) + p[2] * Math.sin(a)
  const z = -p[0] * Math.sin(a) + p[2] * Math.cos(a)

  return [x, p[1] * Math.cos(k) - z * Math.sin(k), p[1] * Math.sin(k) + z * Math.cos(k)]
}

const glow: Record<Light, (w: Vec, t: number) => number> = {
  idle: () => 0,
  working: (w, t) => Math.exp(-(((w[1] - (1.35 - ((t * 0.5) % 1) * 2.7)) / 0.22) ** 2)),
  reasoning: (w, t) => {
    const sx = Math.sin(t * 1.3) * 0.75
    const sy = Math.sin(t * 0.9 + 1) * 0.65
    const l = Math.hypot(sx, sy, 0.55)

    return Math.exp(-((w[0] - sx / l) ** 2 + (w[1] - sy / l) ** 2 + (w[2] - 0.55 / l) ** 2) / 0.07)
  },
  searching: (w, t) => {
    const d = Math.atan2(w[0], w[2]) - Math.sin(t * 1.1) * 2.4

    return Math.exp(-((Math.atan2(Math.sin(d), Math.cos(d)) / 0.3) ** 2)) * (w[2] > -0.2 ? 1 : 0.3)
  },
}

const lightOf = (step: string | null): Light => {
  if (step === null) return "working"

  if (step.startsWith("Thinking")) return "reasoning"

  if (step.startsWith("Reading") || step.startsWith("Finding")) return "searching"

  if (step.startsWith("Reconnecting")) return "idle"

  return "working"
}

const seeded = (i: number) => {
  const x = Math.sin(i * 12.9898) * 43758.5453

  return x - Math.floor(x)
}

const transparent = (color: string) => /rgba?\([^)]*,\s*0\)$/.test(color) || color === "transparent"

/** Blocks of the page in stream order: an element with only inline content, or the edge of a box around others. */
const blocksOf = (doc: Document) => {
  const win = doc.defaultView
  const out: Array<{ key: string; el: HTMLElement; leaf: boolean }> = []

  if (win === null || doc.body === null) return out

  const walk = (parent: Element, path: string, depth: number) => {
    let i = 0

    for (const child of Array.from(parent.children)) {
      const key = `${path}/${i}${child.tagName}`

      i++

      if (SKIP.has(child.tagName) || !(child instanceof win.HTMLElement)) continue

      const kids = Array.from(child.children).filter(
        (k) => !SKIP.has(k.tagName) && !INLINE.has(win.getComputedStyle(k).display),
      )

      const leaf = kids.length === 0 || depth > 12

      out.push({ key, el: child, leaf })

      if (!leaf) walk(child, key, depth + 1)
    }
  }

  walk(doc.body, "", 0)

  return out
}

/** Where a block's dots land: its text lines filled, small filled shapes filled, larger boxes and rules traced. */
const targetsOf = (el: HTMLElement, leaf: boolean, viewW: number, viewH: number) => {
  const doc = el.ownerDocument
  const win = doc.defaultView
  const out: Array<{ x: number; y: number; color: string }> = []

  if (win === null) return out

  const add = (x: number, y: number, color: string) => {
    if (x >= 0 && y >= 0 && x <= viewW && y <= viewH) out.push({ x, y, color })
  }

  const box = (node: Element) => {
    const cs = win.getComputedStyle(node)
    const r = node.getBoundingClientRect()

    if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > viewH) return

    const parentBg = node.parentElement
      ? win.getComputedStyle(node.parentElement).backgroundColor
      : ""

    const filled = !transparent(cs.backgroundColor) && cs.backgroundColor !== parentBg

    const edge = (side: "Top" | "Bottom" | "Left" | "Right") =>
      parseFloat(cs.getPropertyValue(`border-${side.toLowerCase()}-width`)) > 0 &&
      cs.getPropertyValue(`border-${side.toLowerCase()}-style`) !== "none"

    const line = cs.borderTopColor

    if (filled && r.width * r.height < 4000) {
      for (let y = r.top + DOT_GAP / 2; y < r.bottom; y += DOT_GAP)
        for (let x = r.left + DOT_GAP / 2; x < r.right; x += DOT_GAP) add(x, y, cs.backgroundColor)

      return
    }

    const color = filled && !edge("Top") ? cs.backgroundColor : line

    if (filled || edge("Top")) for (let x = r.left; x <= r.right; x += DOT_GAP) add(x, r.top, color)

    if (filled || edge("Bottom"))
      for (let x = r.left; x <= r.right; x += DOT_GAP) add(x, r.bottom, color)

    if (filled || edge("Left"))
      for (let y = r.top; y <= r.bottom; y += DOT_GAP) add(r.left, y, color)

    if (filled || edge("Right"))
      for (let y = r.top; y <= r.bottom; y += DOT_GAP) add(r.right, y, color)
  }

  box(el)

  if (leaf) {
    for (const node of Array.from(el.querySelectorAll("*"))) box(node)

    const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT)

    for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
      if ((n.textContent ?? "").trim() === "" || n.parentElement === null) continue
      const color = win.getComputedStyle(n.parentElement).color
      const range = doc.createRange()

      range.selectNodeContents(n)

      for (const r of Array.from(range.getClientRects())) {
        const pad = r.height * 0.28
        const step = DOT_GAP * 0.8

        for (let y = r.top + pad; y <= r.bottom - pad; y += step)
          for (let x = r.left + 1; x < r.right; x += step) add(x, y, color)
      }
    }
  }

  if (out.length <= MAX_DOTS_PER_BLOCK) return out

  const stride = out.length / MAX_DOTS_PER_BLOCK

  return out.filter((_, i) => Math.floor(i / stride) !== Math.floor((i - 1) / stride))
}

const INK_CELL = 16

const DARK_INK = "#0c0b0a"

const LIGHT_INK = "#fffefb"

type Sample = { readonly light: number; readonly alpha: number }

type GradientSample = {
  readonly light: number
  readonly minAlpha: number
  readonly maxAlpha: number
}

const GRADIENT = /(?:linear|radial|conic)-gradient\(/i

const GRADIENT_COLOR = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^()]+\)/gi

/** Brightness (0-1) and opacity of CSS colors and gradients, read back from one pixel so oklch(), hsl() and names all work. */
const colorReader = () => {
  const probe = document.createElement("canvas")

  probe.width = 1
  probe.height = 1
  const pen = probe.getContext("2d", { willReadFrequently: true })
  const known = new Map<string, Sample>()
  const gradients = new Map<string, GradientSample | null>()

  const color = (css: string): Sample => {
    const hit = known.get(css)

    if (hit !== undefined || pen === null) return hit ?? { light: 0.5, alpha: 0 }

    pen.clearRect(0, 0, 1, 1)
    pen.fillStyle = "#000"
    pen.fillStyle = css
    pen.fillRect(0, 0, 1, 1)
    const [r = 0, g = 0, b = 0, a = 0] = pen.getImageData(0, 0, 1, 1).data
    const sample = { light: (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255, alpha: a / 255 }

    known.set(css, sample)

    return sample
  }

  const gradient = (image: string): GradientSample | null => {
    if (!GRADIENT.test(image)) return null
    const hit = gradients.get(image)

    if (hit !== undefined) return hit

    const matches = image.replace(/url\([^)]*\)/gi, "").match(GRADIENT_COLOR)

    if (matches === null || matches.length === 0) {
      gradients.set(image, null)

      return null
    }

    let lightSum = 0
    let alphaSum = 0
    let minAlpha = 1
    let maxAlpha = 0

    for (const token of matches) {
      const c = color(token)

      lightSum += c.light * c.alpha
      alphaSum += c.alpha
      minAlpha = Math.min(minAlpha, c.alpha)
      maxAlpha = Math.max(maxAlpha, c.alpha)
    }

    const sample = alphaSum > 0 ? { light: lightSum / alphaSum, minAlpha, maxAlpha } : null

    gradients.set(image, sample)

    return sample
  }

  const surface = (cs: CSSStyleDeclaration): Sample => {
    const grad = gradient(cs.backgroundImage)

    if (grad !== null && grad.minAlpha > 0.5) return { light: grad.light, alpha: grad.maxAlpha }

    const bg = color(cs.backgroundColor)

    if (bg.alpha > 0.5) return bg

    if (grad !== null && grad.maxAlpha > 0.5) return { light: grad.light, alpha: grad.maxAlpha }

    return bg
  }

  return { color, surface }
}

/** How bright the streamed page is at a point: the nearest opaque background color or gradient that's showing
 *  (a block still waiting for its dots isn't). */
const backdropAt = (
  doc: Document,
  x: number,
  y: number,
  read: ReturnType<typeof colorReader>,
  fallback: number,
) => {
  const win = doc.defaultView

  if (win === null) return fallback

  let found: number | null = null

  for (let el = doc.elementFromPoint(x, y); el !== null; el = el.parentElement) {
    if (
      el instanceof win.HTMLElement &&
      el.style.opacity !== "" &&
      Number(el.style.opacity) < 0.5
    ) {
      found = null
      continue
    }

    if (found !== null) continue
    const bg = read.surface(win.getComputedStyle(el))

    if (bg.alpha > 0.5) found = bg.light
  }

  return found ?? fallback
}

/** How much of the pane's bottom Studio's chat sheet covers: on a phone it's laid over the pane, on a desktop beside it. */
const coveredBySheet = (pane: HTMLElement) => {
  const sheet = document.getElementById("ob-sb")

  if (sheet === null) return 0
  const p = pane.getBoundingClientRect()
  const s = sheet.getBoundingClientRect()
  const across = Math.min(p.right, s.right) - Math.max(p.left, s.left)

  return across < p.width / 2 || s.top <= p.top ? 0 : Math.max(0, p.bottom - s.top)
}

export const mountDraftOrb = (blank: HTMLElement): DraftOrb | null => {
  const canvas = blank.querySelector<HTMLCanvasElement>("canvas.st-orb")
  const label = blank.querySelector<HTMLElement>(".st-blank-label")
  const ctx = canvas?.getContext("2d") ?? null

  if (canvas === null || label === null || ctx === null) return null

  const still = matchMedia("(prefers-reduced-motion: reduce)").matches
  const points = sphere(POINTS)
  const spent = new Uint8Array(POINTS)

  const order = Array.from({ length: POINTS }, (_, i) => i).toSorted(
    (a, b) => seeded(a + 3) - seeded(b + 3),
  )

  const t0 = performance.now()
  const seen = new Map<string, Seen>()

  let dots: Array<Dot> = []
  let used = 0
  let launched = 0
  let building = false
  let ending: number | null = null
  let frame = 0
  let width = 0
  let height = 0
  let color = ""
  let colorAt = -1
  let light: Light = "working"
  let lightFrom: Light = "working"
  let lightAt = 0
  let lastT = 0
  let quiet = 0
  let covered: number | null = null
  // Local ink: once the page streams in, each dot is near-black or near-white by what's under it.
  const read = colorReader()
  let page: Document | null = null
  let ink = new Float32Array(0)
  let inkCols = 0
  let inkAt = -1
  let inkDirty = false

  const now = () => (performance.now() - t0) / 1000

  const fit = () => {
    const r = canvas.getBoundingClientRect()
    const dpr = Math.min(2, devicePixelRatio || 1)

    width = r.width
    height = r.height
    inkDirty = true
    canvas.width = Math.round(r.width * dpr)
    canvas.height = Math.round(r.height * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  }

  const resize = new ResizeObserver(fit)

  resize.observe(canvas)
  fit()

  const opacityOf = (s: Seen, t: number) => ease((t - s.at - SHOW_AFTER) / SHOW_FOR)

  const mapInk = (doc: Document, t: number) => {
    // Where nothing has a background, the page's canvas shows: the root's surface, else the body's (CSS paints
    // it across the whole viewport), else inferred from the page's own body text color, else Studio's canvas.
    const win = doc.defaultView

    const canvasOf = (el: Element | null) =>
      el === null || win === null ? undefined : read.surface(win.getComputedStyle(el))

    const root = canvasOf(doc.documentElement)
    const body = canvasOf(doc.body)

    const bodyText =
      doc.body === null || win === null
        ? undefined
        : read.color(win.getComputedStyle(doc.body).color)

    const fallback =
      root !== undefined && root.alpha > 0.5
        ? root.light
        : body !== undefined && body.alpha > 0.5
          ? body.light
          : bodyText !== undefined && bodyText.alpha > 0.5
            ? 1 - bodyText.light
            : 1 - read.color(color).light

    const rows = Math.ceil(height / INK_CELL)

    inkCols = Math.ceil(width / INK_CELL)
    ink = new Float32Array(inkCols * rows)

    for (let row = 0; row < rows; row++)
      for (let col = 0; col < inkCols; col++)
        ink[row * inkCols + col] = backdropAt(
          doc,
          (col + 0.5) * INK_CELL,
          (row + 0.5) * INK_CELL,
          read,
          fallback,
        )

    inkAt = t
    inkDirty = false
  }

  const inkOf = (x: number, y: number) => {
    if (!building || ink.length === 0) return color
    const col = Math.max(0, Math.min(inkCols - 1, Math.floor(x / INK_CELL)))
    const under = ink[Math.max(0, Math.floor(y / INK_CELL)) * inkCols + col] ?? 0

    return under > 0.55 ? DARK_INK : LIGHT_INK
  }

  const draw = () => {
    frame = requestAnimationFrame(draw)
    const t = now()
    const dt = Math.min(0.1, t - lastT)

    lastT = t

    if (t - colorAt > 0.4) {
      color = getComputedStyle(canvas).color
      colorAt = t
    }

    for (const s of seen.values()) {
      if (s.shown || !s.el.isConnected) continue
      const o = opacityOf(s, t)

      s.el.style.opacity = String(o)

      if (o >= 1) {
        s.el.style.removeProperty("opacity")
        s.shown = true
        inkDirty = true
      }
    }

    if (building && page !== null && inkDirty && t - inkAt > 0.3) mapInk(page, t)

    const mix = Math.min(1, (t - lightAt) / 0.5)
    // Once the page streams in, the orb makes one move to the bottom of the pane, smaller and out of the page's way,
    // and the step label fades out: the dots say what's happening.
    quiet += ((building ? 1 : 0) - quiet) * (1 - Math.exp(-dt * 3))
    const r0 = Math.max(48, Math.min(110, Math.min(width, height) * 0.17))
    const small = r0 * 0.55
    const radius = r0 * (1 - 0.45 * ease(quiet)) * (0.7 + 0.3 * Math.sqrt(1 - used / POINTS))
    // On a phone Studio's chat sheet (#ob-sb) slides up over the bottom of the pane: center in what's left above it.
    const sheet = coveredBySheet(canvas)

    covered = covered === null ? sheet : covered + (sheet - covered) * (1 - Math.exp(-dt * 6))
    const open = height - covered
    const rest = open / 2 - 21
    const cx = width / 2
    const cy = rest + (open - small - 28 - rest) * ease(quiet)
    const fadeOut = ending === null ? 0 : ease((t - ending) / 0.35)
    const orbAlpha = 1 - fadeOut
    const angle = t * 0.45
    const tilt = 0.35

    const orbAt = (i: number) => {
      const w = turn(points[i] ?? [0, 0, 1], angle, tilt)
      const h = glow[light](w, t) * mix + glow[lightFrom](w, t) * (1 - mix)
      const depth = (w[2] + 1) / 2

      return {
        x: cx + w[0] * radius,
        y: cy - w[1] * radius,
        alpha: Math.min(1, 0.1 + 0.5 * depth ** 1.6 + h * (0.45 + 0.5 * depth)),
        size: (0.55 + 0.7 * depth) * (1 + h * 0.9) * 1.3,
      }
    }

    ctx.clearRect(0, 0, width, height)
    ctx.fillStyle = color

    if (orbAlpha > 0) {
      for (let i = 0; i < POINTS; i++) {
        if (spent[i] === 1) continue
        const o = orbAt(i)

        ctx.globalAlpha = o.alpha * orbAlpha
        ctx.fillStyle = inkOf(o.x, o.y)
        ctx.beginPath()
        ctx.arc(o.x, o.y, o.size, 0, Math.PI * 2)
        ctx.fill()
      }
    }

    label.style.opacity = String(orbAlpha * (1 - quiet))
    label.style.top = `${Math.round(cy + radius + 22)}px`

    dots = dots.filter((d) => t < d.at + SHOW_AFTER + SHOW_FOR)

    for (const d of dots) {
      const m = ease((t - d.at) / FLIGHT)
      const fade = ease((t - d.at - SHOW_AFTER) / SHOW_FOR)
      const o = orbAt(d.from)
      const dx = d.x - o.x
      const dy = d.y - o.y
      const len = Math.hypot(dx, dy) || 1
      const bend = Math.sin(Math.PI * m) * d.bend

      const x = o.x + dx * m - (dy / len) * bend
      const y = o.y + dy * m + (dx / len) * bend

      ctx.globalAlpha = (o.alpha * (1 - m) + 0.75 * m) * (1 - fade) * (1 - fadeOut)
      ctx.fillStyle = m > 0.7 ? d.color : inkOf(x, y)
      ctx.beginPath()
      ctx.arc(x, y, o.size * (1 - m) + 1.05 * m, 0, Math.PI * 2)
      ctx.fill()
    }

    ctx.globalAlpha = 1

    if (ending !== null && fadeOut >= 1) {
      blank.hidden = true
      stop()
    }
  }

  const stop = () => {
    cancelAnimationFrame(frame)
    resize.disconnect()
  }

  const setStep = (step: string | null) => {
    const next = lightOf(step)

    if (next === light) return
    lightFrom = light
    light = next
    lightAt = now()
  }

  const spend = (count: number) => {
    const out: Array<number> = []

    for (let i = 0; i < count; i++) {
      const pick = order[launched % POINTS] ?? 0

      launched++

      // One orb dot in four is spent, so a page's worth of blocks wears the orb down without emptying it.
      if (launched % 4 === 0 && spent[pick] === 0 && used < POINTS * 0.8) {
        spent[pick] = 1
        used++
      }

      out.push(pick)
    }

    return out
  }

  const patch = (doc: Document) => {
    if (!building) {
      building = true
      blank.classList.add("st-building")
    }

    const t = now()

    page = doc
    inkDirty = true

    for (const { key, el, leaf } of blocksOf(doc)) {
      let s = seen.get(key)

      if (s === undefined) {
        s = { at: t, el, shown: false }
        seen.set(key, s)
        inkDirty = true
        const targets = targetsOf(el, leaf, width, height)
        const from = spend(targets.length)

        targets.forEach((target, i) => {
          dots.push({
            ...target,
            from: from[i] ?? 0,
            at: t + seeded(dots.length + i + 11) * 0.3,
            bend: (seeded(i + 29) - 0.5) * 90,
          })
        })
      }

      s.el = el

      if (s.shown) continue
      el.style.opacity = String(opacityOf(s, t))
    }
  }

  const reset = () => {
    if (ending !== null) return
    building = false
    blank.classList.remove("st-building")
    seen.clear()
    dots = []
    page = null
    ink = new Float32Array(0)
  }

  const finish = () => {
    if (!building || ending !== null) {
      blank.hidden = true
      stop()

      return
    }

    ending = now()
  }

  if (still) {
    // No motion: one still frame of the orb, and the pane hides as soon as the draft streams in.
    draw()
    stop()

    return {
      setStep: () => undefined,
      active: () => false,
      building: () => false,
      patch: () => undefined,
      reset: () => undefined,
      finish: () => {
        blank.hidden = true
      },
      destroy: stop,
    }
  }

  frame = requestAnimationFrame(draw)

  return {
    setStep,
    active: () => !blank.hidden && ending === null,
    building: () => building,
    patch,
    reset,
    finish,
    destroy: stop,
  }
}
