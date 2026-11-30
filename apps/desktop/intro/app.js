import { createIntroAudio } from "./audio.js"
import { createSnapScene } from "./scene.js"
import { EASE, T, seg } from "./timeline.js"

const DESIGN_W = 1440

const DESIGN_H = 900

const MAX_BACKING_W = 2880

const MAX_BACKING_H = 1800

const Q = new URLSearchParams(location.search)

const CAPTURE = Q.has("capture")

const DPR = Math.min(Number(Q.get("dpr")) || window.devicePixelRatio || 1, 1.5)

const FILE = {
  drone: "audio/drone.mp3",
  revealSwell: "audio/reveal-swell.wav",
  latch: "audio/latch-click.wav",
  glassTail: "audio/glass-tail.wav",
  riser: "audio/riser.mp3",
  impact: "audio/impact.mp3",
  hit: "audio/hit.mp3",
  shimmer: "audio/shimmer.mp3",
  logoClose: "audio/logo-close.wav",
}

const $ = (id) => document.getElementById(id)

const rootEl = $("root")

const canvas = $("gl")

const line = $("line")

const go = $("go")

const ctl = $("ctl")

const soundBtn = $("sound")

const fpsEl = $("fps")

function viewMetrics() {
  const vw = Math.max(1, window.innerWidth)
  const vh = Math.max(1, window.innerHeight)
  const scale = Math.min(vw / DESIGN_W, vh / DESIGN_H)
  const renderScale = Math.min(DPR, MAX_BACKING_W / vw, MAX_BACKING_H / vh)

  return {
    vw,
    vh,
    scale,
    renderScale,
    bw: Math.max(1, Math.round(vw * renderScale)),
    bh: Math.max(1, Math.round(vh * renderScale)),
  }
}

let metrics = viewMetrics()

const scene = createSnapScene({ canvas, metrics })

const audio = await createIntroAudio(FILE)

window.__renderAudio = audio.renderOffline

function fit() {
  metrics = viewMetrics()
  document.documentElement.style.setProperty("--s", String(metrics.scale))
  scene.resize(metrics)
}

addEventListener("resize", fit)

fit()

let started = false

let finishing = false

let t0 = 0

let manualT = -1

const clock = () => (CAPTURE ? manualT : started ? performance.now() / 1000 - t0 : -1)

function leave(reason) {
  if (finishing) return
  finishing = true

  if (reason === "get-started") {
    go.dataset.loading = ""
  }

  audio.fadeOut()
  rootEl.classList.add("leaving")
  setTimeout(() => {
    audio.stopAndClose()

    if (window.openbeltIntro?.finish) {
      window.openbeltIntro.finish(reason).catch(() => {})
    } else {
      window.close()
    }
  }, 250)
}

soundBtn.addEventListener("click", () => {
  const soundOn = audio.toggleSound()
  soundBtn.querySelector("span").textContent = soundOn ? "Sound on" : "Sound off"
  soundBtn.querySelector(".w").style.display = soundOn ? "" : "none"
  soundBtn.querySelector(".x").style.display = soundOn ? "none" : ""
})

go.addEventListener("click", () => {
  if (clock() < T.btn) return
  leave("get-started")
})

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    e.preventDefault()
    leave("escape")
  }
})

function frame(t, dt) {
  const pre = t < 0
  const tt = Math.max(t, 0)
  const lineIn = pre ? 0 : EASE.outCubic(seg(tt, T.line, T.line + 0.45))
  const btnIn = pre ? 0 : EASE.outCubic(seg(tt, T.btn, T.btn + 0.45))

  line.style.opacity = lineIn.toFixed(3)
  line.style.transform = `translateY(${((1 - lineIn) * 12).toFixed(2)}px)`
  go.style.opacity = btnIn.toFixed(3)
  go.style.transform = `translateY(${((1 - btnIn) * 12).toFixed(2)}px)`
  go.style.pointerEvents = !pre && tt >= T.btn ? "auto" : "none"

  scene.render(t, dt, metrics)
}

if (Q.has("fps")) fpsEl.style.display = "block"

let last = performance.now()

let acc = 0

let frames = 0

window.__stats = { frames: 0, ms: [], log: [] }

function loop(now) {
  const dt = Math.min((now - last) / 1000, 0.1)
  last = now
  const cur = clock()
  frame(cur, dt)
  frames++
  acc += dt
  window.__stats.frames++
  window.__stats.ms.push(dt * 1000)
  window.__stats.log.push([Number(cur.toFixed(2)), Number((dt * 1000).toFixed(1))])

  if (window.__stats.ms.length > 900) window.__stats.ms.shift()

  if (acc > 0.5) {
    fpsEl.textContent = `${Math.round(frames / acc)} fps`
    acc = 0
    frames = 0
  }

  requestAnimationFrame(loop)
}

window.__T = T

window.__bench = (t, n = 60) => {
  const gl = scene.renderer.getContext()
  const px = new Uint8Array(4)
  const out = []

  for (let i = 0; i < n; i++) {
    const a = performance.now()
    frame(t + i / 60, 1 / 60)
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px)
    out.push(performance.now() - a)
  }

  return out.toSorted((x, y) => x - y)
}

async function autoplayStart() {
  await document.fonts.load("560 34px Geist").catch(() => {})

  try {
    await audio.init()
  } catch {}

  const jumpT = Q.has("t") ? Number(Q.get("t")) : 0
  const gl = scene.renderer.getContext()

  // Warm the shader and post-processing pipeline before revealing the window.
  frame(T.hit, 1 / 60)
  gl.finish()
  frame(jumpT, 1 / 60)
  gl.finish()
  await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)))

  started = true
  ctl.classList.add("on")
  const startLead = 0.02
  t0 = performance.now() / 1000 + startLead - jumpT

  if (jumpT === 0) {
    audio.scheduleFromNow(startLead)
  }

  last = performance.now()
  requestAnimationFrame(loop)
  window.__ready = true
  window.openbeltIntro?.ready?.()
}

if (CAPTURE) {
  window.__seek = (t) => {
    manualT = t
    started = true
    ctl.style.transition = "none"
    ctl.classList.add("on")
    frame(t, 1 / 60)

    return Promise.resolve()
  }

  frame(0, 1 / 60)
  window.__ready = true
  window.openbeltIntro?.ready?.()
} else {
  void autoplayStart()
}
