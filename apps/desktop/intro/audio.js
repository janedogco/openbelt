// OpenBelt Desktop intro audio scheduler for live playback and offline capture.
import { T, clamp } from "./timeline.js"

const SFX = [
  "drone",
  "revealSwell",
  "latch",
  "glassTail",
  "riser",
  "impact",
  "hit",
  "shimmer",
  "logoClose",
]

function encodeWavBase64(buf) {
  const n = buf.length
  const ch = buf.numberOfChannels
  const out = new DataView(new ArrayBuffer(44 + n * ch * 2))

  const ws = (o, s) => {
    for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i))
  }

  ws(0, "RIFF")
  out.setUint32(4, 36 + n * ch * 2, true)
  ws(8, "WAVEfmt ")
  out.setUint32(16, 16, true)
  out.setUint16(20, 1, true)
  out.setUint16(22, ch, true)
  out.setUint32(24, buf.sampleRate, true)
  out.setUint32(28, buf.sampleRate * ch * 2, true)
  out.setUint16(32, ch * 2, true)
  out.setUint16(34, 16, true)
  ws(36, "data")
  out.setUint32(40, n * ch * 2, true)
  const data = Array.from({ length: ch }, (_, c) => buf.getChannelData(c))

  for (let i = 0, o = 44; i < n; i++) {
    for (let c = 0; c < ch; c++, o += 2) {
      out.setInt16(o, clamp(data[c][i], -1, 1) * 32767, true)
    }
  }

  let bin = ""
  const bytes = new Uint8Array(out.buffer)

  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }

  return btoa(bin)
}

function createMixer(ctx, dest, buffers, track) {
  const noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate)
  const nd = noise.getChannelData(0)
  let seed = 7

  for (let i = 0; i < nd.length; i++) {
    seed = (seed * 16807) % 2147483647
    nd[i] = (seed / 2147483647) * 2 - 1
  }

  return {
    play(name, at, t0, o = {}) {
      const b = buffers[name]

      if (!b) return
      const rate = o.rate ?? 1
      let offset = o.offset ?? 0
      let when = t0 + at
      let dur = o.dur ?? (b.duration - offset) / rate

      if (when + dur <= ctx.currentTime) return

      if (when < ctx.currentTime) {
        offset += (ctx.currentTime - when) * rate
        dur -= ctx.currentTime - when
        when = ctx.currentTime
      }

      const src = ctx.createBufferSource()
      const g = ctx.createGain()
      const gain = o.gain ?? 1
      let node = src

      src.buffer = b
      src.playbackRate.value = rate

      for (const [type, f] of [
        ["lowpass", o.lowpass],
        ["highpass", o.highpass],
      ]) {
        if (!f) continue
        const bq = ctx.createBiquadFilter()
        bq.type = type
        bq.frequency.value = f
        node.connect(bq)
        node = bq
      }

      if (o.fadeIn) {
        g.gain.setValueAtTime(0, when)
        g.gain.linearRampToValueAtTime(gain, when + o.fadeIn)
      } else {
        g.gain.setValueAtTime(gain, when)
      }

      if (o.fadeOut) {
        g.gain.setValueAtTime(gain, when + Math.max(o.fadeIn ?? 0, dur - o.fadeOut))
        g.gain.linearRampToValueAtTime(0, when + dur)
      }

      node.connect(g)
      node = g

      if (o.pan) {
        const p = ctx.createStereoPanner()
        p.pan.value = o.pan
        node.connect(p)
        node = p
      }

      node.connect(dest)
      src.start(when, offset, dur * rate)
      track(src)
    },
    sub(at, t0, { f0 = 90, f1 = 34, dur = 1.4, gain = 0.8 } = {}) {
      const when = t0 + at

      if (when + dur <= ctx.currentTime) return
      const t = Math.max(when, ctx.currentTime)
      const o = ctx.createOscillator()
      const g = ctx.createGain()

      o.frequency.setValueAtTime(f0, t)
      o.frequency.exponentialRampToValueAtTime(f1, t + dur * 0.6)
      g.gain.setValueAtTime(0, t)
      g.gain.linearRampToValueAtTime(gain, t + 0.008)
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
      o.connect(g).connect(dest)
      o.start(t)
      o.stop(t + dur + 0.05)
      track(o)
    },
    noise(at, t0, { dur = 0.8, f0 = 300, f1 = 3000, q = 1.2, gain = 0.15, pan = 0 } = {}) {
      const when = t0 + at

      if (when + dur <= ctx.currentTime) return
      const t = Math.max(when, ctx.currentTime)
      const n = ctx.createBufferSource()
      const f = ctx.createBiquadFilter()
      const g = ctx.createGain()
      const p = ctx.createStereoPanner()

      n.buffer = noise
      n.loop = true
      f.type = "bandpass"
      f.Q.value = q
      f.frequency.setValueAtTime(f0, t)
      f.frequency.exponentialRampToValueAtTime(f1, t + dur)
      g.gain.setValueAtTime(0, t)
      g.gain.linearRampToValueAtTime(gain, t + dur * 0.6)
      g.gain.linearRampToValueAtTime(0, t + dur)
      p.pan.value = pan
      n.connect(f).connect(g).connect(p).connect(dest)
      n.start(t)
      n.stop(t + dur + 0.05)
      track(n)
    },
  }
}

function scheduleScore(m, t0) {
  m.play("drone", 0, t0, { gain: 1.0, fadeIn: 0.5, dur: 3.75, fadeOut: 0.5 })
  m.play("revealSwell", T.ignite - 0.75, t0, { offset: 0.45, gain: 0.5 })
  m.play("latch", T.ignite - 0.02, t0, { gain: 0.5 })
  m.play("glassTail", T.ignite + 0.01, t0, { gain: 0.5 })
  m.noise(T.ignite, t0, { dur: 0.5, f0: 5200, f1: 1800, q: 2.5, gain: 0.05 })
  m.play("riser", T.hit - 3.0, t0, { gain: 1.0, fadeIn: 0.4, dur: 2.95, fadeOut: 0.07 })
  m.noise(T.hit - 1.3, t0, { dur: 1.24, f0: 180, f1: 4800, q: 0.8, gain: 0.2 })
  m.noise(T.end, t0, { dur: T.hit - T.end, f0: 5200, f1: 240, q: 0.9, gain: 0.36 })
  m.play("impact", T.hit - 0.03, t0, { gain: 0.85 })
  m.sub(T.hit, t0, { f0: 96, f1: 30, dur: 1.9, gain: 0.75 })
  m.play("hit", T.hit - 0.02, t0, { offset: 0.27, gain: 0.32, highpass: 160 })
  m.noise(T.hit, t0, { dur: 1.1, f0: 4200, f1: 500, q: 0.6, gain: 0.1 })
  m.play("shimmer", T.hit + 0.15, t0, {
    offset: 0.3,
    gain: 0.3,
    dur: 3.4,
    fadeIn: 0.5,
    fadeOut: 1.8,
  })
  m.play("logoClose", T.card - 0.1, t0, { gain: 0.8 })
}

function connectMaster(ctx) {
  const master = ctx.createGain()
  const comp = ctx.createDynamicsCompressor()

  comp.threshold.value = -9
  comp.knee.value = 6
  comp.ratio.value = 4
  comp.attack.value = 0.004
  comp.release.value = 0.25
  master.connect(comp).connect(ctx.destination)

  return master
}

export async function createIntroAudio(files) {
  const rawAudio = Object.fromEntries(
    await Promise.all(SFX.map(async (n) => [n, await (await fetch(files[n])).arrayBuffer()])),
  )

  let actx = null
  let master = null
  let bufs = {}
  let soundOn = true
  let voices = []

  async function decodeAll(ctx) {
    const out = {}

    await Promise.all(
      SFX.map(async (n) => {
        out[n] = await ctx.decodeAudioData(rawAudio[n].slice(0))
      }),
    )

    return out
  }

  function stopVoices() {
    for (const v of voices) {
      try {
        v.stop()
      } catch {}
    }

    voices = []
  }

  async function renderOffline(dur = 7.5) {
    const sr = 48000
    const ctx = new OfflineAudioContext(2, Math.ceil(sr * dur), sr)
    const m = connectMaster(ctx)
    const decoded = await decodeAll(ctx)

    scheduleScore(
      createMixer(ctx, m, decoded, () => {}),
      0,
    )

    return encodeWavBase64(await ctx.startRendering())
  }

  return {
    async init() {
      if (!actx) {
        actx = new AudioContext()
        master = connectMaster(actx)
        master.gain.value = soundOn ? 1 : 0
        bufs = await decodeAll(actx)
      }

      await Promise.race([actx.resume(), new Promise((res) => setTimeout(res, 300))])
    },
    scheduleFromNow(lead) {
      if (!actx || !master) return
      stopVoices()
      scheduleScore(
        createMixer(actx, master, bufs, (v) => voices.push(v)),
        actx.currentTime + lead,
      )
    },
    toggleSound() {
      soundOn = !soundOn

      if (master && actx) {
        master.gain.setTargetAtTime(soundOn ? 1 : 0, actx.currentTime, 0.03)
      }

      return soundOn
    },
    fadeOut() {
      if (actx && master) {
        try {
          master.gain.setTargetAtTime(0, actx.currentTime, 0.06)
        } catch {}
      }
    },
    stopAndClose() {
      stopVoices()

      if (actx) {
        actx.close().catch(() => {})
      }
    },
    renderOffline,
  }
}
