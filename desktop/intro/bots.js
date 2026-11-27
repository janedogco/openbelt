// OpenBelt Desktop intro character library: each character is one data entry in BOTS, built by
// buildBot() from shared parts, materials, and a single LED eye shader.
import * as THREE from "./vendor/three.module.min.js"

const { RoundedBoxGeometry, BufferGeometryUtils } = THREE

// ---------- palette ----------
// Saturated vinyl tones matching the hero tunnel palette.
const COL = {
  pink: "#ff4f9a",
  white: "#eeedf4",
  cream: "#f4efe6",
  violet: "#6236ff",
  lavender: "#8a4dff",
  blue: "#2c63ff",
  teal: "#00bfae",
  coral: "#ff4a42",
  yellow: "#ffc014",
  amber: "#ff8f0f",
  graphite: "#4a4e5c",
  black: "#26272f",
  orange: "#ff6a10",
  gold: "#ffc21a",
  metal: "#c9ccd8",
  darkm: "#3b3e4c",
  visor: "#06060b",
  rubber: "#1d1e24",
}

// ---------- character catalog ----------
// size [w, h, d] of the body block, r its corner radius.
// eyes: style pill|dot|bar|arc|crescent|heart|square|ring|iris, n 1 or 2.
// base: legs|wheels|treads|ball|jet. parts: accessories built by PART below.
const BOTS = [
  {
    n: 1,
    name: "Pip",
    body: COL.orange,
    eye: "#fff3e6",
    blush: 1,
    eyes: { style: "pill" },
    base: "legs",
    parts: ["ears"],
    about: "orange, ear stubs, blush",
  },
  {
    n: 2,
    name: "Nib",
    body: COL.white,
    eye: "#8af6ff",
    tip: "#7ff7ff",
    eyes: { style: "pill" },
    base: "legs",
    parts: ["antenna", "nose"],
    about: "white, orange nose block, one antenna",
  },
  {
    n: 3,
    name: "Duke",
    body: COL.violet,
    eye: "#ffe08a",
    eyes: { style: "pill" },
    base: "legs",
    parts: ["glasses", "crown"],
    about: "violet, round orange glasses, tiny crown",
  },
  {
    n: 4,
    name: "Stilt",
    body: COL.teal,
    trim: COL.graphite,
    eye: "#eafffb",
    tip: COL.yellow,
    size: [0.78, 1.3, 0.72],
    r: 0.12,
    visor: [0.62, 0.42],
    eyes: { style: "bar", gap: 0.14 },
    base: "legs",
    parts: ["antenna2"],
    about: "tall and slim, two antennas, bar eyes",
  },
  {
    n: 5,
    name: "Boom",
    body: COL.coral,
    eye: "#fff3e0",
    size: [1.36, 0.76, 0.86],
    r: 0.16,
    visor: [1.02, 0.44],
    panels: false,
    eyes: { style: "arc", gap: 0.2, size: 1.15 },
    base: "wheels",
    parts: ["headphones"],
    acc: COL.graphite,
    acc2: COL.teal,
    about: "wide and low, headphones, smiling arc eyes, wheels",
  },
  {
    n: 6,
    name: "Zip",
    body: COL.yellow,
    eye: "#7cf0ff",
    size: [0.72, 0.64, 0.68],
    r: 0.2,
    visor: [0.54, 0.4],
    scale: 0.92,
    eyes: { style: "iris", n: 1, size: 1.55 },
    base: "jet",
    parts: ["prop"],
    acc: COL.blue,
    flame: "#7cd7ff",
    about: "tiny, propeller, one camera eye, hover jet",
  },
  {
    n: 7,
    name: "Scout",
    body: COL.blue,
    eye: "#ffffff",
    size: [1.02, 0.94, 0.86],
    eyes: { style: "dot", gap: 0.17 },
    base: "legs",
    parts: ["cap", "backpack"],
    acc: COL.coral,
    acc2: COL.yellow,
    about: "blue, coral cap, yellow backpack, dot eyes",
  },
  {
    n: 8,
    name: "Dome",
    body: COL.graphite,
    eye: "#7ff7e8",
    size: [1.08, 0.78, 0.92],
    r: 0.22,
    eyes: { style: "ring", gap: 0.18 },
    base: "treads",
    parts: ["dome"],
    acc: COL.teal,
    about: "graphite, glass dome with a light inside, ring eyes, treads",
  },
  {
    n: 9,
    name: "Wren",
    body: COL.cream,
    eye: "#ffd2bf",
    blush: 1,
    size: [0.94, 0.9, 0.84],
    r: 0.27,
    eyes: { style: "crescent" },
    base: "legs",
    parts: ["scarf"],
    acc: COL.coral,
    acc2: "#fff6ee",
    about: "cream, round, striped scarf, crescent eyes",
  },
  {
    n: 10,
    name: "Bo",
    body: COL.lavender,
    eye: "#fff7d6",
    size: [0.96, 0.94, 0.9],
    r: 0.32,
    eyes: { style: "dot", size: 1.25, gap: 0.17 },
    base: "jet",
    parts: ["bowtie"],
    acc: COL.yellow,
    flame: "#ffc47c",
    about: "lavender, very round, bow tie, hover jet",
  },
  {
    n: 11,
    name: "Fix",
    body: COL.amber,
    trim: COL.graphite,
    eye: "#fff1c2",
    size: [1.1, 0.86, 0.9],
    r: 0.05,
    eyes: { style: "square", gap: 0.17 },
    base: "ball",
    parts: ["beacon", "wrench"],
    tip: COL.orange,
    about: "crisp amber block, wrench arm, beacon, rides a ball",
  },
  {
    n: 12,
    name: "Kit",
    body: COL.black,
    trim: "#33353f",
    eye: "#ff8fc4",
    size: [0.94, 0.86, 0.84],
    r: 0.18,
    eyes: { style: "heart", gap: 0.17 },
    base: "legs",
    parts: ["catEars"],
    acc: COL.pink,
    about: "black, cat ears, heart eyes",
  },
  {
    n: 13,
    name: "Peri",
    body: "#3347ff",
    trim: "#2635d6",
    eye: "#e9f4ff",
    size: [1.18, 0.84, 0.9],
    r: 0.09,
    eyes: { style: "dot", gap: 0.24, size: 0.9 },
    base: "treads",
    parts: ["periscope"],
    acc: COL.yellow,
    about: "wide indigo, yellow periscope, far-apart eyes, treads",
  },
  {
    n: 14,
    name: "Dash",
    body: COL.teal,
    trim: "#00968a",
    eye: "#ffffff",
    size: [1.12, 0.74, 0.92],
    r: 0.07,
    visor: [0.9, 0.3],
    vy: 0.33,
    eyes: { style: "bar", gap: 0.19, tilt: 0.32 },
    base: "wheels",
    parts: ["goggles"],
    acc: COL.graphite,
    acc2: COL.coral,
    about: "low and crisp, racing goggles, slanted bar eyes, wheels",
  },
  {
    n: 15,
    name: "Lumi",
    body: "#2632c8",
    trim: "#1c269a",
    eye: "#fff0d6",
    size: [0.98, 0.98, 0.88],
    r: 0.24,
    eyes: { style: "pill", gap: 0.15, size: 0.9 },
    base: "legs",
    parts: ["lure"],
    acc: COL.yellow,
    about: "navy, a springy yellow lamp on a stalk",
  },
]

export const botByN = (n) => BOTS.find((b) => b.n === n)

// ---------- materials (one per kind + color, shared across characters) ----------
const MATS = new Map()

const PORTAL = [new THREE.Plane(new THREE.Vector3(0, 0, 1), 0)]

function getMat(kind, color, clip) {
  const k = `${kind}|${color}|${clip ? 1 : 0}`

  if (MATS.has(k)) return MATS.get(k)

  const c = new THREE.Color(color)
  let m

  switch (kind) {
    case "metal":
      m = new THREE.MeshStandardMaterial({
        color: c,
        metalness: 1,
        roughness: 0.3,
        envMapIntensity: 1.3,
      })
      break
    case "visor":
      m = new THREE.MeshPhysicalMaterial({
        color: c,
        metalness: 0,
        roughness: 0.18,
        clearcoat: 1,
        clearcoatRoughness: 0.04,
        envMapIntensity: 1.6,
      })
      break
    case "led":
      m = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: c, emissiveIntensity: 2.4 })
      break
    case "rubber":
      m = new THREE.MeshStandardMaterial({ color: c, roughness: 0.75, metalness: 0 })
      break
    case "glass":
      m = new THREE.MeshPhysicalMaterial({
        color: c,
        roughness: 0.04,
        metalness: 0,
        clearcoat: 1,
        transparent: true,
        opacity: 0.22,
        envMapIntensity: 2.2,
        depthWrite: false,
      })
      break
    case "flame":
      m = new THREE.MeshBasicMaterial({
        color: c.clone().multiplyScalar(2.2),
        transparent: true,
        opacity: 0.85,
        blending: THREE.CustomBlending,
        blendSrc: THREE.SrcAlphaFactor,
        blendDst: THREE.OneFactor,
        blendSrcAlpha: THREE.ZeroFactor,
        blendDstAlpha: THREE.OneFactor,
        depthWrite: false,
      })
      break
    default:
      // Matte vinyl finish matching the tunnel characters.
      m = new THREE.MeshPhysicalMaterial({
        color: c,
        roughness: 0.5,
        clearcoat: 0.25,
        clearcoatRoughness: 0.4,
        sheen: 0.08,
        sheenRoughness: 0.6,
        sheenColor: c.clone().lerp(new THREE.Color(1, 1, 1), 0.15),
      })
      break
  }

  if (clip) m.clippingPlanes = PORTAL
  MATS.set(k, m)

  return m
}

const shade = (hex, f) => `#${new THREE.Color(hex).multiplyScalar(f).getHexString()}`

// segments 0 = plain box (RoundedBoxGeometry returns an unscaled unit cube at 0).
const RB = (w, h, d, r, seg = 3) =>
  seg === 0
    ? new THREE.BoxGeometry(w, h, d)
    : new RoundedBoxGeometry(w, h, d, seg, Math.min(r, w / 2, h / 2, d / 2) - 1e-4)

const CYL = (rt, rb, h, seg = 20) => new THREE.CylinderGeometry(rt, rb, h, seg)

// ---------- builder ----------
// Body bottom above the feet, wheels, or jet; kept uniform so shared poses work across all designs.
export const BASE = 0.3

export function buildBot(spec, { clip = false } = {}) {
  const [w, h, d] = spec.size || [1, 0.92, 0.86]
  const r = spec.r ?? 0.15
  const body = spec.body
  const trim = spec.trim || shade(body, 0.86)
  const limb = spec.limb || shade(body, 0.95)
  const acc = spec.acc || COL.orange
  const acc2 = spec.acc2 || COL.yellow

  const add = (parent, geo, kind, color, x = 0, y = 0, z = 0) => {
    const m = new THREE.Mesh(geo, getMat(kind, color, clip))
    m.position.set(x, y, z)
    parent.add(m)

    return m
  }

  const root = new THREE.Group()
  const spin = new THREE.Group()
  spin.position.y = BASE + h / 2
  root.add(spin)
  const off = new THREE.Group()
  off.position.y = -(BASE + h / 2)
  spin.add(off)
  const squash = new THREE.Group()
  off.add(squash)
  const torso = new THREE.Group()
  torso.position.y = BASE
  squash.add(torso)

  const rig = {
    spec,
    root,
    spin,
    squash,
    torso,
    legs: [],
    arms: [],
    springs: [],
    props: [],
    jets: [],
    rollers: [],
    balls: [],
    w,
    h,
    d,
    top: BASE + h,
  }

  // Body shell, belt, and visor.
  add(torso, RB(w, h, d, r, 5), "plastic", body, 0, h / 2, 0)

  if (spec.belt !== false) {
    add(torso, RB(w + 0.035, 0.1, d + 0.035, Math.min(r, 0.05)), "metal", COL.metal, 0, 0.12, 0)
    add(torso, RB(0.2, 0.15, 0.08, 0.035), "metal", COL.darkm, 0, 0.12, d / 2 + 0.005)
  }

  const [vw, vh] = spec.visor || [Math.min(0.8, w * 0.8), Math.min(0.5, h * 0.56)]
  const vy = spec.vy ?? h - 0.08 - vh / 2 - Math.max(0, h - 0.92) * 0.15
  add(
    torso,
    RB(vw, vh, 0.16, Math.min(0.075, r * 0.6 + 0.03), 4),
    "visor",
    COL.visor,
    0,
    vy,
    d / 2 - 0.06,
  )

  if (spec.panels !== false) {
    for (const sx of [-1, 1]) {
      const ph = Math.min(0.46, h * 0.5)
      add(
        torso,
        RB(0.06, ph, d * 0.58, 0.03),
        "plastic",
        trim,
        sx * (w / 2 - 0.01),
        vy - 0.04,
        -0.02,
      )

      for (const [py, pz] of [
        [-1, -1],
        [-1, 1],
        [1, -1],
        [1, 1],
      ]) {
        add(
          torso,
          CYL(0.02, 0.02, 0.02, 10).rotateZ(Math.PI / 2),
          "metal",
          COL.metal,
          sx * (w / 2 + 0.025),
          vy - 0.04 + py * (ph / 2 - 0.06),
          pz * d * 0.23,
        )
      }
    }
  }

  for (const px of [-0.18, 0, 0.18]) {
    add(torso, RB(0.1, 0.02, 0.03, 0.01, 1), "metal", COL.darkm, px, h - 0.12, -d / 2)
  }

  // Eyes: one shader plane mounted on the visor front.
  const eyeMat = makeEyeMat(spec, [vw - 0.06, vh - 0.06], clip)
  const ep = new THREE.Mesh(new THREE.PlaneGeometry(vw - 0.06, vh - 0.06), eyeMat)
  ep.position.set(0, vy, d / 2 + 0.0225)
  ep.renderOrder = 2
  torso.add(ep)
  rig.eyeMat = eyeMat
  rig.vy = vy

  // Arms (right arm may hold a tool).
  const ay = spec.armY ?? Math.min(h * 0.674, h - 0.3)
  const as = spec.armS ?? (h < 0.8 ? 0.82 : 1)
  rig.arms = [-1, 1].map((sx) => {
    const g = new THREE.Group()
    g.position.set(sx * (w / 2 + 0.03), ay, 0)
    g.scale.setScalar(as)
    torso.add(g)
    add(g, new THREE.SphereGeometry(0.075, 16, 12), "metal", COL.darkm)
    add(g, RB(0.13, 0.26, 0.15, 0.05), "plastic", limb, sx * 0.03, -0.16, 0)

    if (sx > 0 && spec.parts.includes("wrench")) {
      add(g, RB(0.15, 0.1, 0.16, 0.04), "metal", COL.darkm, 0.03, -0.31, 0)
      add(g, RB(0.055, 0.2, 0.04, 0.018), "metal", COL.metal, 0.03, -0.44, 0)
      add(
        g,
        new THREE.TorusGeometry(0.06, 0.024, 8, 24, Math.PI * 1.45).rotateZ(Math.PI * 1.27),
        "metal",
        COL.metal,
        0.03,
        -0.58,
        0,
      )
    } else {
      add(g, RB(0.16, 0.13, 0.17, 0.055), "metal", COL.metal, sx * 0.03, -0.33, 0)
    }

    return g
  })

  BASES[spec.base || "legs"]({ rig, add, w, h, d, trim, limb, acc, spec })

  for (const p of spec.parts) {
    PART[p]?.({ rig, add, torso, w, h, d, r, vy, vw, vh, body, trim, acc, acc2, spec })
  }

  mergeStatic(root)

  return rig
}

// ---------- bases: what the body stands on ----------
const BASES = {
  legs({ rig, add, w, limb }) {
    rig.legs = [-1, 1].map((sx) => {
      const g = new THREE.Group()
      g.position.set(sx * Math.min(0.22, w * 0.24), 0.3, 0)
      rig.squash.add(g)
      add(g, RB(0.2, 0.2, 0.22, 0.06), "plastic", shade(limb, 0.95), 0, -0.11, 0)
      add(g, RB(0.27, 0.1, 0.34, 0.045), "metal", COL.metal, 0, -0.25, 0.04)
      add(g, CYL(0.065, 0.065, 0.16, 16).rotateZ(Math.PI / 2), "metal", COL.darkm)

      return g
    })
  },
  wheels({ rig, add, w, trim }) {
    for (const sx of [-1, 1]) {
      const g = new THREE.Group()
      g.position.set(sx * (w / 2 + 0.05), 0.2, 0)
      rig.squash.add(g)
      add(g, CYL(0.2, 0.2, 0.13, 28).rotateZ(Math.PI / 2), "rubber", COL.rubber)
      add(g, CYL(0.115, 0.115, 0.02, 24).rotateZ(Math.PI / 2), "plastic", trim, sx * 0.07, 0, 0)

      for (let k = 0; k < 3; k++) {
        add(
          g,
          RB(0.02, 0.17, 0.035, 0.008, 1).rotateX((k / 3) * Math.PI),
          "metal",
          COL.metal,
          sx * 0.082,
          0,
          0,
        )
      }

      rig.rollers.push({ g, r: 0.2 })
    }

    add(
      rig.squash,
      CYL(0.04, 0.04, w + 0.06, 12).rotateZ(Math.PI / 2),
      "metal",
      COL.darkm,
      0,
      0.2,
      0,
    )
  },
  treads({ rig, add, w, d }) {
    for (const sx of [-1, 1]) {
      const x = sx * (w / 2 - 0.13)
      add(rig.squash, RB(0.25, 0.3, d + 0.14, 0.13, 4), "rubber", COL.rubber, x, 0.15, 0)

      for (const z of [-1, 0, 1]) {
        const g = new THREE.Group()
        g.position.set(x + sx * 0.128, 0.15, z * (d / 2 - 0.08))
        rig.squash.add(g)
        add(g, CYL(0.085, 0.085, 0.02, 16).rotateZ(Math.PI / 2), "metal", COL.metal)
        add(g, RB(0.01, 0.12, 0.025, 0.004, 1), "metal", COL.darkm, sx * 0.012, 0, 0)
        rig.rollers.push({ g, r: 0.085 })
      }
    }
  },
  ball({ rig, add, trim }) {
    const g = new THREE.Group()
    g.position.y = 0.22
    rig.squash.add(g)
    add(g, new THREE.SphereGeometry(0.22, 28, 18), "plastic", COL.darkm)
    add(g, new THREE.TorusGeometry(0.222, 0.018, 8, 40), "plastic", trim)
    add(g, new THREE.TorusGeometry(0.222, 0.018, 8, 40).rotateY(Math.PI / 2), "plastic", trim)
    add(
      rig.squash,
      new THREE.TorusGeometry(0.2, 0.045, 10, 36).rotateX(Math.PI / 2),
      "metal",
      COL.metal,
      0,
      0.31,
      0,
    )
    rig.balls.push({ g, r: 0.22 })
  },
  jet({ rig, add, spec }) {
    add(rig.squash, CYL(0.15, 0.21, 0.13, 24), "metal", COL.metal, 0, 0.245, 0)
    add(rig.squash, CYL(0.11, 0.11, 0.02, 20), "visor", COL.visor, 0, 0.175, 0)
    const g = new THREE.Group()
    g.position.y = 0.17
    rig.squash.add(g)
    add(
      g,
      new THREE.SphereGeometry(0.115, 18, 10, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2).scale(
        1,
        1.5,
        1,
      ),
      "flame",
      spec.flame || "#7cd7ff",
    )
    add(
      g,
      new THREE.SphereGeometry(0.06, 14, 8, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2).scale(
        1,
        1.4,
        1,
      ),
      "flame",
      "#ffffff",
    )
    rig.jets.push(g)
  },
}

// ---------- parts: tops, faces, and accessories ----------
const springy = (rig, g, k, x = 0, z = 0) => rig.springs.push({ g, k, base: [x, 0, z] })

const PART = {
  ears({ rig, add, torso, w, h, body }) {
    for (const sx of [-1, 1]) {
      const g = new THREE.Group()
      g.position.set(sx * 0.27 * w, h - 0.02, 0)
      torso.add(g)
      add(g, new THREE.CapsuleGeometry(0.075, 0.13, 6, 16), "plastic", body, 0, 0.12, 0)
      springy(rig, g, 0.8, 0, -sx * 0.08)
    }

    rig.top = BASE + h + 0.28
  },
  antenna({ rig, add, torso, h, spec }) {
    const a = new THREE.Group()
    a.position.set(0, h, 0)
    torso.add(a)
    add(a, CYL(0.06, 0.07, 0.05, 20), "metal", COL.darkm, 0, 0.02, 0)
    add(a, CYL(0.016, 0.016, 0.28, 10), "metal", COL.metal, 0, 0.17, 0)
    add(a, new THREE.SphereGeometry(0.055, 18, 12), "led", spec.tip || "#7ff7ff", 0, 0.32, 0)
    springy(rig, a, 1.3)
    rig.top = BASE + h + 0.38
  },
  antenna2({ rig, add, torso, w, h, spec }) {
    for (const sx of [-1, 1]) {
      const a = new THREE.Group()
      a.position.set(sx * 0.22 * w, h, 0)
      torso.add(a)
      add(a, CYL(0.05, 0.06, 0.05, 18), "metal", COL.darkm, 0, 0.02, 0)
      add(a, CYL(0.014, 0.014, 0.34, 8), "metal", COL.metal, 0, 0.2, 0)
      add(a, new THREE.SphereGeometry(0.05, 16, 10), "led", spec.tip || COL.yellow, 0, 0.38, 0)
      springy(rig, a, 1.4, 0, -sx * 0.22)
    }

    rig.top = BASE + h + 0.42
  },
  beacon({ rig, add, torso, w, h, spec }) {
    const a = new THREE.Group()
    a.position.set(0.26 * w, h, -0.1)
    torso.add(a)
    add(a, CYL(0.07, 0.08, 0.05, 18), "metal", COL.darkm, 0, 0.02, 0)
    add(a, CYL(0.018, 0.018, 0.1, 8), "metal", COL.metal, 0, 0.09, 0)
    add(a, CYL(0.06, 0.07, 0.09, 18), "led", spec.tip || COL.orange, 0, 0.17, 0)
    add(a, CYL(0.075, 0.075, 0.02, 18), "metal", COL.darkm, 0, 0.225, 0)
    springy(rig, a, 0.7)
    rig.top = BASE + h + 0.24
  },
  nose({ add, torso, d, vy, vh }) {
    add(
      torso,
      RB(0.17, 0.12, 0.12, 0.035),
      "plastic",
      COL.orange,
      0,
      vy - vh / 2 + 0.15,
      d / 2 + 0.06,
    )
  },
  glasses({ rig, add, torso, d, vy, spec }) {
    const gap = spec.eyes.gap ?? 0.16
    const gl = new THREE.Group()
    gl.position.set(0, vy + 0.025, d / 2 + 0.04)
    torso.add(gl)

    for (const sx of [-1, 1]) {
      add(gl, new THREE.TorusGeometry(0.135, 0.022, 12, 40), "plastic", COL.orange, sx * gap, 0, 0)
      add(
        gl,
        RB(0.24, 0.035, 0.035, 0.015, 1),
        "plastic",
        COL.orange,
        sx * (gap + 0.24),
        0.02,
        -0.02,
      )
      add(
        gl,
        RB(0.035, 0.035, 0.26, 0.015, 1),
        "plastic",
        COL.orange,
        sx * (gap + 0.355),
        0.02,
        -0.13,
      )
    }

    add(gl, CYL(0.016, 0.016, 0.07, 8).rotateZ(Math.PI / 2), "plastic", COL.orange, 0, 0.03, 0)
    rig.glasses = gl
    rig.glassY = gl.position.y
  },
  crown({ rig, add, torso, w, h }) {
    const cr = new THREE.Group()
    cr.position.set(0.3 * w, h, -0.08)
    cr.rotation.z = -0.22
    torso.add(cr)
    const crown = new THREE.Group()
    cr.add(crown)
    add(crown, CYL(0.12, 0.11, 0.08, 24), "metal", COL.gold, 0, 0.04, 0)

    for (let k = 0; k < 5; k++) {
      const a = (k / 5) * Math.PI * 2
      add(
        crown,
        new THREE.ConeGeometry(0.035, 0.08, 10),
        "metal",
        COL.gold,
        Math.cos(a) * 0.1,
        0.12,
        Math.sin(a) * 0.1,
      )
    }

    rig.crown = cr
    rig.crownInner = crown
    rig.top = BASE + h + 0.16
  },
  prop({ rig, add, torso, h, acc }) {
    const a = new THREE.Group()
    a.position.set(0, h, 0)
    torso.add(a)
    add(a, CYL(0.06, 0.07, 0.05, 18), "metal", COL.darkm, 0, 0.02, 0)
    add(a, CYL(0.02, 0.02, 0.16, 8), "metal", COL.metal, 0, 0.12, 0)
    const b = new THREE.Group()
    b.position.y = 0.2
    a.add(b)
    add(b, new THREE.SphereGeometry(0.05, 14, 10), "plastic", acc)

    for (const sx of [-1, 1]) {
      add(b, RB(0.36, 0.026, 0.13, 0.012, 1).rotateX(sx * 0.3), "plastic", acc, sx * 0.2, 0, 0)
    }

    springy(rig, a, 0.7)
    rig.props.push(b)
    rig.top = BASE + h + 0.25
  },
  dome({ rig, add, torso, w, h, acc }) {
    const R = 0.3 * w
    add(torso, CYL(R + 0.03, R + 0.05, 0.06, 32), "metal", COL.metal, 0, h + 0.01, 0)
    add(
      torso,
      new THREE.SphereGeometry(R, 32, 14, 0, Math.PI * 2, 0, Math.PI / 2),
      "glass",
      "#dff6ff",
      0,
      h + 0.04,
      0,
    )
    add(torso, CYL(0.02, 0.03, 0.1, 8), "metal", COL.darkm, 0, h + 0.09, 0)
    add(torso, new THREE.SphereGeometry(0.075, 18, 12), "led", acc, 0, h + 0.17, 0)
    rig.top = BASE + h + R + 0.04
  },
  cap({ rig, add, torso, w, h, d, acc }) {
    const g = new THREE.Group()
    g.position.set(0, h - 0.04, 0)
    g.rotation.set(-0.05, 0, -0.07)
    torso.add(g)
    add(
      g,
      new THREE.SphereGeometry(w * 0.47, 28, 12, 0, Math.PI * 2, 0, Math.PI / 2).scale(
        1,
        0.5,
        (d * 0.98) / (w * 0.94),
      ),
      "plastic",
      acc,
    )
    add(g, RB(w * 0.66, 0.035, 0.34, 0.016, 2), "plastic", shade(acc, 0.9), 0, 0.02, d / 2 + 0.1)
    add(g, new THREE.SphereGeometry(0.04, 12, 8), "plastic", shade(acc, 0.9), 0, w * 0.235, 0)
    rig.top = BASE + h + w * 0.2
  },
  backpack({ add, torso, w, h, d, acc2 }) {
    add(torso, RB(w * 0.72, h * 0.6, 0.24, 0.08, 3), "plastic", acc2, 0, h * 0.46, -d / 2 - 0.1)
    add(
      torso,
      RB(w * 0.74, 0.17, 0.26, 0.06, 2),
      "plastic",
      shade(acc2, 0.85),
      0,
      h * 0.7,
      -d / 2 - 0.1,
    )
    add(
      torso,
      RB(w * 0.42, h * 0.2, 0.06, 0.03, 2),
      "plastic",
      shade(acc2, 0.9),
      0,
      h * 0.32,
      -d / 2 - 0.23,
    )
    add(
      torso,
      new THREE.TorusGeometry(0.07, 0.018, 8, 20, Math.PI),
      "metal",
      COL.darkm,
      0,
      h * 0.76 + 0.05,
      -d / 2 - 0.1,
    )
  },
  headphones({ rig, add, torso, w, h, vy, acc, acc2 }) {
    const R = w / 2 + 0.075
    const sy = (h + 0.07 - vy) / R
    add(
      torso,
      new THREE.TorusGeometry(R, 0.035, 10, 40, Math.PI).scale(1, sy, 1),
      "plastic",
      acc,
      0,
      vy,
      0,
    )

    for (const sx of [-1, 1]) {
      add(
        torso,
        CYL(0.19, 0.19, 0.13, 32).rotateZ(Math.PI / 2),
        "plastic",
        acc,
        sx * (w / 2 + 0.07),
        vy,
        0,
      )
      add(
        torso,
        CYL(0.13, 0.13, 0.03, 28).rotateZ(Math.PI / 2),
        "plastic",
        acc2,
        sx * (w / 2 + 0.145),
        vy,
        0,
      )
    }

    rig.top = BASE + h + 0.1
  },
  scarf({ rig, add, torso, w, d, vy, vh, acc, acc2 }) {
    const y = vy - vh / 2 - 0.1
    add(torso, RB(w + 0.09, 0.15, d + 0.09, 0.07, 3), "plastic", acc, 0, y, 0)
    add(torso, RB(w + 0.095, 0.035, d + 0.095, 0.017, 2), "plastic", acc2, 0, y, 0)
    const g = new THREE.Group()
    g.position.set(w * 0.26, y - 0.02, d / 2 + 0.065)
    g.rotation.z = 0.1
    torso.add(g)
    add(g, RB(0.16, 0.3, 0.05, 0.024, 2), "plastic", acc, 0, -0.14, 0)

    for (const yy of [-0.1, -0.22]) {
      add(g, RB(0.165, 0.035, 0.055, 0.015, 1), "plastic", acc2, 0, yy, 0)
    }

    for (let k = 0; k < 4; k++) {
      add(g, RB(0.025, 0.06, 0.025, 0.01, 1), "plastic", acc, -0.06 + k * 0.04, -0.31, 0)
    }

    springy(rig, g, -1.2, 0, 0.1)
  },
  bowtie({ add, torso, d, vy, vh, acc }) {
    const y = vy - vh / 2 - 0.11
    const z = d / 2 + 0.035
    add(torso, RB(0.08, 0.08, 0.06, 0.025, 2), "plastic", shade(acc, 0.9), 0, y, z)

    for (const sx of [-1, 1]) {
      add(
        torso,
        new THREE.ConeGeometry(0.085, 0.15, 4)
          .rotateY(Math.PI / 4)
          .scale(1, 1, 0.45)
          .rotateZ((sx * Math.PI) / 2),
        "plastic",
        acc,
        sx * 0.095,
        y,
        z,
      )
    }
  },
  wrench() {
    // Built with the right arm.
  },
  catEars({ rig, add, torso, w, h, body, acc }) {
    for (const sx of [-1, 1]) {
      const g = new THREE.Group()
      g.position.set(sx * 0.3 * w, h - 0.03, 0)
      g.rotation.z = -sx * 0.22
      torso.add(g)
      add(
        g,
        new THREE.ConeGeometry(0.15, 0.26, 4).rotateY(Math.PI / 4).scale(1, 1, 0.55),
        "plastic",
        body,
        0,
        0.13,
        0,
      )
      add(
        g,
        new THREE.ConeGeometry(0.085, 0.16, 4).rotateY(Math.PI / 4).scale(1, 1, 0.3),
        "plastic",
        acc,
        0,
        0.1,
        0.045,
      )
      springy(rig, g, 0.5, 0, -sx * 0.22)
    }

    rig.top = BASE + h + 0.24
  },
  periscope({ rig, add, torso, w, h, acc }) {
    const g = new THREE.Group()
    g.position.set(0.24 * w, h, -0.08)
    torso.add(g)
    add(g, CYL(0.075, 0.085, 0.06, 18), "metal", COL.darkm, 0, 0.02, 0)
    add(g, CYL(0.055, 0.055, 0.36, 18), "plastic", acc, 0, 0.2, 0)
    add(g, new THREE.SphereGeometry(0.068, 18, 12), "plastic", acc, 0, 0.38, 0)
    add(g, CYL(0.06, 0.06, 0.2, 18).rotateX(Math.PI / 2), "plastic", acc, 0, 0.38, 0.1)
    add(g, CYL(0.05, 0.05, 0.02, 18).rotateX(Math.PI / 2), "visor", COL.visor, 0, 0.38, 0.205)
    add(g, new THREE.TorusGeometry(0.05, 0.01, 6, 20), "led", "#8af6ff", 0, 0.38, 0.21)
    springy(rig, g, 0.9)
    rig.scope = g
    rig.top = BASE + h + 0.45
  },
  goggles({ rig, add, torso, w, h, d, acc, acc2 }) {
    const y = h - 0.06
    add(torso, RB(w + 0.03, 0.075, d + 0.03, 0.035, 2), "plastic", acc, 0, y, 0)

    for (const sx of [-1, 1]) {
      add(
        torso,
        CYL(0.105, 0.105, 0.07, 24).rotateX(Math.PI / 2),
        "metal",
        COL.metal,
        sx * 0.19,
        y + 0.01,
        d / 2 + 0.035,
      )
      add(
        torso,
        CYL(0.08, 0.08, 0.02, 24).rotateX(Math.PI / 2),
        "visor",
        shade(acc2, 0.55),
        sx * 0.19,
        y + 0.01,
        d / 2 + 0.07,
      )
    }

    rig.top = BASE + h + 0.03
  },
  lure({ rig, add, torso, h, acc }) {
    const g = new THREE.Group()
    g.position.set(0, h, -0.12)
    torso.add(g)
    add(g, CYL(0.06, 0.07, 0.05, 18), "metal", COL.darkm, 0, 0.02, 0)

    const curve = new THREE.CatmullRomCurve3(
      [
        [0, 0, 0],
        [0, 0.22, 0],
        [0, 0.42, 0.14],
        [0, 0.42, 0.38],
        [0, 0.34, 0.5],
      ].map((p) => new THREE.Vector3(...p)),
    )

    add(g, new THREE.TubeGeometry(curve, 24, 0.018, 8), "metal", COL.metal)
    add(g, new THREE.SphereGeometry(0.075, 20, 14), "led", acc, 0, 0.27, 0.52)
    add(g, CYL(0.05, 0.06, 0.04, 16), "metal", COL.darkm, 0, 0.33, 0.51)
    springy(rig, g, 1.6)
    rig.top = BASE + h + 0.46
  },
}

// Merge static meshes under each group by material to keep draw calls low.
function mergeStatic(root) {
  const groups = []
  root.traverse((o) => {
    if (!o.isMesh) groups.push(o)
  })

  for (const g of groups) {
    const byMat = new Map()

    for (const c of g.children) {
      if (c.isMesh && !(c.material instanceof THREE.ShaderMaterial)) {
        const list = byMat.get(c.material) || []

        if (!byMat.has(c.material)) byMat.set(c.material, list)
        list.push(c)
      }
    }

    for (const [mat, list] of byMat) {
      if (list.length < 2) continue

      const geos = list.map((m) => {
        m.updateMatrix()
        const gg = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone()
        gg.applyMatrix4(m.matrix)

        return gg
      })

      const merged = new THREE.Mesh(BufferGeometryUtils.mergeGeometries(geos), mat)

      for (const m of list) {
        g.remove(m)
        m.geometry.dispose()
      }

      g.add(merged)
    }
  }
}

// ---------- LED eyes: one shader for every style and expression ----------
const STYLE = {
  pill: 0,
  dot: 1,
  bar: 2,
  arc: 3,
  crescent: 4,
  heart: 5,
  square: 6,
  ring: 7,
  iris: 8,
}

function makeEyeMat(spec, plane, clip) {
  const e = spec.eyes || {}

  return new THREE.ShaderMaterial({
    uniforms: {
      uCol: { value: new THREE.Color(spec.eye) },
      uOpen: { value: 1 },
      uHappy: { value: 0 },
      uSurp: { value: 0 },
      uLook: { value: new THREE.Vector2() },
      uI: { value: 1 },
      uBlush: { value: spec.blush ? 1 : 0 },
      uBig: { value: 1 },
      uStyle: { value: STYLE[e.style || "pill"] },
      uN: { value: e.n || 2 },
      uGap: { value: e.gap ?? 0.16 },
      uSize: { value: e.size ?? 1 },
      uTilt: { value: e.tilt ?? 0 },
      uPlane: { value: new THREE.Vector2(...plane) },
      uClip: { value: clip ? 1 : 0 },
    },
    vertexShader: `varying vec2 vUv; varying float vZ;
      void main(){ vUv = uv; vec4 w = modelMatrix*vec4(position,1.0); vZ = w.z; gl_Position = projectionMatrix*viewMatrix*w; }`,
    fragmentShader: `uniform vec3 uCol; uniform float uOpen, uHappy, uSurp, uI, uBlush, uBig, uStyle, uN, uGap, uSize, uTilt, uClip; uniform vec2 uLook, uPlane; varying vec2 vUv; varying float vZ;
      float rbox(vec2 p, vec2 b, float r){ vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
      float dot2(vec2 v){ return dot(v, v); }
      float heart(vec2 q){
        float s = 0.15; vec2 p = vec2(abs(q.x), q.y + 0.07) / s;
        float d = p.y + p.x > 1.0 ? sqrt(dot2(p - vec2(0.25, 0.75))) - sqrt(2.0) / 4.0
          : sqrt(min(dot2(p - vec2(0.0, 1.0)), dot2(p - 0.5 * max(p.x + p.y, 0.0)))) * sign(p.x - p.y);
        return d * s;
      }
      float shape(vec2 q, float side){
        float s = uStyle;
        if (s < 0.5) return rbox(q, vec2(0.07, 0.074), 0.05);
        if (s < 1.5) return length(q) - 0.064;
        if (s < 2.5) { float a = -uTilt * side; q = mat2(cos(a), -sin(a), sin(a), cos(a)) * q; return rbox(q, vec2(0.088, 0.03), 0.03); }
        if (s < 3.5) { vec2 a = q - vec2(0.0, -0.045); return max(abs(length(a) - 0.075) - 0.024, -a.y + 0.004); }
        if (s < 4.5) return max(length(q) - 0.072, -(length(q - vec2(0.0, 0.04)) - 0.07));
        if (s < 5.5) return heart(q);
        if (s < 6.5) return rbox(q, vec2(0.062, 0.062), 0.008);
        if (s < 7.5) return abs(length(q) - 0.058) - 0.02;
        return min(abs(length(q) - 0.064) - 0.014, length(q) - 0.026);
      }
      float eye(vec2 q, float side){
        q /= uBig * uSize;
        float o = mix(0.16, 1.0, uOpen);
        float dN = shape(vec2(q.x, q.y / o), side) * o;
        vec2 a = q - vec2(0.0, -0.035); float dH = max(abs(length(a) - 0.068) - 0.021, -a.y + 0.004);
        float dS = abs(length(q) - 0.072) - 0.024;
        float d = mix(dN, dH, uHappy); d = mix(d, dS, uSurp); return d * uBig * uSize;
      }
      void main(){
        if (uClip > 0.5 && vZ < 0.0) discard;
        vec2 p = (vUv - 0.5) * uPlane; vec2 lk = uLook * vec2(0.06, 0.045);
        vec2 c = p - vec2(0.0, 0.02) - lk;
        float d = uN < 1.5 ? eye(c, 1.0) : min(eye(c + vec2(uGap, 0.0), -1.0), eye(c - vec2(uGap, 0.0), 1.0));
        float aa = fwidth(d) * 1.1;
        float m = 1.0 - smoothstep(-aa, aa, d);
        float glow = exp(-max(d, 0.0) * 60.0);
        float scan = 0.82 + 0.18 * sin(vUv.y * 260.0);
        vec3 col = uCol * (m * scan * 2.1 + glow * 0.2);
        vec2 bp = vec2(abs(p.x) - uGap - 0.09, p.y + 0.1);
        col += vec3(1.0, 0.35, 0.6) * exp(-dot(bp*vec2(1.0,1.8), bp*vec2(1.0,1.8)) * 500.0) * 0.9 * uBlush;
        float edge = 1.0 - smoothstep(0.0, 0.03, -rbox(p, uPlane * 0.5, 0.07));
        col += uCol * 0.02 * (1.0 - edge);
        gl_FragColor = vec4(col * uI, 0.0);
      }`,
    transparent: true,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneFactor,
    depthWrite: false,
  })
}

// ---------- poses and springs ----------
export const P0 = () => ({
  x: 0,
  y: 0,
  z: 0,
  yaw: 0,
  pitch: 0,
  roll: 0,
  spin: 0,
  sq: 1,
  aLz: 0.12,
  aRz: 0.12,
  aLx: 0,
  aRx: 0,
  legL: 0,
  legR: 0,
  open: 1,
  happy: 0,
  surp: 0,
  lx: 0,
  ly: 0,
  big: 1,
  vis: 1,
  glass: 0,
  crownUp: 0,
  travel: 0,
  thrust: 1,
})

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x))

export function springState(p) {
  return {
    p,
    pos: new THREE.Vector3(p.x, p.y, p.z),
    vel: new THREE.Vector3(),
    rot: p.roll + p.spin,
    rv: 0,
    yaw: p.yaw,
    yv: 0,
    ax: 0,
    avx: 0,
    az: 0,
    avz: 0,
    aLz: p.aLz,
    vLz: 0,
    aRz: p.aRz,
    vRz: 0,
    aLx: p.aLx,
    vLx: 0,
    aRx: p.aRx,
    vRx: 0,
  }
}

// Fixed-step secondary motion: antennas, ears, tops, and arms lag behind body acceleration.
export function springStep(s, p, d, scale) {
  const pos = new THREE.Vector3(p.x, p.y, p.z)
  const vel = pos.clone().sub(s.pos).divideScalar(d)
  const acc = vel.clone().sub(s.vel).divideScalar(d)

  if (!p.vis) acc.set(0, 0, 0)
  const rot = p.roll + p.spin
  const rv = (rot - s.rot) / d
  const ra = (rv - s.rv) / d
  const yv = (p.yaw - s.yaw) / d
  const ya = (yv - s.yv) / d
  s.pos = pos
  s.vel = vel
  s.rot = rot
  s.rv = rv
  s.yaw = p.yaw
  s.yv = yv
  s.p = p
  const cy = Math.cos(p.yaw)
  const sy = Math.sin(p.yaw)
  const alx = cy * acc.x - sy * acc.z
  const alz = sy * acc.x + cy * acc.z
  const g = 0.9 / scale
  s.avz += (-130 * s.az - 4 * s.avz + g * alx * 0.5 - ra * 0.7 - ya * 0.12) * d
  s.avx += (-130 * s.ax - 4 * s.avx - g * alz * 0.5 + acc.y * 0.12) * d
  s.az = clamp(s.az + s.avz * d, -1.1, 1.1)
  s.ax = clamp(s.ax + s.avx * d, -1.1, 1.1)

  const arm = (k, v, target, drive) => {
    s[v] += (95 * (target - s[k]) - 10 * s[v] + drive) * d
    s[k] += s[v] * d
  }

  arm("aLz", "vLz", p.aLz, g * alx * 0.25 + acc.y * 0.05 - ra * 0.4)
  arm("aRz", "vRz", p.aRz, -g * alx * 0.25 + acc.y * 0.05 + ra * 0.4)
  arm("aLx", "vLx", p.aLx, g * alz * 0.25)
  arm("aRx", "vRx", p.aRx, g * alz * 0.25)
}

export function applyRig(r, p, s, time) {
  r.root.visible = Boolean(p.vis)
  r.root.position.set(p.x, p.y, p.z)
  r.root.rotation.set(p.pitch, p.yaw, p.roll, "YXZ")
  r.spin.rotation.z = p.spin
  const sq = Math.max(p.sq, 0.3)
  const side = 1 / Math.sqrt(sq)
  r.squash.scale.set(side, sq, side)
  r.arms[0].rotation.set(s.aLx, 0, -s.aLz)
  r.arms[1].rotation.set(s.aRx, 0, s.aRz)

  if (r.legs.length) {
    r.legs[0].rotation.x = p.legL
    r.legs[1].rotation.x = p.legR
  }

  const u = r.eyeMat.uniforms
  u.uOpen.value = clamp(p.open)
  u.uHappy.value = clamp(p.happy)
  u.uSurp.value = clamp(p.surp) * (1 - clamp(p.happy))
  u.uLook.value.set(p.lx, p.ly)
  u.uBig.value = p.big

  for (const sp of r.springs) {
    sp.g.rotation.set(sp.base[0] + s.ax * sp.k, sp.base[1], sp.base[2] + s.az * sp.k)
  }

  if (r.glasses) {
    r.glasses.rotation.z = p.glass
    r.glasses.position.y = r.glassY - Math.abs(p.glass) * 0.08
  }

  if (r.crown) {
    r.crown.rotation.set(s.ax * 0.6, 0, -0.22 + s.az * 0.7 - p.crownUp * 2.5)
    r.crownInner.position.y = p.crownUp
  }

  for (const b of r.props) b.rotation.y = time * 26

  for (const j of r.jets) {
    const f = 1 + 0.18 * Math.sin(time * 53) + 0.1 * Math.sin(time * 31 + 1)
    j.scale.set(1, f * p.thrust, 1)
  }

  for (const w of r.rollers) w.g.rotation.x = p.travel / w.r

  for (const b of r.balls) b.g.rotation.set(p.travel / b.r, 0, -p.x / b.r)
}
