{
  const canvas = document.getElementById("signin-ferro")

  if (canvas instanceof HTMLCanvasElement) {
    const panel = canvas.closest(".signin-art") ?? canvas
    const desktopQuery = matchMedia("(min-width: 761px)")
    const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)")

    const PAD = 0.14
    const SPAN = 1 - 2 * PAD

    /**
     * @param {number} u
     * @param {number} v
     */
    const blockSdfUV = (u, v) => {
      const x = ((u - PAD) / SPAN) * 3 - 1.5
      const y = ((v - PAD) / SPAN) * 3 - 1.5
      const ox = Math.abs(x) - 1.5
      const oy = Math.abs(y) - 1.5
      const dOuter = Math.hypot(Math.max(ox, 0), Math.max(oy, 0)) + Math.min(Math.max(ox, oy), 0)
      const sx = Math.abs(x + 1) - 1.5
      const sy = Math.abs(y) - 0.5
      const dSlot = Math.hypot(Math.max(sx, 0), Math.max(sy, 0)) + Math.min(Math.max(sx, sy), 0)

      return Math.max(dOuter, -dSlot)
    }

    const buildBlockTextureData = () => {
      const W = 256
      const OUT = 512
      const mask = new Uint8Array(W * W)
      /** @type {number[]} */
      const interior = []

      for (let y = 0; y < W; y++) {
        const v = (y + 0.5) / W

        for (let x = 0; x < W; x++) {
          const u = (x + 0.5) / W

          mask[y * W + x] = blockSdfUV(u, v) <= 0 ? 1 : 0
        }
      }

      /** @type {number[]} */
      const red = []
      /** @type {number[]} */
      const black = []

      for (let y = 1; y < W - 1; y++) {
        for (let x = 1; x < W - 1; x++) {
          const idx = y * W + x

          if (!mask[idx]) continue

          if (
            !mask[idx - 1] ||
            !mask[idx + 1] ||
            !mask[idx - W] ||
            !mask[idx + W] ||
            !mask[idx - W - 1] ||
            !mask[idx - W + 1] ||
            !mask[idx + W - 1] ||
            !mask[idx + W + 1]
          ) {
            continue
          }

          interior.push(idx)

          if ((x + y) % 2 === 0) red.push(idx)
          else black.push(idx)
        }
      }

      const uField = new Float32Array(W * W)
      const omega = 1.88
      const C = 0.01

      for (let iter = 0; iter < 55; iter++) {
        for (const idx of red) {
          const sumN =
            (uField[idx + 1] ?? 0) +
            (uField[idx - 1] ?? 0) +
            (uField[idx - W] ?? 0) +
            (uField[idx + W] ?? 0)

          uField[idx] = omega * ((C + sumN) * 0.25) + (1 - omega) * (uField[idx] ?? 0)
        }

        for (const idx of black) {
          const sumN =
            (uField[idx + 1] ?? 0) +
            (uField[idx - 1] ?? 0) +
            (uField[idx - W] ?? 0) +
            (uField[idx + W] ?? 0)

          uField[idx] = omega * ((C + sumN) * 0.25) + (1 - omega) * (uField[idx] ?? 0)
        }
      }

      let maxVal = 1e-6

      for (const idx of interior) {
        const val = uField[idx] ?? 0

        if (val > maxVal) maxVal = val
      }

      /**
       * @param {number} u
       * @param {number} v
       */
      const samplePoisson = (u, v) => {
        const fx = u * W - 0.5
        const fy = v * W - 0.5
        const x0 = Math.max(0, Math.min(W - 1, Math.floor(fx)))
        const y0 = Math.max(0, Math.min(W - 1, Math.floor(fy)))
        const x1 = Math.min(W - 1, x0 + 1)
        const y1 = Math.min(W - 1, y0 + 1)
        const tx = Math.max(0, Math.min(1, fx - x0))
        const ty = Math.max(0, Math.min(1, fy - y0))
        const v00 = uField[y0 * W + x0] ?? 0
        const v10 = uField[y0 * W + x1] ?? 0
        const v01 = uField[y1 * W + x0] ?? 0
        const v11 = uField[y1 * W + x1] ?? 0
        const a = v00 + (v10 - v00) * tx
        const b = v01 + (v11 - v01) * tx

        return (a + (b - a) * ty) / maxVal
      }

      const pixels = new Uint8Array(OUT * OUT * 4)
      const invOut = 1 / OUT
      const sub = [-0.375, -0.125, 0.125, 0.375]

      for (let y = 0; y < OUT; y++) {
        for (let x = 0; x < OUT; x++) {
          const u = (x + 0.5) * invOut
          const v = (y + 0.5) * invOut
          const sdf = blockSdfUV(u, v)
          let alpha = 0

          if (sdf < -0.04) {
            alpha = 1
          } else if (sdf <= 0.04) {
            let hits = 0

            for (const sy of sub) {
              const sv = (y + 0.5 + sy) * invOut

              for (const sx of sub) {
                if (blockSdfUV((x + 0.5 + sx) * invOut, sv) <= 0) hits++
              }
            }

            alpha = hits / 16
          }

          const edgeGrad = alpha > 0 ? Math.max(0, Math.min(1, 1 - samplePoisson(u, v))) : 1
          const px = (y * OUT + x) * 4

          pixels[px] = Math.round(edgeGrad * 255)
          pixels[px + 1] = Math.round(alpha * 255)
          pixels[px + 2] = 0
          pixels[px + 3] = 255
        }
      }

      return { width: OUT, height: OUT, pixels }
    }

    const VERTEX_SHADER = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_pos;
out vec2 v_uv;
void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
  v_uv = vec2(a_pos.x * 0.5 + 0.5, 0.5 - a_pos.y * 0.5);
}`

    const FRAGMENT_SHADER = `#version 300 es
precision highp float;
uniform sampler2D u_image;
uniform vec2 u_resolution;
uniform float u_time;
uniform vec2 u_pointer;
uniform float u_pointerActive;
in vec2 v_uv;
out vec4 fragColor;

vec3 permute(vec3 x) { return mod(((x * 34.0) + 1.0) * x, 289.0); }
float snoise(vec2 v) {
  const vec4 C = vec4(0.211324865405187, 0.366025403784439,
    -0.577350269189626, 0.024390243902439);
  vec2 i = floor(v + dot(v, C.yy));
  vec2 x0 = v - i + dot(i, C.xx);
  vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vec4 x12 = x0.xyxy + C.xxzz;
  x12.xy -= i1;
  i = mod(i, 289.0);
  vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
  vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);
  m = m * m;
  m = m * m;
  vec3 x = 2.0 * fract(p * C.www) - 1.0;
  vec3 h = abs(x) - 0.5;
  vec3 ox = floor(x + 0.5);
  vec3 a0 = x - ox;
  m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);
  vec3 g;
  g.x = a0.x * x0.x + h.x * x0.y;
  g.yz = a0.yz * x12.xz + h.yz * x12.yw;
  return 130.0 * dot(m, g);
}

float blurEdge3x3(sampler2D tex, vec2 uv, vec2 dudx, vec2 dudy, float radius, float centerSample) {
  vec2 texel = 1.0 / vec2(textureSize(tex, 0));
  vec2 r = radius * texel;
  float sum = 4.0 * centerSample;
  sum += 2.0 * textureGrad(tex, uv + vec2(0.0, -r.y), dudx, dudy).r;
  sum += 2.0 * textureGrad(tex, uv + vec2(0.0, r.y), dudx, dudy).r;
  sum += 2.0 * textureGrad(tex, uv + vec2(-r.x, 0.0), dudx, dudy).r;
  sum += 2.0 * textureGrad(tex, uv + vec2(r.x, 0.0), dudx, dudy).r;
  sum += 1.0 * textureGrad(tex, uv + vec2(-r.x, -r.y), dudx, dudy).r;
  sum += 1.0 * textureGrad(tex, uv + vec2(r.x, -r.y), dudx, dudy).r;
  sum += 1.0 * textureGrad(tex, uv + vec2(-r.x, r.y), dudx, dudy).r;
  sum += 1.0 * textureGrad(tex, uv + vec2(r.x, r.y), dudx, dudy).r;
  return sum / 16.0;
}

float dither(vec2 fc) {
  return (fract(sin(dot(0.014 * fc, vec2(12.9898, 78.233))) * 43758.5453123) - 0.5) / 255.0;
}

float ferroHeight(vec2 uv, float edge, vec2 magnet, float t) {
  vec2 c = uv - 0.5;
  float ang = atan(c.y, c.x - 0.06);
  float rad = length(c - vec2(0.06, 0.0));

  vec2 flowUV = vec2(ang * 2.1 - t * 0.95, rad * 8.5);
  float warp = snoise(uv * 3.8 + vec2(t * 0.38, -t * 0.25));

  float n1 = 1.0 - abs(snoise(flowUV + vec2(warp * 0.65, -warp * 0.45)));
  float ridge1 = pow(clamp(n1, 0.0, 1.0), 2.3);

  float n2 = 1.0 - abs(snoise(uv * 11.0 + vec2(-t * 0.72, t * 0.48) + warp * 1.1));
  float ridge2 = pow(clamp(n2, 0.0, 1.0), 3.0);

  vec2 toMag = uv - magnet;
  float magDist = length(toMag);
  float magAng = atan(toMag.y, toMag.x);
  float magEnv = exp(-magDist * 4.2);
  float spikeRings = 0.5 + 0.5 * cos(magDist * 46.0 - t * 4.2);
  float spikeRays = 0.5 + 0.5 * cos(magAng * 12.0 + warp * 2.2);
  float spikes = magEnv * pow(spikeRings * (0.45 + 0.55 * spikeRays), 1.35) * 0.85;

  float dome = sqrt(max(0.0, 1.0 - pow(edge, 1.7)));
  return dome * 0.45 + (ridge1 * 0.42 + ridge2 * 0.22 + spikes) * (0.35 + 0.65 * dome);
}

void main() {
  vec2 uv = v_uv;
  vec2 dudx = dFdx(uv);
  vec2 dudy = dFdy(uv);
  vec4 img = textureGrad(u_image, uv, dudx, dudy);
  float alpha = img.g;
  if (alpha <= 0.001) {
    fragColor = vec4(0.0);
    return;
  }

  float t = u_time;
  float edge = blurEdge3x3(u_image, uv, dudx, dudy, 4.0, img.r);

  vec2 idleMag = vec2(0.54 + cos(t * 0.85) * 0.24, 0.50 + sin(t * 1.15) * 0.26);
  vec2 ptrUV = vec2(0.5 + u_pointer.x * 0.42, 0.5 - u_pointer.y * 0.42);
  vec2 magnet = mix(idleMag, ptrUV, u_pointerActive);

  float eps = 0.0038;
  float hC = ferroHeight(uv, edge, magnet, t);
  float hR = ferroHeight(uv + vec2(eps, 0.0), textureGrad(u_image, uv + vec2(eps, 0.0), dudx, dudy).r, magnet, t);
  float hL = ferroHeight(uv - vec2(eps, 0.0), textureGrad(u_image, uv - vec2(eps, 0.0), dudx, dudy).r, magnet, t);
  float hD = ferroHeight(uv + vec2(0.0, eps), textureGrad(u_image, uv + vec2(0.0, eps), dudx, dudy).r, magnet, t);
  float hU = ferroHeight(uv - vec2(0.0, eps), textureGrad(u_image, uv - vec2(0.0, eps), dudx, dudy).r, magnet, t);

  vec3 N = normalize(vec3((hL - hR) * 4.8, (hD - hU) * 4.8, 0.38));
  vec3 V = vec3(0.0, 0.0, 1.0);
  vec3 R = reflect(-V, N);

  vec3 L1 = normalize(vec3(-0.48, 0.62, 0.72));
  vec3 L2 = normalize(vec3(0.65, -0.35, 0.66));
  vec3 H1 = normalize(L1 + V);
  vec3 H2 = normalize(L2 + V);

  float spec1 = pow(max(dot(N, H1), 0.0), 58.0);
  float spec2 = pow(max(dot(N, H2), 0.0), 28.0);
  float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.2);

  float skyBand = smoothstep(0.18, 0.72, R.y) * smoothstep(0.6, 0.05, abs(R.x + 0.18));
  float steelRim = smoothstep(-0.3, 0.5, R.x) * fresnel;

  vec3 col = vec3(0.025, 0.027, 0.032) + vec3(0.06, 0.065, 0.078) * smoothstep(0.25, 0.85, hC);
  col += vec3(0.85, 0.90, 0.98) * skyBand * 0.88;
  col += vec3(1.55, 1.58, 1.66) * spec1;
  col += vec3(0.42, 0.58, 0.86) * spec2 * 0.78;
  col += vec3(0.62, 0.74, 0.92) * steelRim * 0.58;

  float edgeRim = smoothstep(0.62, 0.97, edge) * (0.28 + 0.72 * fresnel);
  col += vec3(0.72, 0.78, 0.88) * edgeRim * 0.55;

  col = (col * (2.5 * col + 0.03)) / (col * (2.4 * col + 0.58) + 0.14);
  col += dither(gl_FragCoord.xy);
  col = clamp(col, 0.0, 1.0);

  fragColor = vec4(col * alpha, alpha);
}`

    let initialized = false
    let rafId = 0

    const init = () => {
      if (initialized || !desktopQuery.matches) return

      const gl = canvas.getContext("webgl2", {
        alpha: true,
        premultipliedAlpha: true,
        antialias: false,
        powerPreference: "high-performance",
      })

      if (!gl) return

      /**
       * @param {number} type
       * @param {string} src
       */
      const compile = (type, src) => {
        const shader = gl.createShader(type)

        if (!shader) return null

        gl.shaderSource(shader, src)
        gl.compileShader(shader)

        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
          gl.deleteShader(shader)

          return null
        }

        return shader
      }

      const vs = compile(gl.VERTEX_SHADER, VERTEX_SHADER)
      const fs = compile(gl.FRAGMENT_SHADER, FRAGMENT_SHADER)
      const prog = gl.createProgram()

      if (!vs || !fs || !prog) return

      gl.attachShader(prog, vs)
      gl.attachShader(prog, fs)
      gl.linkProgram(prog)

      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        gl.deleteProgram(prog)

        return
      }

      initialized = true
      canvas.dataset.ready = "true"
      gl.useProgram(prog)

      const vao = gl.createVertexArray()
      const vbo = gl.createBuffer()

      gl.bindVertexArray(vao)
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo)
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
      gl.enableVertexAttribArray(0)
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)

      const data = buildBlockTextureData()
      const tex = gl.createTexture()

      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, tex)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        data.width,
        data.height,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        data.pixels,
      )
      gl.generateMipmap(gl.TEXTURE_2D)
      gl.uniform1i(gl.getUniformLocation(prog, "u_image"), 0)

      const locRes = gl.getUniformLocation(prog, "u_resolution")
      const locTime = gl.getUniformLocation(prog, "u_time")
      const locPtr = gl.getUniformLocation(prog, "u_pointer")
      const locPtrActive = gl.getUniformLocation(prog, "u_pointerActive")

      let targetX = 0
      let targetY = 0
      let targetActive = 0
      let curX = 0
      let curY = 0
      let curActive = 0
      let simTime = 1.6
      let lastNow = performance.now()

      panel.addEventListener("pointermove", (event) => {
        if (!(event instanceof PointerEvent)) return

        const rect = canvas.getBoundingClientRect()

        if (!rect.width || !rect.height) return

        targetX = Math.max(-1, Math.min(1, ((event.clientX - rect.left) / rect.width) * 2 - 1))
        targetY = Math.max(-1, Math.min(1, -(((event.clientY - rect.top) / rect.height) * 2 - 1)))
        targetActive = 1
      })

      panel.addEventListener("pointerleave", () => {
        targetX = 0
        targetY = 0
        targetActive = 0
      })

      const resize = () => {
        const rect = canvas.getBoundingClientRect()
        const dpr = Math.min(window.devicePixelRatio || 1, 2)
        const w = Math.max(2, Math.round(rect.width * dpr))
        const h = Math.max(2, Math.round(rect.height * dpr))

        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w
          canvas.height = h
        }
      }

      const draw = () => {
        resize()
        gl.viewport(0, 0, canvas.width, canvas.height)
        gl.clearColor(0, 0, 0, 0)
        gl.clear(gl.COLOR_BUFFER_BIT)
        gl.useProgram(prog)
        gl.bindVertexArray(vao)
        gl.uniform2f(locRes, canvas.width, canvas.height)
        gl.uniform1f(locTime, simTime)
        gl.uniform2f(locPtr, curX, curY)
        gl.uniform1f(locPtrActive, curActive)
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
      }

      /** @param {number} now */
      const tick = (now) => {
        rafId = 0

        if (document.hidden || !desktopQuery.matches) return

        const dt = Math.min(0.05, (now - lastNow) * 0.001)

        lastNow = now
        simTime += dt
        curX += (targetX - curX) * 0.1
        curY += (targetY - curY) * 0.1
        curActive += (targetActive - curActive) * 0.08
        draw()

        if (!reducedMotion.matches) {
          rafId = requestAnimationFrame(tick)
        }
      }

      const start = () => {
        if (rafId || document.hidden || !desktopQuery.matches) return

        lastNow = performance.now()
        draw()

        if (!reducedMotion.matches) {
          rafId = requestAnimationFrame(tick)
        }
      }

      if (typeof ResizeObserver === "function") {
        new ResizeObserver(() => {
          if (desktopQuery.matches) draw()
        }).observe(canvas)
      }

      document.addEventListener("visibilitychange", () => {
        if (document.hidden) {
          if (rafId) {
            cancelAnimationFrame(rafId)
            rafId = 0
          }
        } else {
          start()
        }
      })

      desktopQuery.addEventListener("change", () => {
        if (desktopQuery.matches) start()
        else if (rafId) {
          cancelAnimationFrame(rafId)
          rafId = 0
        }
      })

      reducedMotion.addEventListener("change", () => {
        if (reducedMotion.matches) {
          if (rafId) {
            cancelAnimationFrame(rafId)
            rafId = 0
          }

          draw()
        } else {
          start()
        }
      })

      start()
    }

    init()
    desktopQuery.addEventListener("change", init)
  }
}
