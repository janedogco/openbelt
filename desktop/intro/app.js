import * as THREE from "./vendor/three.module.min.js"
import { botByN, buildBot, BASE, P0, springState, springStep, applyRig } from "./bots.js"

const { RoomEnvironment, EffectComposer, RenderPass, UnrealBloomPass, OutputPass, ShaderPass } =
  THREE

// Four hero characters by catalog number (see BOTS in bots.js).
// Slots: 0 hops in, 1 peeks through the portal, 2 tumbles in and takes the bonk, 3 flies in and stalls.
const HEROES = [1, 2, 3, 6]

const FILM_W = 1440

const FILM_H = 900

const BASE_ASPECT = FILM_W / FILM_H

const MAX_BACKING_W = 2880

const MAX_BACKING_H = 1800

const Q = new URLSearchParams(location.search)

const CAPTURE = Q.has("capture")

const DPR = Math.min(Number(Q.get("dpr")) || window.devicePixelRatio || 1, 2)

const FILE = {
  drone: "audio/drone.mp3",
  riser: "audio/riser.mp3",
  impact: "audio/impact.mp3",
  pop: "audio/pop.mp3",
  clasp: "audio/clasp.mp3",
  fly: "film/fly.mp4",
  eyes: "film/hold-eyes.webp",
}

// ---------- timeline (seconds from start) ----------
const T = {
  spark: 0.08,
  dip: 0.26,
  bloom: 0.4,
  pinkGo: 0.62,
  pinkLand: 0.98,
  whiteNose: 0.86,
  whiteGo: 1.1,
  whiteLand: 1.38,
  vioGo: 1.18,
  vioBounce: 1.48,
  vioLand: 1.68,
  vioFix: 1.8,
  zipGo: 1.6,
  zipArrive: 2.02,
  drift: 2.28,
  stall: 2.58,
  drop: 2.7,
  bonk: 2.85,
  zipLand: 3.08,
  restart: 3.18,
  zipUp: 3.4,
  turn: 3.42,
  look: 3.56,
  crouch: 3.76,
  leap: 4.04,
  swap: 4.42,
  logo: 5.38,
  line: 5.66,
  btn: 5.86,
  ready: 6.35,
  end: 7.2,
}

// ---------- named easings ----------
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x))

const lerp = (a, b, t) => a + (b - a) * t

const seg = (t, a, b) => clamp((t - a) / (b - a))

const EASE = {
  linear: (t) => t,
  inQuad: (t) => t * t,
  outQuad: (t) => 1 - (1 - t) * (1 - t),
  inOutQuad: (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),
  inCubic: (t) => t * t * t,
  outCubic: (t) => 1 - Math.pow(1 - t, 3),
  inOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  inOutSine: (t) => -(Math.cos(Math.PI * t) - 1) / 2,
  outExpo: (t) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t)),
  outBack: (t) => 1 + 2.70158 * Math.pow(t - 1, 3) + 1.70158 * Math.pow(t - 1, 2),
}

// Pose-to-pose track: K(t, [[time, value, easeName], ...]); each key's easing shapes the move into it.
function K(t, keys) {
  if (t <= keys[0][0]) return keys[0][1]

  for (let i = 1; i < keys.length; i++) {
    const [t1, v1, e = "inOutCubic"] = keys[i]

    if (t <= t1) {
      const [t0, v0] = keys[i - 1]

      return v0 + (v1 - v0) * EASE[e]((t - t0) / (t1 - t0))
    }
  }

  return keys[keys.length - 1][1]
}

// Damped ring after an impact (squash recovery).
const ring = (t, t0, amp, k = 9, w = 17) =>
  t < t0 ? 0 : amp * Math.exp(-k * (t - t0)) * Math.cos(w * (t - t0))

// Blink: close fast (60 ms), open slow (150 ms, outCubic).
function blinks(t, times) {
  let c = 0

  for (const b of times) {
    const d = t - b

    if (d > -0.06 && d < 0.2) {
      c = Math.max(
        c,
        d < 0
          ? EASE.inQuad((d + 0.06) / 0.06)
          : d < 0.03
            ? 1
            : 1 - EASE.outCubic((d - 0.03) / 0.15),
      )
    }
  }

  return 1 - c
}

const hop = (u, h) => 4 * h * u * (1 - u)

// ---------- DOM & layout ----------
const $ = (id) => document.getElementById(id)

const rootEl = $("root")

const dimEl = $("dim")

const canvas = $("gl")

const filmEl = $("film")

const flyEl = $("fly")

const eyesEl = $("eyes")

const shade = $("shade")

const flash = $("flash")

const tile = $("tile")

const line = $("line")

const go = $("go")

const ctl = $("ctl")

const soundBtn = $("sound")

const fpsEl = $("fps")

function viewMetrics() {
  const vw = Math.max(1, window.innerWidth)
  const vh = Math.max(1, window.innerHeight)
  const aspect = vw / vh
  // Cap backing buffer dimensions so high-DPI 5K displays hold 60 fps through bloom and zoom-blur.
  const renderScale = Math.min(DPR, MAX_BACKING_W / vw, MAX_BACKING_H / vh)

  return {
    vw,
    vh,
    aspect,
    renderScale,
    bw: Math.max(1, Math.round(vw * renderScale)),
    bh: Math.max(1, Math.round(vh * renderScale)),
  }
}

let metrics = viewMetrics()

let xEdgeScale = Math.max(1, metrics.aspect / BASE_ASPECT)

// ---------- renderer (transparent over the real desktop) ----------
const renderer = new THREE.WebGLRenderer({
  canvas,
  alpha: true,
  premultipliedAlpha: true,
  antialias: false,
  powerPreference: "high-performance",
  stencil: false,
})

renderer.setClearColor(0x000000, 0)

renderer.setPixelRatio(metrics.renderScale)

renderer.setSize(metrics.vw, metrics.vh, false)

renderer.toneMapping = THREE.ACESFilmicToneMapping

renderer.toneMappingExposure = 1.0

renderer.outputColorSpace = THREE.SRGBColorSpace

renderer.localClippingEnabled = true

const pmrem = new THREE.PMREMGenerator(renderer)

const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture

const msaaSamples = Number(Q.get("msaa") ?? (metrics.renderScale >= 1.5 ? 0 : 4))

const rtTarget = new THREE.WebGLRenderTarget(metrics.bw, metrics.bh, {
  type: THREE.HalfFloatType,
  samples: msaaSamples,
})

const composer = new EffectComposer(renderer, rtTarget)

composer.setPixelRatio(metrics.renderScale)

composer.setSize(metrics.vw, metrics.vh)

// ---------- scene: portal orb + four hero characters ----------
const sceneA = new THREE.Scene()

sceneA.environment = envTex

sceneA.environmentIntensity = 0.5

const camA = new THREE.PerspectiveCamera(32, metrics.aspect, 0.1, 100)

const NOISE = `
vec3 mod289(vec3 x){return x-floor(x*(1.0/289.0))*289.0;} vec4 mod289(vec4 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 permute(vec4 x){return mod289(((x*34.0)+1.0)*x);} vec4 taylorInvSqrt(vec4 r){return 1.79284291400159-0.85373472095314*r;}
float snoise(vec3 v){ const vec2 C=vec2(1.0/6.0,1.0/3.0); const vec4 D=vec4(0.0,0.5,1.0,2.0);
 vec3 i=floor(v+dot(v,C.yyy)); vec3 x0=v-i+dot(i,C.xxx); vec3 g=step(x0.yzx,x0.xyz); vec3 l=1.0-g;
 vec3 i1=min(g.xyz,l.zxy); vec3 i2=max(g.xyz,l.zxy); vec3 x1=x0-i1+C.xxx; vec3 x2=x0-i2+C.yyy; vec3 x3=x0-D.yyy;
 i=mod289(i); vec4 p=permute(permute(permute(i.z+vec4(0.0,i1.z,i2.z,1.0))+i.y+vec4(0.0,i1.y,i2.y,1.0))+i.x+vec4(0.0,i1.x,i2.x,1.0));
 float n_=0.142857142857; vec3 ns=n_*D.wyz-D.xzx; vec4 j=p-49.0*floor(p*ns.z*ns.z); vec4 x_=floor(j*ns.z); vec4 y_=floor(j-7.0*x_);
 vec4 x=x_*ns.x+ns.yyyy; vec4 y=y_*ns.x+ns.yyyy; vec4 h=1.0-abs(x)-abs(y); vec4 b0=vec4(x.xy,y.xy); vec4 b1=vec4(x.zw,y.zw);
 vec4 s0=floor(b0)*2.0+1.0; vec4 s1=floor(b1)*2.0+1.0; vec4 sh=-step(h,vec4(0.0));
 vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy; vec4 a1=b1.xzyw+s1.xzyw*sh.zzww; vec3 p0=vec3(a0.xy,h.x); vec3 p1=vec3(a0.zw,h.y); vec3 p2=vec3(a1.xy,h.z); vec3 p3=vec3(a1.zw,h.w);
 vec4 norm=taylorInvSqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3))); p0*=norm.x; p1*=norm.y; p2*=norm.z; p3*=norm.w;
 vec4 m=max(0.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.0); m=m*m;
 return 42.0*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3))); }`

// Additive RGB blending that leaves framebuffer alpha intact so transparent compositing never
// picks up opaque quads around soft glows; final alpha is lifted from post-tonemap glow intensity.
const ADDITIVE_RGB_ONLY = {
  transparent: true,
  blending: THREE.CustomBlending,
  blendSrc: THREE.OneFactor,
  blendDst: THREE.OneFactor,
  blendSrcAlpha: THREE.ZeroFactor,
  blendDstAlpha: THREE.OneFactor,
  depthWrite: false,
}

// Portal of light. Characters stand in front of it; anything behind z = 0 is clipped inside the light.
const ORB_R = 2.3

const orb = new THREE.Group()

sceneA.add(orb)

const orbMat = new THREE.ShaderMaterial({
  uniforms: { uTime: { value: 0 }, uI: { value: 0 }, uHot: { value: 0 } },
  vertexShader: `varying vec3 vN; varying vec3 vV; varying vec3 vP;
    void main(){ vP = position; vec4 mv = modelViewMatrix*vec4(position,1.0); vN = normalize(normalMatrix*normal); vV = -mv.xyz; gl_Position = projectionMatrix*mv; }`,
  fragmentShader:
    NOISE +
    `
    uniform float uTime, uI, uHot; varying vec3 vN; varying vec3 vV; varying vec3 vP;
    void main(){
      vec3 n = normalize(vN); float mu = clamp(dot(n, normalize(vV)), 0.0, 1.0); float f = 1.0 - mu;
      float nz = snoise(vP*0.9 + vec3(0.0, uTime*0.12, uTime*0.07))*0.5 + snoise(vP*2.1 - vec3(uTime*0.1))*0.25;
      vec3 deep = vec3(0.012, 0.016, 0.36), blue = vec3(0.045, 0.07, 0.95), lav = vec3(0.85, 0.78, 1.0), pink = vec3(1.0, 0.55, 0.72);
      float up = smoothstep(-0.2, 1.0, n.y) * 0.3 + smoothstep(0.1, -1.0, n.y) * 0.22;
      vec3 c = mix(deep, blue, clamp(smoothstep(0.05, 0.75, f) + up + nz*0.18, 0.0, 1.0));
      c += blue * 0.22 * exp(-pow((n.y + 0.42) * 3.2, 2.0)) * (1.0 - f);
      c = mix(c, lav*0.75, smoothstep(0.66, 0.92, f + nz*0.03)); c = mix(c, lav*1.9, smoothstep(0.9, 0.98, f));
      c = mix(c, pink*3.0, smoothstep(0.975, 1.0, f));
      vec2 sv = normalize(n.xy + 1e-4); float ang = atan(sv.y, sv.x);
      float rays = pow(abs(snoise(vec3(cos(ang) * 7.0, sin(ang) * 7.0, uTime * 1.5))), 2.0) * (0.4 + f);
      c = mix(c, vec3(1.6, 1.5, 2.0) * (1.0 + uHot * 3.0) * (0.55 + rays * 2.2), uHot);
      float a = clamp(uI, 0.0, 1.0);
      gl_FragColor = vec4(c*max(uI, 0.0), a);
    }`,
  depthTest: false,
  depthWrite: false,
  blending: THREE.CustomBlending,
  blendSrc: THREE.OneFactor,
  blendDst: THREE.OneMinusSrcAlphaFactor,
})

const orbMesh = new THREE.Mesh(new THREE.SphereGeometry(ORB_R, 128, 96), orbMat)

orbMesh.renderOrder = -5

orb.add(orbMesh)

const haloMat = new THREE.ShaderMaterial({
  uniforms: { uI: { value: 0 } },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
  fragmentShader: `uniform float uI; varying vec2 vUv;
    void main(){ float d = length(vUv-0.5)*2.0*2.4; float o = max(d-1.0, 0.0);
      float inner = smoothstep(0.985, 1.0, d);
      vec3 c = vec3(1.0, 0.45, 0.62)*exp(-o*14.0)*1.1 + vec3(0.6, 0.3, 0.8)*exp(-o*3.5)*0.12 + vec3(0.2,0.15,0.7)*exp(-o*1.2)*0.03;
      gl_FragColor = vec4(c*inner*uI, 0.0); }`,
  ...ADDITIVE_RGB_ONLY,
  depthTest: false,
})

const halo = new THREE.Mesh(new THREE.PlaneGeometry(ORB_R * 4.8, ORB_R * 4.8), haloMat)

halo.renderOrder = -4

orb.add(halo)

const sparkMat = new THREE.ShaderMaterial({
  uniforms: { uSpark: { value: 0 } },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
  fragmentShader: `uniform float uSpark; varying vec2 vUv; void main(){ vec2 q = (vUv-0.5)*2.0; float r = length(q);
    float star = exp(-abs(q.x)*90.0)*exp(-abs(q.y)*5.0) + exp(-abs(q.y)*90.0)*exp(-abs(q.x)*5.0);
    vec3 c = vec3(0.78, 0.72, 1.0) * (exp(-r*r*2500.0)*12.0 + exp(-r*40.0)*1.4 + exp(-r*8.0)*0.12 + star*0.5);
    gl_FragColor = vec4(c*uSpark, 0.0); }`,
  ...ADDITIVE_RGB_ONLY,
  depthTest: false,
})

const spark = new THREE.Mesh(new THREE.PlaneGeometry(3, 3), sparkMat)

spark.renderOrder = -3

sceneA.add(spark)

// Lights: warm key, orb behind as a strong lavender/pink rim, cool floor bounce.
const key = new THREE.DirectionalLight(0xfff0e4, 1.7)

key.position.set(-3, 4, 7)

sceneA.add(key)

const rimL = new THREE.DirectionalLight(0xb7a4ff, 1.7)

rimL.position.set(-2.5, 2.5, -4)

sceneA.add(rimL)

const rimR = new THREE.DirectionalLight(0xff9cc8, 1.3)

rimR.position.set(3, 1.5, -4)

sceneA.add(rimR)

const fill = new THREE.DirectionalLight(0x5f6bff, 0.8)

fill.position.set(0, -4, 3)

sceneA.add(fill)

const softTex = (stops) => {
  const c = document.createElement("canvas")
  c.width = 128
  c.height = 128
  const g = c.getContext("2d")
  const r = g.createRadialGradient(64, 64, 0, 64, 64, 64)

  for (const [o, col] of stops) r.addColorStop(o, col)
  g.fillStyle = r
  g.fillRect(0, 0, 128, 128)

  return new THREE.CanvasTexture(c)
}

const shadowTex = softTex([
  [0, "rgba(0,0,20,0.95)"],
  [0.4, "rgba(0,0,25,0.5)"],
  [1, "rgba(0,0,30,0)"],
])

const poolTex = softTex([
  [0, "rgba(255,255,255,1)"],
  [0.5, "rgba(255,255,255,0.35)"],
  [1, "rgba(255,255,255,0)"],
])

// ---------- hero characters (clipped at the portal plane) ----------
const S = 0.78

const FLOOR = -0.98

const ZS = 0.8

const HX = [-1.5, -0.5, 0.5, 1.5]

const stage = new THREE.Group()

sceneA.add(stage)

const pool = new THREE.Mesh(
  new THREE.PlaneGeometry(5.8, 2.2),
  new THREE.MeshBasicMaterial({
    map: poolTex,
    color: 0x6c63ff,
    transparent: true,
    blending: THREE.CustomBlending,
    blendSrc: THREE.SrcAlphaFactor,
    blendDst: THREE.OneFactor,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneFactor,
    depthWrite: false,
    opacity: 0,
  }),
)

pool.rotation.x = -Math.PI / 2

pool.position.set(0, FLOOR, ZS)

pool.renderOrder = -3

stage.add(pool)

const heroes = HEROES.map((n) => {
  const spec = botByN(n)
  const rig = buildBot(spec, { clip: true })
  rig.sc = S * (spec.scale || 1)
  rig.root.scale.setScalar(rig.sc)
  rig.head = (BASE + rig.h) * rig.sc
  rig.flier = spec.base === "jet" || spec.parts.includes("prop")
  stage.add(rig.root)

  const sh = new THREE.Mesh(
    new THREE.PlaneGeometry(1.05, 0.62),
    new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      depthWrite: false,
      opacity: 0,
    }),
  )

  sh.rotation.x = -Math.PI / 2
  sh.renderOrder = -2
  stage.add(sh)
  rig.sh = sh

  return rig
})

const HOVER = heroes[3].flier ? 0.42 : 0

// Portal ripple where slot 1 pushes through the light.
const rippleMat = new THREE.ShaderMaterial({
  uniforms: { uI: { value: 0 }, uR: { value: 0.3 } },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
  fragmentShader: `uniform float uI, uR; varying vec2 vUv; void main(){ float r = length((vUv-0.5)*vec2(1.0,1.25))*2.0;
    float ringv = exp(-pow((r - uR)/0.05, 2.0)) + exp(-r*r*9.0)*0.25; gl_FragColor = vec4(vec3(0.85,0.8,1.0)*ringv*uI, 0.0); }`,
  ...ADDITIVE_RGB_ONLY,
})

const ripple = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 1.3), rippleMat)

ripple.position.set(HX[1], FLOOR + 0.42, 0.01)

ripple.renderOrder = -1

stage.add(ripple)

// ---------- poses: pure functions of t (seeking and spring simulation agree) ----------
const base = (i) => {
  const p = P0()
  p.x = HX[i]
  p.y = FLOOR
  p.z = ZS

  return p
}

const LEAN = (p, t) => {
  p.sq += Math.sin(t * 3.1 + p.x * 3) * 0.012
}

const zipAt = (t) => {
  const p = poseZip(t)

  return [p.x, p.y + 0.3]
}

const lookAt = (p, x, y, k = 1) => {
  p.lx = lerp(p.lx, clamp((x - p.x) * 0.9, -1.2, 1.2), k)
  p.ly = lerp(p.ly, clamp((y - (FLOOR + 0.7)) * 0.8, -0.6, 1), k)
}

function crouchLeap(p, t, i) {
  const c = K(t, [
    [T.crouch, 0],
    [T.crouch + 0.22, 1, "inOutCubic"],
    [T.leap, 1, "linear"],
  ])

  p.sq *= lerp(1, 0.64, c)
  p.pitch += 0.22 * c
  p.aLx += 0.9 * c
  p.aRx += 0.9 * c
  p.aLz += 0.25 * c
  p.aRz += 0.25 * c

  if (t > T.crouch) {
    p.happy = 0
    p.open = Math.min(p.open, lerp(1, 0.55, c))
  }

  if (t > T.leap) {
    const u = seg(t, T.leap, T.leap + 0.46)
    const e = EASE.inQuad(u)
    p.sq = K(t, [
      [T.leap, 0.64],
      [T.leap + 0.07, 1.3, "outQuad"],
      [T.leap + 0.45, 1.15],
    ])
    const y0 = p.y
    p.z = ZS + e * 10.5
    p.x = HX[i] * (1 + e * 2.6)
    p.y = y0 + hop(Math.min(u * 0.8, 1), 1.4) + e * [0.3, 1.3, 1.3, 0.3][i]
    p.pitch = lerp(0.22, -0.5, EASE.outQuad(u))
    p.aLx = lerp(0.9, -2.7, EASE.outCubic(seg(t, T.leap, T.leap + 0.18)))
    p.aRx = p.aLx
    p.aLz = 0.35
    p.aRz = 0.35
    p.happy = 1
    p.open = 1
    p.spin += [0.9, 0.3, -0.3, -0.9][i] * e
    p.thrust = 2
  }
}

function turnToCamera(p, t, i) {
  const k = K(t, [
    [T.turn + i * 0.035, 0],
    [T.turn + 0.18 + i * 0.035, 1, "inOutCubic"],
  ])

  if (k <= 0) return
  p.yaw = lerp(p.yaw, 0, k)
  p.lx = lerp(p.lx, 0, k)
  p.ly = lerp(p.ly, 0.05, k)
  p.roll = lerp(p.roll, 0, k)
  p.surp = lerp(p.surp, 0, k)
  p.happy = lerp(p.happy, 0, k)
  p.aLx = lerp(p.aLx, 0, k)
  p.aRx = lerp(p.aRx, 0, k)
  p.aLz = lerp(p.aLz, 0.12, k)
  p.aRz = lerp(p.aRz, 0.12, k)
  p.big =
    1 +
    0.18 *
      K(t, [
        [T.look, 0],
        [T.look + 0.14, 1, "outBack"],
        [T.crouch, 1, "linear"],
        [T.crouch + 0.16, 0],
      ])
  p.y += hop(seg(t, T.turn + 0.02 + i * 0.035, T.turn + 0.2 + i * 0.035), 0.04)
}

const finish = (p, t, i) => {
  turnToCamera(p, t, i)
  LEAN(p, t)
  crouchLeap(p, t, i)
  p.travel = p.x

  return p
}

// Slot 0: hops in from below the rim on a parabola, stretched along the arc.
function posePink(t) {
  const p = base(0)
  p.yaw = 0.3
  p.vis = t >= T.pinkGo ? 1 : 0

  if (t < T.pinkLand) {
    const u = seg(t, T.pinkGo, T.pinkLand)
    p.x = lerp(-3.1 * xEdgeScale, HX[0], u)
    p.y = lerp(-3.2, FLOOR, u) + hop(u, 1.6)
    p.sq = 1 + 0.25 * Math.abs(1 - 2 * u)
    p.spin = lerp(0.55, 0, EASE.outQuad(u))
    p.aLz = 1.5
    p.aRz = 1.5
    p.surp = 1
    p.legL = -0.3
    p.legR = -0.3
  } else {
    p.sq += ring(t, T.pinkLand, -0.34, 8, 17)
    p.pitch = ring(t, T.pinkLand, 0.16, 7, 14)
    p.aLz = K(t, [
      [T.pinkLand, 1.5],
      [T.pinkLand + 0.2, 0.12, "outBack"],
    ])
    p.aRz = p.aLz
    p.surp = K(t, [
      [T.pinkLand, 1],
      [T.pinkLand + 0.12, 0, "outQuad"],
    ])
    p.happy = K(t, [
      [T.pinkLand + 0.12, 0],
      [T.pinkLand + 0.24, 1, "outBack"],
      [1.5, 1, "linear"],
      [1.6, 0, "inOutQuad"],
    ])
  }

  p.lx = K(t, [
    [1.0, 0],
    [1.12, 1, "outCubic"],
    [1.4, 1.1, "linear"],
    [1.55, 1.2, "outCubic"],
  ])
  p.ly = K(t, [
    [1.2, 0],
    [1.3, 0.8, "outCubic"],
    [1.55, -0.2, "inQuad"],
    [1.7, 0.6, "outCubic"],
  ])
  p.yaw = K(t, [
    [1.0, 0.3],
    [1.3, 0.55, "inOutCubic"],
  ])

  if (t > 1.7) {
    const [zx, zy] = zipAt(t)
    lookAt(p, zx, zy, seg(t, 1.7, 1.85))
  }

  p.surp = Math.max(
    p.surp,
    K(t, [
      [T.stall, 0],
      [T.stall + 0.08, 1, "outQuad"],
      [T.zipLand, 1, "linear"],
      [T.zipLand + 0.08, 0, "inQuad"],
    ]),
  )

  if (t > T.zipLand) {
    p.happy = K(t, [
      [T.zipLand, 0],
      [T.zipLand + 0.1, 1, "outBack"],
      [T.turn, 1, "linear"],
    ])
    const cl = seg(t, T.zipLand + 0.04, T.zipLand + 0.34)
    const clap = cl > 0 && cl < 1 ? Math.abs(Math.sin(cl * Math.PI * 2)) : 0
    p.aLx = -1.25 * EASE.outCubic(seg(t, T.zipLand - 0.04, T.zipLand + 0.06))
    p.aRx = p.aLx
    p.aLz = 0.12 - 0.42 * (1 - clap) * (cl > 0 && cl < 1 ? 1 : 0) + 0.3 * clap
    p.aRz = p.aLz
    p.sq += 0.04 * clap
  }

  finish(p, t, 0)
  p.open *= blinks(t, [1.25, 2.2, T.look + 0.08])

  return p
}

// Slot 1: nose pokes through the light, quick peek, shy shrink back, then hops out.
function poseWhite(t) {
  const p = base(1)
  p.z = K(t, [
    [T.whiteNose - 0.04, -0.9],
    [T.whiteNose + 0.1, -0.3, "outBack"],
    [T.whiteGo - 0.08, -0.3, "linear"],
    [T.whiteGo, -0.4, "outQuad"],
    [T.whiteLand, ZS, "linear"],
  ])
  p.vis = t > T.whiteNose - 0.05 ? 1 : 0
  p.lx = K(t, [
    [T.whiteNose + 0.08, 0],
    [T.whiteNose + 0.14, -1, "outCubic"],
    [T.whiteGo - 0.06, -1, "linear"],
    [T.whiteGo, 0, "inOutCubic"],
  ])
  p.sq = K(t, [
    [T.whiteGo - 0.1, 1],
    [T.whiteGo, 0.82, "outQuad"],
    [T.whiteGo + 0.05, 1.14, "outQuad"],
    [T.whiteLand - 0.04, 1.06, "linear"],
    [T.whiteLand, 1, "linear"],
  ])

  if (t > T.whiteGo && t < T.whiteLand) {
    p.y = FLOOR + hop(seg(t, T.whiteGo, T.whiteLand), 0.42)
  }

  p.sq += ring(t, T.whiteLand, -0.3, 8, 18)
  p.pitch =
    (t < T.whiteLand
      ? K(t, [
          [T.whiteGo, 0],
          [T.whiteGo + 0.05, -0.15, "outQuad"],
          [T.whiteLand, 0.12, "inQuad"],
        ])
      : 0) + ring(t, T.whiteLand, 0.15, 7, 14)
  p.aLz = K(t, [
    [T.whiteGo, 0.12],
    [T.whiteGo + 0.07, 0.9, "outQuad"],
    [T.whiteLand, 0.6],
    [T.whiteLand + 0.18, 0.12, "outBack"],
  ])
  p.aRz = p.aLz
  p.happy = K(t, [
    [T.whiteLand + 0.04, 0],
    [T.whiteLand + 0.14, 1, "outBack"],
    [1.62, 1, "linear"],
    [1.7, 0],
  ])

  if (t > 1.3) {
    p.lx = K(t, [
      [1.3, 0],
      [1.42, 0.9, "outCubic"],
    ])
    p.ly = K(t, [
      [1.3, 0],
      [1.42, 0.9, "outCubic"],
      [1.5, -0.2, "inQuad"],
      [1.7, 0],
    ])
  }

  p.surp = K(t, [
    [T.vioBounce - 0.02, 0],
    [T.vioBounce + 0.05, 1, "outQuad"],
    [1.72, 1, "linear"],
    [1.82, 0],
  ])
  p.yaw = K(t, [
    [1.4, 0],
    [1.6, 0.3, "inOutCubic"],
  ])

  if (t > 1.8) {
    const [zx, zy] = zipAt(t)
    lookAt(p, zx, zy, seg(t, 1.8, 1.95))
  }

  const fear = K(t, [
    [T.drop, 0],
    [T.drop + 0.08, 1, "outBack"],
    [T.zipLand, 1, "linear"],
    [T.zipLand + 0.16, 0, "inOutCubic"],
  ])

  p.surp = Math.max(p.surp, fear)
  p.aLx += -1.9 * fear
  p.aRx += -1.9 * fear
  p.aLz -= 0.25 * fear
  p.aRz -= 0.25 * fear
  p.sq += 0.05 * fear * Math.sin(t * 40)
  p.happy = Math.max(
    p.happy,
    K(t, [
      [T.zipLand + 0.06, 0],
      [T.zipLand + 0.18, 1, "outBack"],
      [T.turn, 1, "linear"],
    ]),
  )
  finish(p, t, 1)
  p.open *= blinks(t, [T.whiteNose + 0.16, 2.1, T.look + 0.08])

  return p
}

// Slot 2: tumbles in from top right, bounces, straightens glasses, then takes the bonk.
function poseViolet(t) {
  const p = base(2)
  p.yaw = -0.3
  p.vis = t >= T.vioGo ? 1 : 0

  if (t < T.vioBounce) {
    const u = seg(t, T.vioGo, T.vioBounce)
    p.x = lerp(3.2 * xEdgeScale, 1.25, u)
    p.y = lerp(2.6, FLOOR, EASE.inQuad(u)) + hop(u, 0.3)
    p.spin = lerp(0, Math.PI * 4, u)
    p.aLz = 1.3
    p.aRz = 1.3
    p.legL = -0.4
    p.legR = 0.3
    p.surp = 1
    p.sq = 1.12
  } else if (t < T.vioLand) {
    const u = seg(t, T.vioBounce, T.vioLand)
    p.x = lerp(1.25, HX[2], u)
    p.y = FLOOR + hop(u, 0.28)
    p.spin = lerp(0, 0.5, EASE.outQuad(u)) * (1 - u) * 2.2
    p.sq = 1 + ring(t, T.vioBounce, -0.32, 14, 26)
    p.aLz = 1.0
    p.aRz = 1.0
    p.surp = 1
  } else {
    p.sq += ring(t, T.vioLand, -0.28, 8, 17)
    p.spin = ring(t, T.vioLand, -0.2, 6, 13)
    p.surp = K(t, [
      [T.vioLand + 0.12, 1],
      [T.vioLand + 0.22, 0, "inQuad"],
    ])
    p.aLz = K(t, [
      [T.vioLand, 1.0],
      [T.vioLand + 0.18, 0.12, "outBack"],
    ])
    p.aRz = p.aLz
  }

  p.glass = K(t, [
    [T.vioBounce, 0],
    [T.vioBounce + 0.05, 0.38, "outQuad"],
    [T.vioFix + 0.14, 0.38, "linear"],
    [T.vioFix + 0.24, -0.06, "outBack"],
    [T.vioFix + 0.36, 0],
  ])

  const fix = K(t, [
    [T.vioFix, 0],
    [T.vioFix + 0.12, 1, "outCubic"],
    [T.vioFix + 0.28, 1, "linear"],
    [T.vioFix + 0.44, 0, "inOutCubic"],
  ])

  p.aLx += -2.2 * fix
  p.aLz += 0.35 * fix
  p.yaw = K(t, [
    [1.9, -0.3],
    [2.1, -0.45, "inOutCubic"],
    [T.drift, -0.45, "linear"],
    [T.drift + 0.25, 0, "inOutCubic"],
  ])

  if (t > 1.95) {
    const [zx, zy] = zipAt(t)
    lookAt(p, zx, zy, seg(t, 1.95, 2.05))
  }

  p.sq += ring(t, T.bonk, -0.36, 9, 20)
  p.crownUp = t > T.bonk ? hop(seg(t, T.bonk, T.bonk + 0.3), 0.24) : 0

  if (t > T.bonk && t < T.bonk + 0.16) p.open = 0.08
  p.roll += t > T.bonk ? 0.16 * Math.sin((t - T.bonk) * 16) * Math.exp(-(t - T.bonk) * 4) : 0

  const bonkArm = K(t, [
    [T.bonk, 0],
    [T.bonk + 0.06, 1, "outQuad"],
    [T.zipLand + 0.1, 0, "inOutCubic"],
  ])

  p.aLz = lerp(p.aLz, 1.6, bonkArm)
  p.aRz = lerp(p.aRz, 1.6, bonkArm)
  p.happy = K(t, [
    [T.zipLand + 0.1, 0],
    [T.zipLand + 0.2, 1, "outBack"],
    [T.turn, 1, "linear"],
  ])
  finish(p, t, 2)

  if (t < T.bonk || t > T.bonk + 0.2) {
    p.open *= blinks(t, [T.vioLand + 0.24, T.vioFix + 0.48, T.look + 0.08])
  }

  return p
}

// Slot 3: swoops in, hovers over slot 2, stalls, drops on its head, bounces off, restarts.
function poseZip(t) {
  const p = base(3)
  p.yaw = -0.35
  const headY = FLOOR + heroes[2].head + 0.02
  const aboveY = headY + 0.5
  p.vis = t >= T.zipGo ? 1 : 0

  if (t < T.zipArrive) {
    const u = seg(t, T.zipGo, T.zipArrive)
    p.x = lerp(4.6 * xEdgeScale, HX[3], EASE.outCubic(u))
    p.y = lerp(2.4, FLOOR + HOVER, EASE.outBack(u))
    p.roll = 0.55 * (1 - u)
    p.pitch = 0.25 * (1 - u)
    p.sq = 1 + 0.18 * (1 - u)
    p.surp = u < 0.7 ? 1 : 0
    p.thrust = 1.6
  } else {
    p.y = FLOOR + HOVER + ring(t, T.zipArrive, -0.06, 7, 14)
    p.sq += ring(t, T.zipArrive, -0.12, 9, 18)
    p.happy = K(t, [
      [T.zipArrive + 0.04, 0],
      [T.zipArrive + 0.14, 1, "outBack"],
      [T.stall, 1, "linear"],
      [T.stall + 0.06, 0],
    ])
  }

  p.y += 0.025 * Math.sin(t * 6) * (HOVER > 0 ? 1 : 0)

  if (t > T.drift) {
    const d = K(t, [
      [T.drift, 0],
      [T.stall - 0.04, 1, "inOutCubic"],
    ])

    p.x = lerp(HX[3], HX[2] + 0.04, d)
    p.y = lerp(p.y, aboveY, d)
    p.roll = 0.12 * Math.sin(d * Math.PI)
    p.yaw = lerp(-0.35, 0.15, d)
  }

  if (t > T.stall) {
    p.thrust = K(t, [
      [T.stall, 1],
      [T.stall + 0.04, 0.2, "linear"],
      [T.stall + 0.07, 0.8, "linear"],
      [T.stall + 0.1, 0, "linear"],
      [T.restart, 0, "linear"],
      [T.restart + 0.06, 1.8, "outQuad"],
      [T.zipUp, 1],
    ])
    p.surp = K(t, [
      [T.stall, 0],
      [T.stall + 0.05, 1, "outQuad"],
      [T.zipLand + 0.1, 1, "linear"],
      [T.zipLand + 0.2, 0],
    ])
    p.ly = K(t, [
      [T.stall, 0],
      [T.stall + 0.06, -1, "outQuad"],
      [T.drop + 0.1, 0],
    ])
    p.sq = K(t, [
      [T.stall, 1],
      [T.drop, 1.06, "outQuad"],
      [T.bonk - 0.02, 1.22, "inQuad"],
    ])

    if (t < T.drop) {
      p.y = aboveY + 0.03 * Math.sin((t - T.stall) * 60)
    } else if (t < T.bonk) {
      p.y = lerp(aboveY, headY, EASE.inQuad(seg(t, T.drop, T.bonk)))
    } else if (t < T.zipLand) {
      const u = seg(t, T.bonk, T.zipLand)
      const squashedHead = FLOOR + heroes[2].head * (1 + ring(t, T.bonk, -0.36, 9, 20)) + 0.02
      p.x = lerp(HX[2] + 0.04, HX[3], u)
      p.y = lerp(squashedHead, FLOOR, EASE.inQuad(u)) + hop(u, 0.55)
      p.spin = -Math.PI * 2 * EASE.inOutQuad(u)
      p.sq = 1 + ring(t, T.bonk, -0.4, 12, 24)
      p.yaw = lerp(0.15, -0.35, u)
    } else {
      p.x = HX[3]
      p.yaw = -0.35
      p.sq =
        1 +
        ring(t, T.zipLand, -0.36, 9, 19) +
        K(t, [
          [T.restart - 0.04, 0],
          [T.restart + 0.04, -0.12, "outQuad"],
          [T.restart + 0.12, 0.12, "outQuad"],
          [T.zipUp, 0],
        ])
      p.y =
        FLOOR +
        HOVER *
          K(t, [
            [T.restart, 0],
            [T.zipUp, 1, "outBack"],
          ]) +
        0.025 * Math.sin(t * 6) * (HOVER > 0 ? 1 : 0)
      p.happy = K(t, [
        [T.restart, 0],
        [T.restart + 0.1, 1, "outBack"],
        [T.turn, 1, "linear"],
      ])
    }

    p.aLz = K(t, [
      [T.stall, 0.12],
      [T.stall + 0.08, 1.4, "outQuad"],
      [T.zipLand, 1.2],
      [T.zipLand + 0.2, 0.12, "outBack"],
    ])
    p.aRz = p.aLz
  }

  finish(p, t, 3)
  p.open *= blinks(t, [T.zipArrive + 0.3, T.look + 0.08])

  return p
}

const POSE = [posePink, poseWhite, poseViolet, poseZip]

// ---------- springs (240 Hz fixed step) ----------
const SIM_DT = 1 / 240

const sim = { t: -1, st: null }

function simReset(t) {
  sim.t = Math.min(t, 0) - 0.05
  sim.st = POSE.map((f) => springState(f(sim.t)))
}

function simTo(t) {
  if (!sim.st || t < sim.t || t - sim.t > 2) simReset(t)

  while (sim.t + SIM_DT <= t) {
    sim.t += SIM_DT
    sim.st.forEach((s, i) => springStep(s, POSE[i](sim.t), SIM_DT, heroes[i].sc))
  }
}

function applyHero(i, t, time) {
  const r = heroes[i]
  const p = POSE[i](t)
  applyRig(r, p, sim.st[i], time)
  const hgt = Math.max(0, p.y - FLOOR)
  const sq = Math.max(p.sq, 0.3)
  r.sh.position.set(p.x, FLOOR + 0.003, p.z)
  r.sh.material.opacity =
    p.vis && p.z > 0.25 ? clamp(0.85 - hgt * 0.9) * clamp((ZS + 1.5 - p.z) / 1.5) : 0
  r.sh.scale.setScalar(r.sc * r.w * (1 - clamp(hgt) * 0.4) * (1 + (1 - sq) * 0.6))
}

// ---------- post-processing: zoom-blur, bloom, and alpha-preserving sRGB output ----------
const zoomPass = new ShaderPass({
  uniforms: { tDiffuse: { value: null }, uAmt: { value: 0 }, uGain: { value: 0 } },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
  fragmentShader: `uniform sampler2D tDiffuse; uniform float uAmt, uGain; varying vec2 vUv;
    float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    void main(){
      vec2 c = vec2(0.5); vec2 d = vUv - c; vec4 acc = vec4(0.0); float tw = 0.0; float j = h(vUv * 913.0);
      for (int i = 0; i < 28; i++) {
        float t = (float(i) + j) / 28.0;
        float w = 1.0 - t * 0.6;
        acc += texture2D(tDiffuse, c + d * (1.0 - uAmt * t)) * w;
        tw += w;
      }
      vec4 col = acc / tw;
      col.rgb += col.rgb * uGain * smoothstep(0.0, 0.7, length(d));
      gl_FragColor = col;
    }`,
})

const bloom = new UnrealBloomPass(new THREE.Vector2(metrics.vw, metrics.vh), 0.9, 0.32, 1.6)

// Lifts alpha from post-tonemap sRGB glow luminance so additive bloom and halo stay valid
// premultiplied pixels over the transparent desktop without losing soft outer glows.
const alphaLiftPass = new ShaderPass({
  uniforms: { tDiffuse: { value: null } },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    varying vec2 vUv;
    void main(){
      vec4 c = texture2D(tDiffuse, vUv);
      float glowA = max(c.r, max(c.g, c.b));
      float a = clamp(max(c.a, glowA), 0.0, 1.0);
      gl_FragColor = vec4(min(c.rgb, vec3(a)), a);
    }`,
})

const renderPass = new RenderPass(sceneA, camA)

renderPass.clearAlpha = 0

composer.addPass(renderPass)

composer.addPass(zoomPass)

composer.addPass(bloom)

composer.addPass(new OutputPass())

composer.addPass(alphaLiftPass)

renderer.compile(sceneA, camA)

// ---------- audio: one scheduler for live playback and offline capture ----------
const SFX = ["drone", "riser", "impact", "pop", "clasp"]

const rawAudio = Object.fromEntries(
  await Promise.all(SFX.map(async (n) => [n, await (await fetch(FILE[n])).arrayBuffer()])),
)

let actx = null

let master = null

let bufs = {}

let soundOn = true

let voices = []

async function decodeAll(ctx) {
  const out = {}

  for (const n of SFX) {
    out[n] = await ctx.decodeAudioData(rawAudio[n].slice(0))
  }

  return out
}

async function initAudio() {
  if (actx) return
  actx = new AudioContext()
  master = actx.createGain()
  master.gain.value = soundOn ? 0.9 : 0
  master.connect(actx.destination)
  bufs = await decodeAll(actx)
}

const gainEnv = (g, t, a, peak, dec) => {
  g.gain.setValueAtTime(0, t)
  g.gain.linearRampToValueAtTime(peak, t + a)
  g.gain.exponentialRampToValueAtTime(0.0001, t + a + dec)
}

function mixer(ctx, dest, buffers, track) {
  let seed = 7
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate)
  const nd = noise.getChannelData(0)

  for (let i = 0; i < nd.length; i++) nd[i] = rnd() * 2 - 1
  const at = (x) => Math.max(ctx.currentTime, x)

  return {
    sfx(name, when, { gain = 1, rate = 1, offset = 0, duck = null } = {}) {
      const s = ctx.createBufferSource()
      s.buffer = buffers[name]
      s.playbackRate.value = rate
      const g = ctx.createGain()
      g.gain.value = gain

      if (duck) {
        g.gain.setValueAtTime(gain, at(duck))
        g.gain.linearRampToValueAtTime(gain * 0.18, at(duck) + 0.45)
      }

      s.connect(g).connect(dest)
      s.start(at(when), offset)
      track(s)
    },
    thud(when, gain = 0.5) {
      const t = at(when)
      const o = ctx.createOscillator()
      const g = ctx.createGain()
      o.frequency.setValueAtTime(150, t)
      o.frequency.exponentialRampToValueAtTime(48, t + 0.14)
      gainEnv(g, t, 0.004, gain, 0.2)
      o.connect(g).connect(dest)
      o.start(t)
      o.stop(t + 0.3)
      track(o)
      const n = ctx.createBufferSource()
      const f = ctx.createBiquadFilter()
      const g2 = ctx.createGain()
      n.buffer = noise
      f.type = "lowpass"
      f.frequency.value = 500
      gainEnv(g2, t, 0.003, gain * 0.5, 0.07)
      n.connect(f).connect(g2).connect(dest)
      n.start(t, rnd() * 0.5)
      n.stop(t + 0.15)
      track(n)
    },
    tick(when, gain = 0.06, freq = 3200) {
      const t = at(when)
      const o = ctx.createOscillator()
      const g = ctx.createGain()
      o.type = "triangle"
      o.frequency.value = freq
      gainEnv(g, t, 0.002, gain, 0.025)
      o.connect(g).connect(dest)
      o.start(t)
      o.stop(t + 0.06)
      track(o)
    },
    whirr(when, dur, f0, f1, gain = 0.05) {
      const t = at(when)
      const o = ctx.createOscillator()
      const f = ctx.createBiquadFilter()
      const g = ctx.createGain()
      o.type = "sawtooth"
      o.frequency.setValueAtTime(f0, t)
      o.frequency.linearRampToValueAtTime(f1, t + dur)
      f.type = "bandpass"
      f.frequency.value = 1400
      f.Q.value = 3
      g.gain.setValueAtTime(0, t)
      g.gain.linearRampToValueAtTime(gain, t + 0.03)
      g.gain.setValueAtTime(gain, t + dur - 0.04)
      g.gain.linearRampToValueAtTime(0, t + dur)
      o.connect(f).connect(g).connect(dest)
      o.start(t)
      o.stop(t + dur + 0.05)
      track(o)
    },
    whoosh(when, dur, f0, f1, gain = 0.2) {
      const t = at(when)
      const n = ctx.createBufferSource()
      const f = ctx.createBiquadFilter()
      const g = ctx.createGain()
      n.buffer = noise
      n.loop = true
      f.type = "bandpass"
      f.Q.value = 1.2
      f.frequency.setValueAtTime(f0, t)
      f.frequency.exponentialRampToValueAtTime(f1, t + dur)
      g.gain.setValueAtTime(0, t)
      g.gain.linearRampToValueAtTime(gain, t + dur * 0.6)
      g.gain.linearRampToValueAtTime(0, t + dur)
      n.connect(f).connect(g).connect(dest)
      n.start(t)
      n.stop(t + dur + 0.05)
      track(n)
    },
    clap(when, gain = 0.12) {
      const t = at(when)
      const n = ctx.createBufferSource()
      const f = ctx.createBiquadFilter()
      const g = ctx.createGain()
      n.buffer = noise
      f.type = "bandpass"
      f.frequency.value = 1800
      f.Q.value = 1.5
      gainEnv(g, t, 0.002, gain, 0.06)
      n.connect(f).connect(g).connect(dest)
      n.start(t, rnd() * 0.5)
      n.stop(t + 0.1)
      track(n)
    },
  }
}

function score(m, t0, clickAt = null) {
  m.sfx("drone", t0, { gain: 0.7 })
  ;[0.08, 0.16, 0.25].forEach((x, k) => m.tick(t0 + x, 0.05, 2400 + k * 300))
  m.whoosh(t0 + T.dip - 0.1, 0.24, 300, 1400, 0.08)
  m.sfx("pop", t0 + T.bloom, { gain: 0.55, rate: 0.55 })
  m.whoosh(t0 + T.pinkGo, 0.36, 600, 2500, 0.07)
  m.sfx("pop", t0 + T.pinkLand, { gain: 0.7, rate: 1.0 })
  m.thud(t0 + T.pinkLand, 0.45)
  m.sfx("pop", t0 + T.whiteNose + 0.06, { gain: 0.35, rate: 1.5 })
  m.sfx("pop", t0 + T.whiteLand, { gain: 0.7, rate: 1.12 })
  m.thud(t0 + T.whiteLand, 0.4)
  m.whoosh(t0 + T.vioGo, 0.3, 2600, 500, 0.12)
  m.thud(t0 + T.vioBounce, 0.35)
  m.sfx("pop", t0 + T.vioLand, { gain: 0.7, rate: 0.94 })
  m.thud(t0 + T.vioLand, 0.4)
  m.whirr(t0 + T.vioFix, 0.14, 220, 320, 0.035)
  m.tick(t0 + T.vioFix + 0.24, 0.06, 4200)
  m.whoosh(t0 + T.zipGo, 0.42, 3000, 700, 0.1)
  m.whirr(t0 + T.zipGo, T.stall - T.zipGo, 520, 560, 0.022)
  m.sfx("pop", t0 + T.zipArrive, { gain: 0.45, rate: 1.6 })
  m.whirr(t0 + T.stall, 0.12, 560, 140, 0.04)
  m.tick(t0 + T.stall + 0.05, 0.05, 900)
  m.whoosh(t0 + T.drop, T.bonk - T.drop, 2200, 500, 0.08)
  m.thud(t0 + T.bonk, 0.42)
  m.sfx("pop", t0 + T.bonk, { gain: 0.5, rate: 0.72 })
  m.sfx("pop", t0 + T.bonk + 0.14, { gain: 0.25, rate: 2.2 })
  m.sfx("pop", t0 + T.zipLand, { gain: 0.55, rate: 1.4 })
  m.thud(t0 + T.zipLand, 0.3)
  ;[0, 0.15].forEach((x) => m.clap(t0 + T.zipLand + 0.11 + x, 0.1))
  m.whirr(t0 + T.restart, 0.22, 200, 560, 0.04)
  ;[0, 0.035, 0.07, 0.105].forEach((x, k) =>
    m.whirr(t0 + T.turn + x, 0.18, 180 + k * 40, 260 + k * 40, 0.026),
  )
  m.tick(t0 + T.look + 0.08, 0.07, 3000)
  m.sfx("riser", t0 + T.swap - 1.6, { gain: 0.8, offset: 1.4 })
  m.whoosh(t0 + T.leap, 0.38, 400, 3000, 0.16)
  // impact.mp3 has 30 ms of lead-in before its bass-drop transient, so start it 30 ms before T.swap
  // to land the audible hit right on clip frame 0 (the start of the outward eye ripple).
  m.sfx("impact", t0 + T.swap - 0.03, { gain: 0.95, duck: t0 + T.logo - 0.5 })
  m.sfx("clasp", t0 + T.logo, { gain: 1.0 })

  if (clickAt != null) m.sfx("pop", t0 + clickAt, { gain: 0.5, rate: 0.7 })
}

function stopVoices() {
  for (const v of voices) {
    try {
      v.stop()
    } catch {}
  }

  voices = []
}

function scheduleAudio(t0) {
  stopVoices()

  if (!actx || !master) return
  score(
    mixer(actx, master, bufs, (v) => voices.push(v)),
    t0,
  )
}

// Offline render of the same score for capture builds: returns a base64 WAV.
window.__renderAudio = async (dur = T.end, clickAt = null) => {
  const sr = 48000
  const ctx = new OfflineAudioContext(2, Math.ceil(sr * dur), sr)
  const g = ctx.createGain()
  g.gain.value = 0.9
  g.connect(ctx.destination)
  score(
    mixer(ctx, g, await decodeAll(ctx), () => {}),
    0,
    clickAt,
  )
  const buf = await ctx.startRendering()
  const n = buf.length
  const out = new DataView(new ArrayBuffer(44 + n * 4))
  const ws = (o, s) => [...s].forEach((ch, k) => out.setUint8(o + k, ch.charCodeAt(0)))
  ws(0, "RIFF")
  out.setUint32(4, 36 + n * 4, true)
  ws(8, "WAVE")
  ws(12, "fmt ")
  out.setUint32(16, 16, true)
  out.setUint16(20, 1, true)
  out.setUint16(22, 2, true)
  out.setUint32(24, sr, true)
  out.setUint32(28, sr * 4, true)
  out.setUint16(32, 4, true)
  out.setUint16(34, 16, true)
  ws(36, "data")
  out.setUint32(40, n * 4, true)
  const L = buf.getChannelData(0)
  const Rr = buf.getChannelData(1)

  for (let i = 0; i < n; i++) {
    out.setInt16(44 + i * 4, clamp(L[i], -1, 1) * 32767, true)
    out.setInt16(46 + i * 4, clamp(Rr[i], -1, 1) * 32767, true)
  }

  let s = ""
  const b = new Uint8Array(out.buffer)

  for (let i = 0; i < b.length; i += 32768) {
    s += String.fromCharCode(...b.subarray(i, i + 32768))
  }

  return btoa(s)
}

// ---------- film tunnel: pre-rendered fly-in, then interactive hold eyes ----------
flyEl.src = FILE.fly

await new Promise((res) => {
  if (flyEl.readyState >= 1) return res()
  flyEl.addEventListener("loadedmetadata", res, { once: true })
  flyEl.addEventListener("error", res, { once: true })
  setTimeout(res, 4000)
})

const FLY_D = flyEl.duration || 2.8

const eyesImg = await new Promise((res) => {
  const i = new Image()
  i.addEventListener("load", () => res(i), { once: true })
  i.src = FILE.eyes
})

const eg = eyesEl.getContext("webgl", { premultipliedAlpha: false, alpha: false })

eyesEl.width = FILM_W * DPR

eyesEl.height = FILM_H * DPR

eg.viewport(0, 0, FILM_W * DPR, FILM_H * DPR)

const egProg = (() => {
  const sh = (type, src) => {
    const s = eg.createShader(type)
    eg.shaderSource(s, src)
    eg.compileShader(s)

    return s
  }

  const p = eg.createProgram()
  eg.attachShader(
    p,
    sh(
      eg.VERTEX_SHADER,
      "attribute vec2 a; varying vec2 v; void main(){ v = a * 0.5 + 0.5; v.y = 1.0 - v.y; gl_Position = vec4(a, 0, 1); }",
    ),
  )
  eg.attachShader(
    p,
    sh(
      eg.FRAGMENT_SHADER,
      `precision mediump float; varying vec2 v;
    uniform sampler2D uEyes; uniform float uTime, uOn, uPtrOn, uPulse; uniform vec2 uPtr, uPulseP;
    void main(){
      vec2 px = v * vec2(${FILM_W}.0, ${FILM_H}.0);
      vec3 e = texture2D(uEyes, v).rgb;
      float spot = uPtrOn * (1.0 - smoothstep(50.0, 240.0, distance(px, uPtr)));
      float age = uTime - uPulse, front = age * 1500.0, d = distance(px, uPulseP);
      float ringM = age > 0.0 && age < 1.6 ? (1.0 - smoothstep(0.0, 150.0, abs(d - front))) * (1.0 - age / 1.6) : 0.0;
      float m = max(spot, ringM) * uOn;
      gl_FragColor = vec4(e * m * 1.6, 1.0);
    }`,
    ),
  )
  eg.linkProgram(p)
  eg.useProgram(p)
  eg.bindBuffer(eg.ARRAY_BUFFER, eg.createBuffer())
  eg.bufferData(eg.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), eg.STATIC_DRAW)
  eg.enableVertexAttribArray(0)
  eg.vertexAttribPointer(0, 2, eg.FLOAT, false, 0, 0)
  eg.bindTexture(eg.TEXTURE_2D, eg.createTexture())
  eg.texParameteri(eg.TEXTURE_2D, eg.TEXTURE_MIN_FILTER, eg.LINEAR)
  eg.texParameteri(eg.TEXTURE_2D, eg.TEXTURE_MAG_FILTER, eg.LINEAR)
  eg.texParameteri(eg.TEXTURE_2D, eg.TEXTURE_WRAP_S, eg.CLAMP_TO_EDGE)
  eg.texParameteri(eg.TEXTURE_2D, eg.TEXTURE_WRAP_T, eg.CLAMP_TO_EDGE)
  eg.texImage2D(eg.TEXTURE_2D, 0, eg.RGB, eg.RGB, eg.UNSIGNED_BYTE, eyesImg)

  return p
})()

const eu = Object.fromEntries(
  ["uTime", "uOn", "uPtrOn", "uPulse", "uPtr", "uPulseP"].map((n) => [
    n,
    eg.getUniformLocation(egProg, n),
  ]),
)

const ndcToPx = (v) => [((v.x + 1) / 2) * FILM_W, ((1 - v.y) / 2) * FILM_H]

let eyesPtrOn = 0

let filmOn = false

// Returns true while the film owns the picture so the 3D scene can skip rendering.
function filmFrame(tt, dt) {
  const on = tt >= T.swap

  if (on !== filmOn) {
    filmOn = on
    filmEl.style.visibility = on ? "visible" : "hidden"
    canvas.style.visibility = on ? "hidden" : "visible"
  }

  if (!on) {
    if (!flyEl.paused) flyEl.pause()

    return false
  }

  const ft = Math.min(tt - T.swap, FLY_D - 0.001)

  if (CAPTURE) {
    flyEl.currentTime = ft
  } else if (flyEl.paused && !flyEl.ended && ft < FLY_D - 0.05) {
    // Start once and let playback run: re-seeking an active clip stalls the decoder.
    if (ft > 0.25) flyEl.currentTime = ft
    flyEl.play().catch(() => {})
  }

  const holdK = seg(tt, T.swap + FLY_D - 0.4, T.swap + FLY_D + 0.6)
  const ptrTarget = tt > T.ready ? pointerOn : 0
  eyesPtrOn = CAPTURE ? ptrTarget : eyesPtrOn + (ptrTarget - eyesPtrOn) * (1 - Math.exp(-dt * 5))
  eg.uniform1f(eu.uTime, tt)
  eg.uniform1f(eu.uOn, holdK)
  eg.uniform1f(eu.uPtrOn, eyesPtrOn)
  eg.uniform2f(eu.uPtr, ...ndcToPx(ptrS))
  eg.uniform1f(eu.uPulse, pulseAt)
  eg.uniform2f(eu.uPulseP, ...ndcToPx(pulseP))
  eg.drawArrays(eg.TRIANGLES, 0, 3)

  return true
}

// ---------- viewport fit ----------
function fit() {
  metrics = viewMetrics()
  xEdgeScale = Math.max(1, metrics.aspect / BASE_ASPECT)
  camA.aspect = metrics.aspect
  camA.updateProjectionMatrix()
  renderer.setPixelRatio(metrics.renderScale)
  renderer.setSize(metrics.vw, metrics.vh, false)
  composer.setPixelRatio(metrics.renderScale)
  composer.setSize(metrics.vw, metrics.vh)
  bloom.setSize(metrics.vw, metrics.vh)
  const coverScale = Math.max(metrics.vw / FILM_W, metrics.vh / FILM_H)
  filmEl.style.transform = `translate(-50%, -50%) scale(${coverScale})`
  const introScale = clamp(Math.min(metrics.vw / FILM_W, metrics.vh / FILM_H), 0.85, 1.45)
  document.documentElement.style.setProperty("--intro-scale", introScale.toFixed(3))
}

addEventListener("resize", fit)

fit()

// ---------- interaction & exit ----------
let started = false

let finishing = false

let t0 = 0

let pulseAt = -99

let pointerOn = 0

const ptr = new THREE.Vector2(0, 0)

const ptrS = new THREE.Vector2(0, 0)

const pulseP = new THREE.Vector2()

const toNdc = (e) => {
  const r = filmEl.getBoundingClientRect()

  return [((e.clientX - r.left) / r.width) * 2 - 1, -(((e.clientY - r.top) / r.height) * 2 - 1)]
}

document.addEventListener("pointermove", (e) => {
  ptr.set(...toNdc(e))
  pointerOn = 1
})

document.addEventListener("pointerleave", () => {
  pointerOn = 0
})

document.addEventListener("pointerdown", (e) => {
  if (e.target.closest("button")) return
  const t = clock()

  if (started && t > T.ready) {
    pulseAt = t
    pulseP.set(...toNdc(e))

    if (actx && master) {
      mixer(actx, master, bufs, (v) => voices.push(v)).sfx("pop", actx.currentTime, {
        gain: 0.5,
        rate: 0.7,
      })
    }
  }
})

function leave(reason) {
  if (finishing) return
  finishing = true

  if (reason === "get-started") {
    go.dataset.loading = ""
  }

  if (actx && master) {
    try {
      master.gain.setTargetAtTime(0, actx.currentTime, 0.06)
    } catch {}
  }

  rootEl.classList.add("leaving")
  setTimeout(() => {
    stopVoices()

    if (actx) {
      actx.close().catch(() => {})
    }

    if (window.openbeltIntro?.finish) {
      window.openbeltIntro.finish(reason).catch(() => {})
    } else {
      window.close()
    }
  }, 250)
}

soundBtn.addEventListener("click", () => {
  soundOn = !soundOn

  if (master && actx) {
    master.gain.setTargetAtTime(soundOn ? 0.9 : 0, actx.currentTime, 0.03)
  }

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

let manualT = -1

const clock = () => (CAPTURE ? manualT : started ? performance.now() / 1000 - t0 : -1)

// ---------- camera: keep the portal orb locked dead center ----------
// One slow, subtle push-in through the hero arrivals, followed by the punch into the tunnel at leap.
const ORB_FOV_START = 33.0

const ORB_FOV_END = 29.5

// ---------- frame ----------
function frame(t, dt) {
  const time = CAPTURE ? t + 100 : performance.now() / 1000
  ptrS.lerp(ptr, 1 - Math.exp(-dt * 4))
  const pre = t < 0
  const tt = Math.max(t, 0)

  // Real desktop dim: smoothly darkens to 78% as the portal opens, then closes to black at the tunnel swap.
  const baseDim = 0.78 * EASE.inOutCubic(seg(tt, 0, 0.5))
  const swapDim = lerp(baseDim, 1, EASE.inCubic(seg(tt, T.leap + 0.14, T.swap)))
  dimEl.style.opacity = pre ? "0" : swapDim.toFixed(3)

  // Orb: spark flickers on, dips in anticipation, pops open with overshoot, then breathes.
  const flick = [
    [0.08, 0.12],
    [0.16, 0.2],
    [0.25, 2],
  ].some(([a, b]) => tt >= a && tt < b)
    ? 1
    : 0

  const sparkI = pre
    ? 0
    : flick *
      (1 - seg(tt, T.bloom, T.bloom + 0.2)) *
      K(tt, [
        [T.dip, 1],
        [T.bloom, 1.8, "inQuad"],
      ])

  const bloomK = K(tt, [
    [T.bloom, 0],
    [T.bloom + 0.42, 1, "outBack"],
  ])

  const dip =
    K(tt, [
      [T.dip, 0],
      [T.bloom, 1, "inOutQuad"],
    ]) *
    (1 - seg(tt, T.bloom, T.bloom + 0.05))

  const breathe = 1 + Math.sin(time * 1.6) * 0.01
  const hitK = seg(tt, T.leap + 0.12, T.swap)
  orb.scale.setScalar(pre ? 0.001 : Math.max(0.001, (0.05 - dip * 0.02 + bloomK * 0.95) * breathe))
  const orbI = pre ? 0 : clamp(bloomK) * (0.95 + Math.sin(time * 1.6) * 0.05)
  orbMat.uniforms.uI.value = orbI * (1 + EASE.inCubic(hitK) * 2)
  orbMat.uniforms.uHot.value = EASE.inCubic(hitK)
  orbMat.uniforms.uTime.value = time
  haloMat.uniforms.uI.value = orbI * (1 - hitK)
  sparkMat.uniforms.uSpark.value = sparkI
  spark.visible = sparkI > 0.001
  halo.lookAt(camA.position)
  spark.lookAt(camA.position)
  pool.material.opacity = orbI * 0.22 * (1 - hitK)

  // Characters
  simTo(tt)

  for (let i = 0; i < heroes.length; i++) applyHero(i, tt, time)
  const wz = POSE[1](tt).z
  rippleMat.uniforms.uI.value =
    clamp(1 - Math.abs(wz + 0.15) / 0.45) *
    (tt > T.whiteNose - 0.05 && tt < T.whiteLand ? 1 : 0) *
    0.55
  rippleMat.uniforms.uR.value = 0.32 + (tt - T.whiteNose) * 0.08

  // Camera: locked on (0, 0, 0) so the orb never drifts; subtle FOV push-in, then punch through the light.
  const push = EASE.inCubic(seg(tt, T.leap + 0.04, T.swap))
  const baseFov = lerp(ORB_FOV_START, ORB_FOV_END, EASE.inOutSine(seg(tt, T.bloom, T.leap)))
  camA.fov = baseFov + push * 40
  camA.position.set(0, 0, 10 - push * 8.5)
  camA.lookAt(0, 0, 0)
  camA.rotateZ(push * 0.35)
  camA.updateProjectionMatrix()

  // Flash and radial zoom streaks through the light, then iris open onto the tunnel clip.
  const burst =
    tt < T.leap + 0.18
      ? 0
      : tt < T.swap
        ? EASE.inCubic(seg(tt, T.leap + 0.18, T.swap))
        : 1 - EASE.outCubic(seg(tt, T.swap + 0.03, T.swap + 0.6))

  flash.style.opacity = pre ? "0" : (burst * 0.95).toFixed(3)
  const hole = tt < T.swap ? 0 : EASE.outCubic(seg(tt, T.swap + 0.02, T.swap + 0.55)) * 80
  flash.style.background = `radial-gradient(circle at 50% 50%, rgba(201,184,255,0) ${hole.toFixed(1)}%, #fff ${(hole + 8).toFixed(1)}%, #f3eaff ${(hole + 30).toFixed(1)}%, #c9b8ff ${(hole + 60).toFixed(1)}%, #8f86ff ${(hole + 95).toFixed(1)}%)`

  const zb = tt < T.swap ? EASE.inQuad(seg(tt, T.leap + 0.08, T.swap)) : 0
  zoomPass.enabled = zb > 0.002
  zoomPass.uniforms.uAmt.value = zb * 0.55
  zoomPass.uniforms.uGain.value = zb * 1.2
  bloom.strength = 0.25 + hitK * 2.8

  // End card: logo lands with the clasp, followed by the tagline and button.
  const show = (el, a, d, from = 14) => {
    const p = seg(tt, a, a + d)
    const e = EASE.outBack(p)
    el.style.opacity = pre ? "0" : EASE.inOutSine(p).toFixed(3)
    el.style.transform = `translateY(${((1 - e) * from).toFixed(2)}px) scale(${lerp(0.92, 1, e).toFixed(4)})`
  }

  shade.style.opacity = pre
    ? "0"
    : (EASE.inOutSine(seg(tt, T.logo - 0.3, T.logo + 0.5)) * 0.9).toFixed(3)
  tile.style.opacity = pre ? "0" : EASE.outQuad(seg(tt, T.logo - 0.12, T.logo + 0.05)).toFixed(3)

  const drop = K(tt, [
    [T.logo - 0.12, 1.6],
    [T.logo, 1, "inQuad"],
  ])

  const lsq = ring(tt, T.logo, -0.16, 9, 22)
  tile.style.transform = `scale(${(drop * (1 - lsq * 0.5)).toFixed(4)}, ${(drop * (1 + lsq)).toFixed(4)})`
  show(line, T.line, 0.45)
  show(go, T.btn, 0.45)
}

// ---------- loop ----------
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

  if (!filmFrame(Math.max(cur, 0), dt)) composer.render(dt)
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
  const gl = renderer.getContext()
  const px = new Uint8Array(4)
  const out = []

  for (let i = 0; i < n; i++) {
    const a = performance.now()
    frame(t + i / 60, 1 / 60)
    composer.render(1 / 60)
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px)
    out.push(performance.now() - a)
  }

  return out.toSorted((x, y) => x - y)
}

async function autoplayStart() {
  // Wait for font and audio decoding before showing the window so frame 0 starts cleanly with sound.
  await document.fonts.load("560 34px Geist").catch(() => {})

  try {
    await initAudio()
    await actx.resume()
  } catch {}

  // Prebuffer the tunnel clip (capped so a slow decoder never blocks reveal) before frame 0 starts.
  await Promise.race([
    flyEl
      .play()
      .then(() => {
        if (!filmOn) {
          flyEl.pause()
          flyEl.currentTime = 0
        }

        return undefined
      })
      .catch(() => {}),
    new Promise((res) => setTimeout(res, 600)),
  ])

  // Warm a hidden mid-scene frame (all 4 bots, zoomPass, bloom, and eyes shader) and flush the GPU
  // before resetting cleanly to transparent frame 0, stamping t0, and revealing the window.
  const gl = renderer.getContext()
  frame(T.leap + 0.16, 1 / 60)
  composer.render(1 / 60)
  eg.uniform1f(eu.uTime, T.swap)
  eg.uniform1f(eu.uOn, 0)
  eg.drawArrays(eg.TRIANGLES, 0, 3)
  eg.finish()
  frame(0, 1 / 60)
  composer.render(1 / 60)
  gl.finish()
  await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)))

  started = true
  ctl.classList.add("on")
  const jumpT = Q.has("t") ? Number(Q.get("t")) : 0
  const startLead = 0.02
  t0 = performance.now() / 1000 + startLead - jumpT
  pulseAt = -99

  if (jumpT === 0 && actx) {
    scheduleAudio(actx.currentTime + startLead)
  }

  last = performance.now()
  requestAnimationFrame(loop)
  window.__ready = true
  window.openbeltIntro?.ready?.()
}

if (CAPTURE) {
  window.__seek = (t, px = 0, py = 0, pulse = -99, on = 0, ppx = px, ppy = py) => {
    manualT = t
    ptr.set(px, py)
    ptrS.set(px, py)
    pointerOn = on
    pulseAt = pulse
    pulseP.set(ppx, ppy)
    started = true
    ctl.style.transition = "none"
    ctl.classList.add("on")
    frame(t, 1 / 30)

    if (!filmFrame(Math.max(t, 0), 1 / 30)) {
      composer.render(1 / 30)

      return Promise.resolve()
    }

    return new Promise((res) =>
      flyEl.seeking
        ? flyEl.addEventListener("seeked", () => requestAnimationFrame(() => res()), { once: true })
        : requestAnimationFrame(() => res()),
    )
  }

  window.__ready = true
  window.openbeltIntro?.ready?.()
} else {
  void autoplayStart()
}
