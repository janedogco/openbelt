// OpenBelt Desktop intro Three.js shader scene: Light Slot (Snap Back).
import * as THREE from "./vendor/three.module.min.js"
import { EASE, K, T, lerp, noise, ring, seg } from "./timeline.js"

const { EffectComposer, OutputPass, RenderPass, ShaderPass, UnrealBloomPass } = THREE

const MARK = {
  top: "#fefefe",
  bottom: "#a7a7a7",
  tileTop: "#1b1a18",
}

const Z_NEAR = 300

const Z_TILE = 52 / 3

const TILE_HALF = 48 / Z_TILE

const TILE_RADIUS = 21 / Z_TILE

const PASS_VERT = `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`

const pass = (fragmentShader, uniforms = {}) =>
  new ShaderPass({
    uniforms: { tDiffuse: { value: null }, ...uniforms },
    vertexShader: PASS_VERT,
    fragmentShader,
  })

const FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform vec2 uView, uC, uFocus, uLight, uLight2, uLight3, uRingC;
uniform float uT, uZ, uOpen, uLitW, uSlotE, uRay, uReach, uFlood, uFloodR, uCavE, uStreak, uStreakLen, uHot, uMarkLit, uMarkA;
uniform float uTileA, uDimIn, uDimOut, uDimK, uReveal, uHalo, uFade, uRingR, uRingA, uRingW, uDust;
uniform vec3 uTileTop, uMarkTop, uMarkBot;

const float TILE_HALF = ${TILE_HALF.toFixed(5)};
const float TILE_RADIUS = ${TILE_RADIUS.toFixed(5)};

float hash21(vec2 p){ vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float vnoise(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f);
  return mix(mix(hash21(i), hash21(i+vec2(1,0)), f.x), mix(hash21(i+vec2(0,1)), hash21(i+1.), f.x), f.y);
}
float fbm(vec2 p){ float a = .5, s = 0.; for (int i = 0; i < 4; i++){ s += a*vnoise(p); p = p*2.03 + 17.1; a *= .5; } return s; }
float sdBox(vec2 p, vec2 b){ vec2 q = abs(p) - b; return length(max(q, 0.)) + min(max(q.x, q.y), 0.); }
vec3 toLinear(vec3 c){ return mix(c / 12.92, pow((c + .055) / 1.055, vec3(2.4)), step(.04045, c)); }

vec2 toMark(vec2 d){ return uFocus + (d - uC) / uZ; }
float sdLit(vec2 m, float minHalf){ return sdBox(m - vec2(1., 1.5), vec2(uLitW, max(uOpen * .5, minHalf))); }
float sdNotch(vec2 m){ return sdBox(m - vec2(.5, 1.5), vec2(1.5, uOpen * .5)); }
float sdMark(vec2 m){ return max(sdBox(m - 1.5, vec2(1.5)), -sdNotch(m)); }
float sdTile(vec2 m){ return sdBox(m - 1.5, vec2(TILE_HALF - TILE_RADIUS)) - TILE_RADIUS; }

float beams(vec2 q, float seed){
  vec2 u = q / max(length(q), .001);
  float wide = vnoise(u * 2.6 + seed + uT * .11);
  float fine = vnoise(u * 9.5 - seed * 1.7 - uT * .17);
  float hair = vnoise(u * 31. + seed * 3.1 + uT * .09);
  float v = wide * (.35 + .65 * fine) * (.7 + .3 * hair);
  return .025 + 9. * v * v * v;
}

float motes(vec2 d){
  float acc = 0.;
  for (int l = 0; l < 2; l++){
    float fl = float(l);
    float cell = mix(58., 150., fl);
    vec2 q = d + vec2(uT * 7., -uT * 11.) * mix(1., .5, fl) + fl * 311.;
    vec2 id = floor(q / cell), f = q - id * cell;
    float h = hash21(id + fl * 31.7), h2 = hash21(id + 7.3 + fl * 3.1);
    vec2 c = vec2(h, h2) * cell * .7 + cell * .15 + 5. * vec2(sin(uT * .7 + h * 40.), cos(uT * .6 + h2 * 40.));
    float rad = mix(.7, 1.7, hash21(id + 2.1)) * mix(1., 4.2, fl);
    float tw = pow(.5 + .5 * sin(uT * (1.4 + 3. * h) + h2 * 30.), 2.);
    acc += smoothstep(rad, rad * .2, length(f - c)) * tw * mix(1., .16, fl) * step(.35, hash21(id + 5.5));
  }
  return acc;
}

void main(){
  vec2 d = vec2(vUv.x, 1. - vUv.y) * uView;
  vec2 m = toMark(d);
  float px = 1. / uZ;
  float sT = sdTile(m), sM = sdMark(m), sL = sdLit(m, 0.);
  float inTile = clamp(.5 - sT / px, 0., 1.) * uTileA;
  float inMark = clamp(.5 - sM / px, 0., 1.);
  float inLit = clamp(.5 - sdLit(m, .85 * px) / px, 0., 1.);

  float dS = max(sL, 0.) * uZ;
  float reach = 1. / (1. + pow(dS / uReach, 1.3));
  float fog = .45 + 1.1 * fbm(d * .0042 + vec2(uT * .055, -uT * .03));
  float shaft = uRay * reach * fog * (.5 * beams(d - uLight, 3.7) + .4 * beams(d - uLight2, 11.3) + .34 * beams(d - uLight3, 23.9));
  shaft *= mix(.4, 1., smoothstep(0., 110., dS));
  shaft = .62 * (1. - exp(-shaft / .62));
  vec2 rq = d - uRingC;
  float rr = length(rq);
  vec3 ringC = vec3(0.);
  for (int c = 0; c < 3; c++){
    float R = uRingR + max(float(c) - 1., 0.) * (2. + uRingW * .1);
    float g = (rr - R) / uRingW;
    ringC[c] = exp(-g * g);
  }
  float ringBody = exp(-pow((rr - uRingR) / (uRingW * 3.2), 2.));

  float dim = mix(uDimIn, uDimOut, smoothstep(uRingR - 220., uRingR + 30., rr));
  float reveal = clamp(shaft * uReveal + ringBody * uRingA * .35, 0., .85);
  float alpha = dim * uDimK * (1. - reveal);
  vec3 col = vec3(0.);

  float shadow = uTileA * .55 * smoothstep(64., -6., sdTile(m - vec2(0., 18. * px)) / px);
  alpha += (1. - alpha) * shadow * shadow;
  float away = max(sT, 0.) / px;
  col += vec3(.56, .55, 1.) * uHalo / (1. + pow(away / 58., 2.));

  vec3 tile = mix(uTileTop, vec3(0.), clamp((m.y - 1.5 + TILE_HALF) / (2. * TILE_HALF) / .7, 0., 1.));
  tile = mix(tile, vec3(1.), .14 * smoothstep(-1.6 * px, -.6 * px, sT));
  tile = mix(tile, vec3(1.), .16 * clamp(.5 + sdTile(m - vec2(0., px)) / px, 0., 1.));
  col = mix(col, toLinear(tile) + vec3(.8, .84, 1.) * uHot * .07 / (1. + pow(length(m - 1.5) / 1.6, 4.)), inTile);
  alpha = mix(alpha, 1., inTile);

  float dl = max(sL, 0.);
  float brushed = .88 + .24 * vnoise(vec2(m.x * 3., m.y * 46.)) * vnoise(vec2(m.x * 19., m.y * 2.));
  float inward = smoothstep(0., .95, -sdBox(m - 1.5, vec2(1.5)));
  vec3 lit = vec3(.7, .76, 1.) * uSlotE * .12 * brushed * inward / (1. + pow(dl * 3.4, 2.));
  float wall = exp(-max(sdNotch(m), 0.) / .012) * smoothstep(uLitW + .012, uLitW - .012, abs(m.x - 1.));
  lit += vec3(.9, .93, 1.) * uSlotE * .32 * wall;
  col += lit * inMark * (1. - uMarkLit);
  vec3 mark = toLinear(mix(uMarkTop, uMarkBot, clamp(m.y / 3., 0., 1.))) + vec3(.93, .95, 1.) * uHot;
  col = mix(col, mark, inMark * uMarkLit * uMarkA);
  alpha = mix(alpha, 1., inMark * uMarkLit * uMarkA);

  vec2 lq = (d - uLight) / uZ;
  float cavity = mix(1., .3, smoothstep(.03, .35, uOpen)) + 1.05 * exp(-dot(lq, lq) * 3.2) + .1 * vnoise(vec2(m.x * 3. + uT * .5, m.y * 5. - uT * .8));
  cavity *= .62 + .38 * smoothstep(0., .07, -sL) + smoothstep(.16, .02, uOpen);
  col += mix(vec3(.74, .8, 1.), vec3(.95, .96, 1.), smoothstep(.5, 1.2, cavity)) * uCavE * inLit * cavity;

  col += mix(vec3(.46, .52, 1.), vec3(.95, .97, 1.), smoothstep(0., .55, shaft)) * shaft;
  col += vec3(.9, .93, 1.) * motes(d) * shaft * (.25 + shaft) * 7. * uDust;
  vec2 sq = d - uLight;
  float along = abs(sq.x) / uStreakLen;
  float fall = 1. / (1. + along * along * along);
  col += (vec3(1.) * exp(-abs(sq.y) / 1.7) + vec3(.4, .46, 1.) * .3 * exp(-abs(sq.y) / 10.)) * fall * uStreak;
  col += ringC * vec3(.82, .88, 1.) * uRingA;
  col += vec3(.96, .975, 1.) * uFlood * exp(-dot(sq, sq) / (uFloodR * uFloodR));

  col *= uFade;
  gl_FragColor = vec4(col, clamp(alpha, 0., 1.));
}`

const SHOULDER_FRAG = /* glsl */ `
uniform sampler2D tDiffuse;
varying vec2 vUv;
void main(){
  vec4 c = texture2D(tDiffuse, vUv);
  vec3 hi = .88 + .12 * (1. - exp(-(c.rgb - .88) / .12));
  gl_FragColor = vec4(mix(c.rgb, hi, step(.88, c.rgb)), c.a);
}`

const LENS_FRAG = /* glsl */ `
uniform sampler2D tDiffuse;
uniform vec2 uCenter, uPx;
uniform float uCA, uGrain, uFrame;
varying vec2 vUv;
float h21(vec2 p){ vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
void main(){
  vec2 dir = vUv - uCenter;
  vec4 c = texture2D(tDiffuse, vUv);
  vec4 a = texture2D(tDiffuse, vUv - dir * uCA);
  vec4 b = texture2D(tDiffuse, vUv + dir * uCA * 1.4);
  c = vec4(a.r, c.g, b.b, max(c.a, max(a.a, b.a) * step(.0001, uCA)));
  float lum = max(c.r, max(c.g, c.b));
  float n = h21(floor(vUv / uPx) + uFrame * 17.) - .5;
  c.rgb = max(c.rgb + n * uGrain * sqrt(lum) * (1.15 - lum), 0.);
  gl_FragColor = c;
}`

const ALPHA_LIFT_FRAG = /* glsl */ `
uniform sampler2D tDiffuse;
varying vec2 vUv;
void main(){
  vec4 c = texture2D(tDiffuse, vUv);
  float a = clamp(max(c.a, max(c.r, max(c.g, c.b))), 0.0, 1.0);
  gl_FragColor = vec4(min(c.rgb, vec3(a)), a);
}`

function srgbVec3(hex) {
  const c = new THREE.Color()
  c.setStyle(hex, THREE.SRGBColorSpace)
  c.convertLinearToSRGB()

  return new THREE.Vector3(c.r, c.g, c.b)
}

export function createSnapScene({ canvas, metrics }) {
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
  renderer.toneMapping = THREE.NoToneMapping
  renderer.outputColorSpace = THREE.SRGBColorSpace

  const scene = new THREE.Scene()
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)

  const target = new THREE.WebGLRenderTarget(metrics.bw, metrics.bh, {
    type: THREE.HalfFloatType,
    samples: 0,
  })

  const composer = new EffectComposer(renderer, target)
  composer.setPixelRatio(metrics.renderScale)
  composer.setSize(metrics.vw, metrics.vh)

  const renderPass = new RenderPass(scene, camera)
  renderPass.clearAlpha = 0
  const bloomPass = new UnrealBloomPass(new THREE.Vector2(metrics.vw, metrics.vh), 0.22, 0.4, 1.0)
  const shoulderPass = pass(SHOULDER_FRAG)

  const lensPass = pass(LENS_FRAG, {
    uCenter: { value: new THREE.Vector2(0.5, 0.5) },
    uPx: { value: new THREE.Vector2() },
    uCA: { value: 0 },
    uGrain: { value: 0.07 },
    uFrame: { value: 0 },
  })

  const alphaLiftPass = pass(ALPHA_LIFT_FRAG)

  composer.addPass(renderPass)
  composer.addPass(bloomPass)
  composer.addPass(shoulderPass)
  composer.addPass(new OutputPass())
  composer.addPass(lensPass)
  composer.addPass(alphaLiftPass)

  const U = {}

  for (const k of [
    "uT",
    "uZ",
    "uOpen",
    "uLitW",
    "uSlotE",
    "uRay",
    "uReach",
    "uFlood",
    "uFloodR",
    "uCavE",
    "uStreak",
    "uStreakLen",
    "uHot",
    "uMarkLit",
    "uMarkA",
    "uTileA",
    "uDimIn",
    "uDimOut",
    "uDimK",
    "uReveal",
    "uHalo",
    "uFade",
    "uRingR",
    "uRingA",
    "uRingW",
    "uDust",
  ]) {
    U[k] = { value: 0 }
  }

  for (const k of ["uView", "uC", "uFocus", "uLight", "uLight2", "uLight3", "uRingC"]) {
    U[k] = { value: new THREE.Vector2() }
  }

  U.uTileTop = { value: srgbVec3(MARK.tileTop) }
  U.uMarkTop = { value: srgbVec3(MARK.top) }
  U.uMarkBot = { value: srgbVec3(MARK.bottom) }

  const geo = new THREE.BufferGeometry()
  geo.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3))
  geo.setAttribute("uv", new THREE.Float32BufferAttribute([0, 0, 2, 0, 0, 2], 2))

  const quad = new THREE.Mesh(
    geo,
    new THREE.ShaderMaterial({
      uniforms: U,
      vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }`,
      fragmentShader: FRAG,
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending,
    }),
  )

  quad.frustumCulled = false
  scene.add(quad)

  function update(t, m) {
    const k = m.scale
    const viewW = m.vw / k
    const viewH = m.vh / k
    const pre = t < 0
    const tt = Math.max(t, 0)
    const p = seg(tt, T.open, T.end)
    const post = Math.max(0, tt - T.hit)
    const hit = tt >= T.hit ? 1 : 0
    const on = pre ? 0 : seg(tt, T.ignite, T.ignite + 0.05)
    const out = seg(tt, T.end, T.hit) ** 2.2
    const zoomed = seg(tt, T.end, T.hit)

    const near =
      Z_NEAR *
      (1 + 0.07 * seg(Math.min(tt, T.end), T.ignite, T.end)) *
      (1 + 0.035 * EASE.inQuad(seg(Math.min(tt, T.end), T.end - 0.22, T.end)))

    const bounce = -0.11 * Math.exp(-post * 9) * Math.sin(post * 24) * hit
    const Z = near * (Z_TILE / near) ** out * (1 + bounce)
    const far = (Z / near) ** 0.55
    const focusX = lerp(1, 1.5, out)
    const focusY = 1.5
    const tileX = viewW / 2
    const tileY = viewH / 2 - 74
    const cx = lerp(viewW / 2, tileX, out) + ring(tt, T.hit, 7, 11, 41)
    const cy = lerp(viewH / 2, tileY, out) + ring(tt, T.hit + 0.015, 5, 11, 33)

    const lx = K(tt, [
      [T.ignite, -0.62],
      [2.3, 0.6, "inOutSine"],
      [T.end, 0, "inOutSine"],
    ])

    const ly = K(tt, [
      [T.ignite, -0.1],
      [2.0, 0.14, "inOutSine"],
      [T.end, 0, "inOutSine"],
    ])

    const rest = lerp(1, 1.5, seg(post, 0, 0.5))
    const lmx = lerp(1 + lx, rest, zoomed)
    const lmy = lerp(1.5 + ly * Math.max(0.2, p), 1.5, zoomed)
    const flicker = 1 + 0.5 * (noise(tt * 34) - 0.5) * (1 - seg(tt, T.ignite, T.ignite + 0.9))
    const open = on * (0.008 + 0.78 * p ** 3.4) + 0.212 * zoomed
    const build = on * flicker

    const toScreen = (mx, my) => [cx + Z * (mx - focusX), cy + Z * (my - focusY)]
    const l1 = toScreen(lmx, lmy)

    const l2 = toScreen(
      lerp(1 - lx * 0.8, rest, zoomed),
      lerp(1.5 - ly * Math.max(0.2, p), 1.5, zoomed),
    )

    const l3 = toScreen(lerp(1 + 0.75 * Math.sin(tt * 0.9 + 2), rest, zoomed), 1.5)
    const rc = toScreen(1.5, 1.5)

    U.uT.value = tt
    U.uView.value.set(viewW, viewH)
    U.uZ.value = Z
    U.uC.value.set(cx, cy)
    U.uFocus.value.set(focusX, focusY)
    U.uLight.value.set(l1[0], l1[1])
    U.uLight2.value.set(l2[0], l2[1])
    U.uLight3.value.set(l3[0], l3[1])
    U.uRingC.value.set(rc[0], rc[1])
    U.uOpen.value = open
    U.uLitW.value = pre ? 0 : EASE.outExpo(seg(tt, T.ignite, T.ignite + 0.5))
    U.uSlotE.value = build * lerp(1.25, 1.9, p) * Math.exp(-post * 9)
    U.uCavE.value = build * lerp(1.25, 0.8, seg(open, 0.03, 0.35)) * Math.exp(-post * 9)

    const rays = build * lerp(0.09, 0.17, p ** 1.2)
    const reach = lerp(70, 360, p ** 1.6)
    U.uRay.value = rays * lerp(1, 0.22, seg(post, 0, 1.4))
    U.uReach.value = Math.max(66, reach * far)
    U.uReveal.value = 0.22
    U.uDust.value = lerp(1, 0.4, seg(post, 0, 1.5))
    U.uFlood.value = 0
    U.uFloodR.value = lerp(220, 110, EASE.outExpo(seg(post, 0, 0.6)))

    const streak = build * (0.5 + 1.1 * p + 2.4 * Math.exp(-(tt - T.ignite) * 5))
    const streakLen = lerp(110, 420, p) + 220 * Math.exp(-(tt - T.ignite) * 5)
    U.uStreak.value = streak * Math.exp(-post * 2.2) + hit * 2.4 * Math.exp(-post * 4)
    U.uStreakLen.value = Math.max(110, streakLen * far) + hit * 600 * Math.exp(-post * 6)

    const small = pre ? 0 : seg(tt, T.hit, T.hit + 0.05)
    U.uHot.value = hit * 5 * Math.exp(-post * 2.5) * small
    U.uMarkLit.value = small
    U.uMarkA.value = pre ? 0 : 1
    U.uTileA.value = pre ? 0 : seg(tt, T.end + 0.04, T.end + 0.2)
    U.uHalo.value =
      small *
      (0.8 * Math.exp(-post * 1.6) + 0.11 * seg(post, 0.3, 1.2) * (1 + 0.16 * Math.sin(tt * 1.25)))
    U.uRingR.value = hit ? 1700 * EASE.outCubic(seg(post, 0, 1.1)) : -400
    U.uRingA.value = hit * 0.75 * (1 - seg(post, 0, 1.1)) ** 2
    U.uRingW.value = lerp(9, 70, seg(post, 0, 1.1))
    U.uDimIn.value = pre ? 0 : 0.86
    U.uDimOut.value = pre ? 0 : 0.975 * EASE.outCubic(seg(tt, 0, 0.8))
    U.uDimK.value = 1
    U.uFade.value = 1

    lensPass.uniforms.uCenter.value.set(rc[0] / viewW, 1 - rc[1] / viewH)
    lensPass.uniforms.uPx.value.set(1 / m.bw, 1 / m.bh)
    lensPass.uniforms.uCA.value = hit * 0.006 * Math.exp(-post * 6.5)
    lensPass.uniforms.uFrame.value = Math.floor(tt * 60) % 600
  }

  return {
    renderer,
    render(t, dt, m) {
      update(t, m)
      composer.render(dt)
    },
    resize(m) {
      renderer.setPixelRatio(m.renderScale)
      renderer.setSize(m.vw, m.vh, false)
      composer.setPixelRatio(m.renderScale)
      composer.setSize(m.vw, m.vh)
      bloomPass.setSize(m.vw, m.vh)
    },
  }
}
