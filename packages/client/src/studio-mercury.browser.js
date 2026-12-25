{
  const surface = document.querySelector(".bp-mercury")

  if (surface instanceof HTMLCanvasElement) startMercury(surface)

  /** @param {HTMLCanvasElement} canvas */
  function startMercury(canvas) {
    const MERCURY_VERT = `#version 300 es
precision mediump float;
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`

    const HERO_MERCURY_FRAG = `#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 fragColor;

uniform vec2 u_res;
uniform float u_time;
uniform float u_light;

mat2 rot2(float a) {
  float c = cos(a), s = sin(a);
  return mat2(c, -s, s, c);
}

vec2 hash2(vec2 p) {
  p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
  return -1.0 + 2.0 * fract(sin(p) * 43758.5453123);
}

float gnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(dot(hash2(i), f), dot(hash2(i + vec2(1.0, 0.0)), f - vec2(1.0, 0.0)), u.x),
    mix(dot(hash2(i + vec2(0.0, 1.0)), f - vec2(0.0, 1.0)), dot(hash2(i + vec2(1.0, 1.0)), f - vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.55;
  for (int i = 0; i < 3; i++) {
    v += a * gnoise(p);
    p = rot2(0.6) * p * 1.9 + vec2(1.7, -1.2);
    a *= 0.5;
  }
  return v;
}

float mercuryEnv(float x, float hi, float lo, float dome, float soft, float tint) {
  float p = fract(x);
  float band = 0.25 + 0.72 * dome;
  float fw = max(soft, fwidth(x) * 1.5);
  float v = mix(lo, hi, smoothstep(0.0, fw, p) * (1.0 - smoothstep(band - fw, band + fw, p)));
  float rampStart = band + 0.08;
  float ramp = smoothstep(0.0, 1.0, clamp((p - rampStart) / max(1.0 - rampStart, 0.001), 0.0, 1.0));
  v = mix(v, mix(hi, lo, ramp), smoothstep(rampStart - fw * 0.5, rampStart + fw * 0.5, p));
  return 1.0 - min(1.0, (1.0 - v) / max(tint, 0.0001));
}

vec3 sampleChromatic(float coord, float dome, float dispScale, float lightMode) {
  float dispR = dispScale * 0.011;
  float dispB = dispScale * 0.016;
  vec3 tint = mix(vec3(0.243, 0.263, 0.314), vec3(0.55, 0.57, 0.62), lightMode);
  vec3 hi = mix(vec3(0.98, 0.985, 1.0), vec3(1.0, 0.996, 0.985), lightMode);
  vec3 lo = mix(vec3(0.07, 0.075, 0.095), vec3(0.66, 0.65, 0.68), lightMode);
  vec3 m;
  m.r = mercuryEnv(coord + dispR, hi.r, lo.r, dome, 0.032, tint.r);
  m.g = mercuryEnv(coord,         hi.g, lo.g, dome, 0.032, tint.g);
  m.b = mercuryEnv(coord - dispB, hi.b, lo.b, dome, 0.032, tint.b);
  return m;
}

void main() {
  vec2 res = max(u_res, vec2(1.0));
  float aspect = res.x / res.y;
  vec2 p = v_uv - 0.5;
  vec2 uv = p;
  if (aspect > 1.0) uv.x *= aspect;
  else uv.y /= aspect;

  vec3 back = mix(vec3(0.039, 0.039, 0.043), vec3(0.973, 0.965, 0.945), u_light);

  float a = u_time * 0.55;
  float n1 = fbm(uv * 1.1 + vec2(0.5712, -0.3672) + vec2(sin(a), cos(a * 0.8)) * 0.16);
  float n2 = fbm(uv * 1.8 + vec2(-0.4488, 0.6528) + vec2(cos(a * 0.7), sin(a * 0.9)) * 0.184 + n1 * 0.8);
  float ring = sin(length(uv * vec2(0.85, 1.15) + vec2(0.0, 0.18)) * 3.2 - 1.632 + sin(a * 0.65) * 0.24 + n2 * 2.4);
  float mask = smoothstep(-0.35, 0.92, ring) * smoothstep(0.0, 0.35, v_uv.y) * smoothstep(1.0, 0.45, v_uv.y);
  float centerDim = 0.25 + 0.75 * smoothstep(0.08, 0.55, length(p * vec2(1.1, 1.5)));
  vec3 metal = sampleChromatic(ring * 1.1 + n1 * 1.6 - 0.816 + sin(a * 0.5) * 0.22, 0.45, 2.0, u_light);
  float blend = mask * centerDim * (u_light > 0.5 ? 0.38 : 0.62);
  vec3 col = mix(back, metal, clamp(blend, 0.0, 1.0));

  float grain = (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
  fragColor = vec4(clamp(col + grain, 0.0, 1.0), 1.0);
}`

    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
    })

    if (!gl) return

    /** @param {number} type @param {string} source */
    const compile = (type, source) => {
      const made = gl.createShader(type)

      if (!made) return null
      gl.shaderSource(made, source)
      gl.compileShader(made)

      if (!gl.getShaderParameter(made, gl.COMPILE_STATUS)) {
        gl.deleteShader(made)

        return null
      }

      return made
    }

    const vs = compile(gl.VERTEX_SHADER, MERCURY_VERT)
    const fs = compile(gl.FRAGMENT_SHADER, HERO_MERCURY_FRAG)

    if (!vs || !fs) return

    const program = gl.createProgram()
    gl.attachShader(program, vs)
    gl.attachShader(program, fs)
    gl.linkProgram(program)

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return

    gl.useProgram(program)
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    const loc = gl.getAttribLocation(program, "a_pos")
    gl.enableVertexAttribArray(loc)
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0)

    const uRes = gl.getUniformLocation(program, "u_res")
    const uTime = gl.getUniformLocation(program, "u_time")
    const uLight = gl.getUniformLocation(program, "u_light")
    const host = canvas
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches
    const lightMedia = matchMedia("(prefers-color-scheme: light)")
    let simTime = 5.4
    let lastTs = 0
    let frame = 0
    let onScreen = true

    const isLight = () => {
      const theme = document.documentElement.dataset.theme

      if (theme === "light") return 1

      if (theme === "dark") return 0

      return theme === "system" && lightMedia.matches ? 1 : 0
    }

    const fit = () => {
      const rect = host.getBoundingClientRect()
      const dpr = Math.min(devicePixelRatio || 1, 1.5)
      const w = Math.max(1, Math.round(rect.width * dpr))
      const h = Math.max(1, Math.round(rect.height * dpr))

      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w
        canvas.height = h
        gl.viewport(0, 0, w, h)
        gl.uniform2f(uRes, w, h)
      }
    }

    const draw = () => {
      fit()
      gl.uniform1f(uTime, simTime)
      gl.uniform1f(uLight, isLight())
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      canvas.style.opacity = "1"
    }

    /** @param {number} ts */
    const tick = (ts) => {
      if (lastTs) simTime += Math.min((ts - lastTs) / 1000, 0.05) * 0.22
      lastTs = ts
      draw()

      if (!still && onScreen && !document.hidden) frame = requestAnimationFrame(tick)
      else frame = 0
    }

    const sync = () => {
      if (still || !onScreen || document.hidden) {
        if (frame) {
          cancelAnimationFrame(frame)
          frame = 0
        }

        lastTs = 0

        return
      }

      if (!frame) frame = requestAnimationFrame(tick)
    }

    new ResizeObserver(draw).observe(host)
    new MutationObserver(draw).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    })
    lightMedia.addEventListener?.("change", draw)

    if ("IntersectionObserver" in window) {
      new IntersectionObserver(
        (entries) => {
          onScreen = entries.some((entry) => entry.isIntersecting)
          sync()
        },
        { threshold: 0.01 },
      ).observe(host)
    }

    document.addEventListener("visibilitychange", sync)
    draw()
    sync()
  }
}
