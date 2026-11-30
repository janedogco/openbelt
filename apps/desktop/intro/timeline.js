// OpenBelt Desktop intro timeline cues and easing helpers (Snap Back).
export const T = {
  ignite: 0.75,
  open: 1.15,
  end: 3.22,
  hit: 3.6,
  card: 4.8,
  line: 5.08,
  btn: 5.3,
  ready: 5.75,
}

export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x))

export const lerp = (a, b, t) => a + (b - a) * t

export const seg = (t, a, b) => clamp((t - a) / (b - a))

export const EASE = {
  linear: (t) => t,
  inQuad: (t) => t * t,
  outCubic: (t) => 1 - (1 - t) ** 3,
  inOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2),
  outExpo: (t) => (t >= 1 ? 1 : 1 - 2 ** (-10 * t)),
  inOutSine: (t) => -(Math.cos(Math.PI * t) - 1) / 2,
}

export function K(t, keys) {
  if (t <= keys[0][0]) return keys[0][1]

  for (let i = 1; i < keys.length; i++) {
    const [t1, v1, e = "inOutCubic"] = keys[i]

    if (t <= t1) {
      const [t0, v0] = keys[i - 1]

      return v0 + (v1 - v0) * EASE[e]((t - t0) / (t1 - t0))
    }
  }

  return keys.at(-1)[1]
}

export const ring = (t, t0, amp, k = 9, w = 17) =>
  t < t0 ? 0 : amp * Math.exp(-k * (t - t0)) * Math.cos(w * (t - t0))

const hash = (k) => {
  const v = Math.sin(k * 127.1) * 43758.5453

  return v - Math.floor(v)
}

export const noise = (x) => {
  const i = Math.floor(x)
  const f = x - i
  const u = f * f * (3 - 2 * f)

  return hash(i) * (1 - u) + hash(i + 1) * u
}
