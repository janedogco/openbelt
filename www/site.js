// Copy: the prompt or the install command, inside the click so it works where the clipboard API is blocked.
const copyText = (text) => {
  const field = document.createElement("textarea")
  field.value = text
  field.setAttribute("readonly", "")
  field.style.position = "fixed"
  field.style.opacity = "0"
  document.body.append(field)
  field.select()
  let ok = false

  try {
    ok = document.execCommand("copy")
  } catch {}

  field.remove()

  if (!ok && navigator.clipboard) navigator.clipboard.writeText(text).catch(() => {})
}

// First-party marketing action beacon (base.ts POST /_event): cookieless, same-origin, fire-and-forget.
const sendEvent = (event, place) => {
  try {
    fetch("/_event", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(place ? { event, place } : { event }),
      keepalive: true,
      credentials: "same-origin",
    }).catch(() => {})
  } catch {}
}

const placeOf = (el) => {
  const area = el.closest("header")
    ? "nav"
    : el.closest("footer")
      ? "footer"
      : el.closest("section")?.id || (el.closest(".hero") ? "hero" : "page")

  if (el.matches("[data-copy]")) return area

  const target = (el.getAttribute("href") || "").replace(/^\//, "").replace(/[^a-z0-9]/gi, "_")

  return target ? `${area}_${target}` : area
}

for (const button of document.querySelectorAll("[data-copy]")) {
  let timer
  button.addEventListener("click", () => {
    const source = document.getElementById(button.dataset.copy)

    if (!source) return
    copyText(source.textContent.trim())
    button.classList.add("copied")
    clearTimeout(timer)
    timer = setTimeout(() => button.classList.remove("copied"), 1600)
    sendEvent(
      button.dataset.copy === "install-command" ? "copy_cli" : "copy_prompt",
      placeOf(button),
    )
  })
}

for (const link of document.querySelectorAll('a[href="/start"], a[href="/signin"]')) {
  link.addEventListener("click", () => sendEvent("cta_click", placeOf(link)))
}

// A link to another page stays pressed until that page paints.
for (const link of document.querySelectorAll('a.pill[href^="/"], .nav nav a[href^="/"]')) {
  link.addEventListener("click", (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey) return
    link.classList.add("going")
  })
}

addEventListener("pageshow", () => {
  for (const link of document.querySelectorAll(".going")) link.classList.remove("going")
})

// Sections ease in once as they reach the screen.
const blocks = document.querySelectorAll("main > section.block")

if ("IntersectionObserver" in window) {
  const seen = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        entry.target.classList.add("in")

        if (entry.target.id === "pricing") sendEvent("pricing_seen", "pricing")
        seen.unobserve(entry.target)
      }
    },
    { rootMargin: "0px 0px -8% 0px" },
  )

  for (const block of blocks) seen.observe(block)
} else {
  for (const block of blocks) block.classList.add("in")
}

// Run the live cursor animation only while the posters canvas is on screen.
const cursors = document.querySelector(".live-cursors")

if (cursors) {
  if ("IntersectionObserver" in window) {
    new IntersectionObserver(
      (entries) => {
        for (const entry of entries) cursors.classList.toggle("is-active", entry.isIntersecting)
      },
      { threshold: 0.05 },
    ).observe(cursors)
  } else {
    cursors.classList.add("is-active")
  }
}

// Round 2: while the film's stage is under the nav, the nav is dark too.
const stage = document.querySelector(".stage")

const bar = document.querySelector(".nav")

if (stage && bar) {
  const sync = () =>
    bar.classList.toggle("dark-scope", stage.getBoundingClientRect().bottom > bar.offsetHeight)

  addEventListener("scroll", sync, { passive: true })
  addEventListener("resize", sync)
  sync()
}

// The tunnel's eyes: the frame has them off; a layer of only the lit eyes (film/tunnel-eyes.*.avif, made by the film
// lab's work/hero_encode.py) is screened over it where the pointer is, and in rings that run out from each click or tap.
// One triangle in WebGL, drawn only while something on it moves.
const eyes = document.querySelector("canvas.eyes")

// How many clicks can ring at once, and how long each one rings, in seconds.
const RINGS = 6

const RING_LIFE = 1.8

const EYES_FRAG = `precision mediump float;
uniform sampler2D glow;
uniform vec2 res, img, spot;
uniform float spotOn, radius, wave;
uniform vec4 rings[${RINGS}];
// One click: a flash where it landed, then a wave that runs out to the edges, lights the eyes it passes and fades.
// x: how lit the eyes are; y: the faint light of the wave front itself.
vec2 ring(vec4 r, vec2 p) {
  float age = r.z;
  if (age < 0.0) return vec2(0.0);
  float d = distance(p, r.xy);
  float fade = 1.0 - age / ${RING_LIFE.toFixed(1)};
  float flash = (1.0 - smoothstep(0.0, 0.4, age)) * (1.0 - smoothstep(0.0, radius * (0.3 + age), d));
  float front = length(res) * (1.0 - pow(1.0 - min(age / 1.4, 1.0), 2.0));
  float width = radius * (0.1 + 0.3 * age);
  float lead = 1.0 - smoothstep(0.0, width, abs(d - front));
  float edge = 1.0 - smoothstep(0.0, width * 0.25, abs(d - front));
  float echo = 1.0 - smoothstep(0.0, width * 0.7, abs(d - front * 0.6));
  float fall = wave * fade * fade;
  return vec2(1.6 * flash + fall * (2.0 * lead + 0.7 * echo), fall * edge + 0.5 * flash);
}
void main() {
  vec2 p = vec2(gl_FragCoord.x, res.y - gl_FragCoord.y);
  float s = max(res.x / img.x, res.y / img.y);
  vec2 uv = (p - 0.5 * res) / (img * s) + 0.5;
  vec3 c = texture2D(glow, uv).rgb;
  vec2 m = vec2(spotOn * (1.0 - smoothstep(0.1 * radius, radius, distance(p, spot))), 0.0);
  for (int i = 0; i < ${RINGS}; i++) m += ring(rings[i], p);
  gl_FragColor = vec4(c * min(m.x, 2.5) + vec3(0.45, 0.6, 1.0) * 0.09 * min(m.y, 1.0), 1.0);
}`

const startEyes = (canvas, firstEvent) => {
  const gl = canvas.getContext("webgl", { alpha: false, antialias: false, depth: false })

  if (!gl) return

  const shader = (type, source) => {
    const made = gl.createShader(type)
    gl.shaderSource(made, source)
    gl.compileShader(made)

    return made
  }

  const program = gl.createProgram()

  gl.attachShader(
    program,
    shader(gl.VERTEX_SHADER, "attribute vec2 a;void main(){gl_Position=vec4(a,0,1);}"),
  )
  gl.attachShader(program, shader(gl.FRAGMENT_SHADER, EYES_FRAG))
  gl.linkProgram(program)

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return
  gl.useProgram(program)
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)

  const u = Object.fromEntries(
    ["res", "img", "spot", "spotOn", "radius", "wave", "rings"].map((name) => [
      name,
      gl.getUniformLocation(program, name),
    ]),
  )

  const still = matchMedia("(prefers-reduced-motion: reduce)").matches
  const phone = matchMedia("(max-width: 640px)").matches
  const sizes = (phone ? canvas.dataset.tall : canvas.dataset.wide).split(",").map(Number)
  const aspect = phone ? 1350 / 1080 : 1080 / 1920
  const scale = Math.min(devicePixelRatio || 1, 2)
  const stageBox = canvas.parentElement
  let width = 0
  let height = 0
  let imgW = sizes[0]
  let imgH = Math.round(imgW * aspect)
  let ready = false
  let onScreen = true
  let frame = 0
  let last = 0
  let clock = 0
  const pointer = { x: 0, y: 0, on: 0, target: 0, seen: false }
  const aimAt = { x: 0, y: 0 }
  // Each click's x, y (canvas pixels) and when it landed; the oldest gives way to the next.
  const rings = Array.from({ length: RINGS }, () => ({ x: 0, y: 0, born: -Infinity }))
  let nextRing = 0
  const ringData = new Float32Array(RINGS * 4)

  const fit = () => {
    width = Math.round(stageBox.clientWidth * scale)
    height = Math.round(stageBox.clientHeight * scale)
    canvas.width = width
    canvas.height = height
    gl.viewport(0, 0, width, height)
  }

  const draw = (now) => {
    frame = 0
    const dt = last ? Math.min((now - last) / 1000, 0.1) : 0
    last = now
    clock += dt

    // The spot trails the pointer a little, and fades in and out.
    const ease = 1 - Math.exp(-dt * 12)
    pointer.x += (aimAt.x - pointer.x) * ease
    pointer.y += (aimAt.y - pointer.y) * ease
    pointer.on += (pointer.target - pointer.on) * (1 - Math.exp(-dt * 4))

    let ringing = false

    rings.forEach((ring, i) => {
      const age = clock - ring.born
      ringData.set([ring.x, ring.y, age <= RING_LIFE ? age : -1, 0], i * 4)
      ringing ||= age <= RING_LIFE
    })

    gl.uniform2f(u.res, width, height)
    gl.uniform2f(u.img, imgW, imgH)
    gl.uniform2f(u.spot, pointer.x, pointer.y)
    gl.uniform1f(u.spotOn, pointer.on)
    gl.uniform1f(u.radius, Math.min(width, height) * (phone ? 0.42 : 0.3))
    gl.uniform1f(u.wave, still ? 0 : 1)
    gl.uniform4fv(u.rings, ringData)
    gl.drawArrays(gl.TRIANGLES, 0, 3)

    const settling =
      ringing ||
      Math.abs(pointer.target - pointer.on) > 0.002 ||
      Math.hypot(aimAt.x - pointer.x, aimAt.y - pointer.y) > 0.5

    if (settling && onScreen && !document.hidden) frame = requestAnimationFrame(draw)
  }

  const wake = () => {
    if (!ready || frame || !onScreen || document.hidden) return
    last = 0
    frame = requestAnimationFrame(draw)
  }

  const at = (event) => {
    const box = canvas.getBoundingClientRect()

    return { x: (event.clientX - box.left) * scale, y: (event.clientY - box.top) * scale }
  }

  const aim = (event) => {
    Object.assign(aimAt, at(event))
    pointer.target = 1

    if (!pointer.seen) {
      pointer.x = aimAt.x
      pointer.y = aimAt.y
      pointer.seen = true
    }

    wake()
  }

  stageBox.parentElement.addEventListener(
    "pointermove",
    (event) => event.pointerType === "mouse" && aim(event),
    { passive: true },
  )
  stageBox.parentElement.addEventListener("pointerleave", () => {
    pointer.target = 0
    wake()
  })
  stageBox.parentElement.addEventListener("pointerdown", (event) => {
    Object.assign(rings[nextRing], at(event), { born: clock })
    nextRing = (nextRing + 1) % RINGS
    wake()
  })

  new IntersectionObserver((entries) => {
    onScreen = entries[0].isIntersecting
    wake()
  }).observe(stageBox)
  document.addEventListener("visibilitychange", wake)

  // The layer is cut for one shape of frame: when the page crosses to the other, the frame alone stays.
  new ResizeObserver(() => {
    fit()

    if (matchMedia("(max-width: 640px)").matches !== phone) {
      ready = false
      canvas.classList.remove("on")
    } else if (ready && !frame) draw(performance.now())
  }).observe(stageBox)

  // The smallest layer that still covers the stage at this screen's pixels.
  fit()
  const initial = firstEvent ? { type: firstEvent.type, ...at(firstEvent) } : null
  const need = Math.max(width, height / aspect)
  imgW = sizes.find((size) => size >= need) ?? sizes.at(-1)
  imgH = Math.round(imgW * aspect)

  fetch(`film/tunnel-eyes.${phone ? "tall" : "wide"}.${imgW}.avif`)
    .then((response) => response.blob())
    .then((blob) => createImageBitmap(blob))
    .then((bitmap) => {
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, bitmap)
      ready = true

      if (initial?.type === "pointerdown") {
        Object.assign(rings[nextRing], { x: initial.x, y: initial.y, born: clock })
        nextRing = (nextRing + 1) % RINGS
      } else if (initial?.type === "pointermove") {
        aimAt.x = initial.x
        aimAt.y = initial.y
        pointer.x = initial.x
        pointer.y = initial.y
        pointer.target = 1
        pointer.seen = true
      }

      draw(performance.now())
      canvas.classList.add("on")

      return bitmap
    })
    .catch(() => {})
}

// Defer WebGL setup past initial load (and until first tap on touch-only screens, where eyes only light on tap).
if (eyes && "IntersectionObserver" in window && "createImageBitmap" in window) {
  let started = false
  const stageEl = eyes.parentElement.parentElement

  const boot = (event) => {
    if (started) return
    started = true
    startEyes(eyes, event)
  }

  if (matchMedia("(hover: none)").matches) {
    stageEl.addEventListener("pointerdown", (event) => boot(event), { once: true, passive: true })
  } else {
    const schedule = () => {
      if ("requestIdleCallback" in window) requestIdleCallback(() => boot(), { timeout: 1500 })
      else setTimeout(() => boot(), 1)
    }

    stageEl.addEventListener(
      "pointermove",
      (event) => event.pointerType === "mouse" && boot(event),
      { once: true, passive: true },
    )
    stageEl.addEventListener("pointerdown", (event) => boot(event), { once: true, passive: true })

    if (document.readyState === "complete") schedule()
    else addEventListener("load", schedule, { once: true })
  }
}
