import { LOGO, logoCss, logoSvg, slotPath } from "./brand-logo.ts"
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { dirname, join, relative } from "node:path"
import { crc32, deflateSync, inflateSync } from "node:zlib"
import { Schema } from "effect"

const ROOT = join(import.meta.dir, "..")

const BRAND = join(ROOT, "brand")

/** Lucide icons come from this lucide-static release (ISC, brand/icons/LICENSE-lucide.txt). */
const LUCIDE = "1.59.0"

const PAGES = "www"

const COPY = "www/brand"

const FILES = [
  "css/openbelt.css",
  "css/tokens.css",
  "css/base.css",
  "css/components.css",
  "css/logo.css",
  "fonts/fonts.css",
  "fonts/inter.woff2",
  "fonts/inter-tight.woff2",
  "fonts/jetbrains-mono.woff2",
  "fonts/OFL.txt",
  "icons/sprite.svg",
  "icons/LICENSE-lucide.txt",
  "logo/openbelt.svg",
  "logo/slot.svg",
  "logo/favicon.svg",
  "logo/tile-light.svg",
  "logo/tile-dark.svg",
  "logo/tile-ink.svg",
  "logo/openbelt-black.svg",
  "logo/openbelt-white.svg",
  "logo/png/favicon-16.png",
  "logo/png/favicon-32.png",
  "logo/png/apple-touch-icon.png",
  "logo/png/icon-192.png",
  "logo/png/icon-512.png",
  "logo/png/icon-maskable-512.png",
  "logo/social/og.png",
  "logo/social/og.mp4",
]

const Typography = Schema.Struct({
  fontFamily: Schema.String,
  fontSize: Schema.String,
  fontWeight: Schema.Number,
  lineHeight: Schema.Number,
  letterSpacing: Schema.optional(Schema.String),
})

/** Top and bottom colours, as #rrggbb. */
const Gradient = Schema.Tuple([
  Schema.String.check(Schema.isPattern(/^#[0-9a-f]{6}$/i)),
  Schema.String.check(Schema.isPattern(/^#[0-9a-f]{6}$/i)),
])

const Design = Schema.decodeUnknownSync(
  Schema.Struct({
    version: Schema.String,
    name: Schema.String,
    description: Schema.String,
    colors: Schema.Record(Schema.String, Schema.String),
    typography: Schema.Record(Schema.String, Typography),
    rounded: Schema.Record(Schema.String, Schema.String),
    spacing: Schema.Record(Schema.String, Schema.String),
    motion: Schema.Struct({ durationMs: Schema.Number, easing: Schema.String }),
    icons: Schema.Struct({ set: Schema.Literals(["lucide"]), strokeWidth: Schema.Number }),
    logo: Schema.Struct({
      markRatio: Schema.Number.check(Schema.isBetween({ minimum: 0.1, maximum: 0.9 })),
      faviconMarkRatio: Schema.Number.check(Schema.isBetween({ minimum: 0.1, maximum: 0.9 })),
      tileRadius: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 0.5 })),
      appIcon: Schema.Struct({ tile: Gradient, mark: Gradient }),
    }),
  }),
)

const Icons = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      lucide: Schema.String,
      icons: Schema.Array(Schema.Struct({ name: Schema.String, body: Schema.String })),
    }),
  ),
)

const APP_ICONS_FILE = join(ROOT, "packages/platform/src/app-icons.json")

const appIconsJson = () => {
  const dir = join(
    dirname(Bun.fileURLToPath(import.meta.resolve("lucide-static/package.json"))),
    "icons",
  )

  const entries = readdirSync(dir)
    .filter((file) => file.endsWith(".svg"))
    .toSorted()
    .map((file): readonly [string, string] => {
      const svg = readFileSync(join(dir, file), "utf8")

      const body = svg
        .slice(svg.indexOf(">", svg.indexOf("<svg")) + 1, svg.lastIndexOf("</svg>"))
        .replaceAll(/\s*\n\s*/g, "")

      return [file.slice(0, -4), body]
    })

  return `${JSON.stringify(Object.fromEntries(entries), null, 2)}\n`
}

const read = (rel: string) => readFileSync(join(BRAND, rel), "utf8")

const design = () => {
  const front = /^---\n([\s\S]*?)\n---\n/.exec(read("DESIGN.md"))

  if (front?.[1] === undefined) throw new Error("brand/DESIGN.md has no YAML front matter")

  return Design(Bun.YAML.parse(front[1]))
}

const stack = (family: string) => {
  if (family.includes("Mono")) return `"${family}", ui-monospace, "SF Mono", Menlo, monospace`

  if (family === "Inter") return `"Inter", system-ui, sans-serif`

  return `"${family}", "Inter", system-ui, sans-serif`
}

const vars = (pairs: ReadonlyArray<readonly [string, string]>, indent: string) =>
  pairs.map(([name, value]) => `${indent}--openbelt-color-${name}: ${value};`).join("\n")

const tokensCss = () => {
  const d = design()
  const colors = Object.entries(d.colors)

  const light = colors.flatMap(([name, value]): ReadonlyArray<readonly [string, string]> =>
    name.endsWith("-dark") ? [] : [[name, value]],
  )

  const dark = light.map(([name, value]): readonly [string, string] => [
    name,
    d.colors[`${name}-dark`] ?? value,
  ])

  const type = Object.entries(d.typography).flatMap(([name, t]) => [
    `  --openbelt-type-${name}: ${t.fontWeight} ${t.fontSize}/${t.lineHeight} ${stack(t.fontFamily)};`,
    `  --openbelt-tracking-${name}: ${t.letterSpacing ?? "0"};`,
  ])

  const family = (level: string) => stack(d.typography[level]?.fontFamily ?? "Inter")

  const space = Object.entries(d.spacing).map(([name, value]) =>
    name === "control"
      ? `  --openbelt-control-height: ${value};`
      : `  --openbelt-space-${name}: ${value};`,
  )

  return [
    "/* generated by bun run brand sync from brand/DESIGN.md: edit DESIGN.md, then sync */",
    '/* Dark first: dark by default, <html data-theme="light"> for light, data-theme="system" to follow the OS. */',
    ":root {",
    "  color-scheme: dark;",
    vars(dark, "  "),
    `  --openbelt-font-display: ${family("display")};`,
    `  --openbelt-font-body: ${family("body-md")};`,
    `  --openbelt-font-mono: ${family("mono-md")};`,
    ...type,
    ...Object.entries(d.rounded).map(([name, value]) => `  --openbelt-radius-${name}: ${value};`),
    ...space,
    `  --openbelt-duration: ${d.motion.durationMs}ms;`,
    `  --openbelt-ease: ${d.motion.easing};`,
    `  --openbelt-icon-stroke: ${d.icons.strokeWidth};`,
    `  --openbelt-tile-radius: ${decimal(d.logo.tileRadius * 100)}%;`,
    "}",
    "",
    ':root[data-theme="light"] {',
    "  color-scheme: light;",
    vars(light, "  "),
    "}",
    "",
    "@media (prefers-color-scheme: light) {",
    '  :root[data-theme="system"] {',
    "    color-scheme: light;",
    vars(light, "    "),
    "  }",
    "}",
    "",
  ].join("\n")
}

const icons = () => Icons(read("icons/icons.json"))

const spriteSvg = () => {
  const set = icons()

  return [
    '<svg xmlns="http://www.w3.org/2000/svg">',
    `<!-- generated by bun run brand icon add from brand/icons/icons.json (Lucide ${set.lucide}, ISC: LICENSE-lucide.txt) -->`,
    ...set.icons.map((i) => `<symbol id="${i.name}" viewBox="0 0 24 24">${i.body}</symbol>`),
    "</svg>",
    "",
  ].join("\n")
}

const GENERATED = "edit the source, then sync"

const copyOf = (rel: string) => {
  const source =
    rel === "css/openbelt.css"
      ? Buffer.from(
          readFileSync(join(BRAND, rel), "utf8")
            .replace(/^@import "([^"]+)";$/gm, (_line, imported: string) => {
              const path = join(dirname(rel), imported)

              return readFileSync(join(BRAND, path), "utf8").replace(
                /url\("([^"]+)"\)/g,
                (_url, asset: string) =>
                  `url("${relative(dirname(rel), join(dirname(path), asset))}")`,
              )
            })
            .trimEnd() + "\n",
        )
      : readFileSync(join(BRAND, rel))

  if (rel.endsWith(".css")) {
    return Buffer.concat([
      Buffer.from(`/* generated by bun run brand sync from brand/${rel}: ${GENERATED} */\n`),
      source,
    ])
  }

  if (rel.endsWith(".svg")) {
    return Buffer.concat([
      source,
      Buffer.from(`<!-- generated by bun run brand sync from brand/${rel}: ${GENERATED} -->\n`),
    ])
  }

  return source
}

const write = (path: string, bytes: string | Uint8Array) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, bytes)
}

const walk = (dir: string): ReadonlyArray<string> =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
  )

/** The tile's corner radius, a fraction of its side: DESIGN.md's logo.tileRadius, the one place it's set. */
const tileRadius = () => design().logo.tileRadius

const decimal = (n: number) => String(Number(n.toFixed(2)))

const LOCKUPS = ["logo/openbelt.svg", "logo/openbelt-black.svg", "logo/openbelt-white.svg"]

const roundedLogo = (rel: string, r: number) =>
  logoSvg(
    r,
    design().logo.markRatio,
    rel.includes("-black") ? "#0c0b0a" : rel.includes("-white") ? "#fffefb" : "currentColor",
  )

/** The share of the way down where the app icon's tile reaches its bottom colour (DESIGN.md, the app icons). */
const TILE_FADE = 0.7

const tileSvg = (ratio: number, dark: boolean) => {
  const d = design()
  const ink = d.colors["neutral-dark"] ?? "#000000"
  const lightPaper = d.colors["primary-light"] ?? "#fffefb"
  const darkPaper = d.colors["primary-dark"] ?? "#f8f7f3"
  const paper = dark ? darkPaper : lightPaper

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect class="t" fill="${dark ? paper : ink}" width="32" height="32" rx="${decimal(32 * d.logo.tileRadius)}"/><path class="s" fill="${dark ? ink : paper}" d="${slotPath(32, ratio)}"/></svg>\n`
}

const inkTileSvg = (ratio: number) => {
  const d = design()
  const [tileTop, tileBottom] = d.logo.appIcon.tile
  const [markTop, markBottom] = d.logo.appIcon.mark
  const defs: Array<string> = []

  if (tileTop !== tileBottom)
    defs.push(
      `<linearGradient id="t" x1="0" y1="0" x2="0" y2="${TILE_FADE}"><stop offset="0" stop-color="${tileTop}"/><stop offset="1" stop-color="${tileBottom}"/></linearGradient>`,
    )

  if (markTop !== markBottom)
    defs.push(
      `<linearGradient id="m" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${markTop}"/><stop offset="1" stop-color="${markBottom}"/></linearGradient>`,
    )

  const defsTag = defs.length > 0 ? `<defs>${defs.join("")}</defs>` : ""
  const tileFill = tileTop !== tileBottom ? "url(#t)" : tileTop
  const markFill = markTop !== markBottom ? "url(#m)" : markTop

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">${defsTag}<rect fill="${tileFill}" width="32" height="32" rx="${decimal(32 * d.logo.tileRadius)}"/><path fill="${markFill}" d="${slotPath(32, ratio)}"/></svg>\n`
}

const tiles = () => ({
  "logo/tile-light.svg": tileSvg(design().logo.markRatio, true),
  "logo/tile-dark.svg": tileSvg(design().logo.markRatio, false),
  "logo/tile-ink.svg": inkTileSvg(design().logo.markRatio),
  "logo/favicon.svg": inkTileSvg(design().logo.faviconMarkRatio),
})

const ICONS: ReadonlyArray<readonly [string, number, "app" | "favicon", boolean]> = [
  ["logo/png/favicon-16.png", 16, "favicon", true],
  ["logo/png/favicon-32.png", 32, "favicon", true],
  ["logo/png/apple-touch-icon.png", 180, "app", false],
  ["logo/png/icon-192.png", 192, "app", true],
  ["logo/png/icon-512.png", 512, "app", true],
  ["logo/png/icon-maskable-512.png", 512, "app", false],
]

const iconRatio = (kind: "app" | "favicon") =>
  kind === "favicon" ? design().logo.faviconMarkRatio : design().logo.markRatio

/** Samples per pixel along each side, for the antialiased edges. */
const SAMPLES = 8

const rgb = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16))

const inTile = (u: number, v: number, r: number) => {
  const dx = Math.max(r - u, 0, u - (1 - r))
  const dy = Math.max(r - v, 0, v - (1 - r))

  return dx * dx + dy * dy <= r * r
}

/** The slot (logo/slot.svg, M0 0H3V3H0V2H2V1H0Z) at `size` of the tile, centred: a square less its notch. */
const inSlot = (u: number, v: number, size: number) => {
  const x = ((u - (1 - size) / 2) / size) * 3
  const y = ((v - (1 - size) / 2) / size) * 3

  return x >= 0 && x < 3 && y >= 0 && y < 3 && !(x < 2 && y >= 1 && y < 2)
}

const mix = (a: ReadonlyArray<number>, b: ReadonlyArray<number>, t: number) =>
  a.map((c, i) => c + ((b[i] ?? 0) - c) * Math.min(Math.max(t, 0), 1))

/**
 * An icon's scanlines as a PNG stores them before compression: each row a 0 (no filter), then RGBA.
 * App icons and favicons both use Ink: logo.appIcon's gradients, top to bottom, at markRatio or faviconMarkRatio.
 */
const iconScanlines = (side: number, kind: "app" | "favicon", r: number) => {
  const d = design()
  const slot = iconRatio(kind)
  const [tileTop, tileBottom] = d.logo.appIcon.tile.map(rgb)
  const [markTop, markBottom] = d.logo.appIcon.mark.map(rgb)

  const raw = Buffer.alloc((side * 4 + 1) * side)

  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      let tile = 0
      const sum = [0, 0, 0]

      for (let sy = 0; sy < SAMPLES; sy++) {
        for (let sx = 0; sx < SAMPLES; sx++) {
          const u = (x + (sx + 0.5) / SAMPLES) / side
          const v = (y + (sy + 0.5) / SAMPLES) / side

          if (inTile(u, v, r)) {
            tile += 1

            const colour = inSlot(u, v, slot)
              ? mix(markTop ?? [], markBottom ?? [], (v - (1 - slot) / 2) / slot)
              : mix(tileTop ?? [], tileBottom ?? [], v / TILE_FADE)

            for (let c = 0; c < 3; c++) sum[c] = (sum[c] ?? 0) + (colour[c] ?? 0)
          }
        }
      }

      const at = y * (side * 4 + 1) + 1 + x * 4

      if (tile > 0) for (let c = 0; c < 3; c++) raw[at + c] = Math.round((sum[c] ?? 0) / tile)

      raw[at + 3] = Math.round((tile / (SAMPLES * SAMPLES)) * 255)
    }
  }

  return raw
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

const pngChunk = (type: string, data: Buffer) => {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data])
  const head = Buffer.alloc(4)
  const tail = Buffer.alloc(4)

  head.writeUInt32BE(data.length)
  tail.writeUInt32BE(crc32(body))

  return Buffer.concat([head, body, tail])
}

const png = (side: number, scanlines: Buffer) => {
  const header = Buffer.alloc(13)

  header.writeUInt32BE(side, 0)
  header.writeUInt32BE(side, 4)
  header[8] = 8
  header[9] = 6

  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(scanlines, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ])
}

/** A PNG's scanlines, uncompressed: compared rather than its bytes, which differ between zlib builds. */
const scanlinesOf = (file: Buffer) => {
  const data: Array<Buffer> = []

  for (let at = 8; at + 8 <= file.length;) {
    const length = file.readUInt32BE(at)

    if (file.toString("latin1", at + 4, at + 8) === "IDAT")
      data.push(file.subarray(at + 8, at + 8 + length))
    at += 12 + length
  }

  return inflateSync(Buffer.concat(data))
}

const sync = () => {
  write(join(BRAND, "css/tokens.css"), tokensCss())
  write(join(BRAND, "css/logo.css"), logoCss())
  write(join(BRAND, "icons/sprite.svg"), spriteSvg())
  write(APP_ICONS_FILE, appIconsJson())

  const r = tileRadius()

  for (const rel of LOCKUPS) write(join(BRAND, rel), roundedLogo(rel, r))

  for (const [rel, svg] of Object.entries(tiles())) write(join(BRAND, rel), svg)

  for (const [rel, side, slot, rounded] of ICONS)
    write(join(BRAND, rel), png(side, iconScanlines(side, slot, rounded ? r : 0)))

  rmSync(join(ROOT, COPY), { recursive: true, force: true })

  for (const rel of FILES) write(join(ROOT, COPY, rel), copyOf(rel))

  console.log(`brand: ${COPY} (${FILES.length} files), app-icons.json`)
}

const VALID_COLOR =
  /^(?:#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})|(?:rgb|rgba|hsl|hsla|hwb|oklch|oklab|lch|lab|color-mix)\([^)]+\)|transparent|[a-z]+)$/i

const VALID_DIMENSION = /^(?:0|-?(?:\d+\.?\d*|\.\d+)(?:px|em|rem|%))$/

const DESIGN_SECTIONS: ReadonlyArray<ReadonlyArray<string>> = [
  ["Overview", "Brand & Style"],
  ["Colors"],
  ["Typography"],
  ["Layout", "Layout & Spacing"],
  ["Elevation & Depth", "Elevation"],
  ["Shapes"],
  ["Components"],
  ["Do's and Don'ts"],
]

const lintDesign = () => {
  const problems: Array<string> = []
  const raw = read("DESIGN.md")

  let parsed: ReturnType<typeof design>

  try {
    parsed = design()
  } catch (error) {
    return [`brand/DESIGN.md: ${error instanceof Error ? error.message : String(error)}`]
  }

  for (const [name, value] of Object.entries(parsed.colors)) {
    if (!VALID_COLOR.test(value.trim()))
      problems.push(`brand/DESIGN.md (colors.${name}): "${value}" isn't a valid CSS color`)
  }

  for (const [name, token] of Object.entries(parsed.typography)) {
    if (!VALID_DIMENSION.test(token.fontSize))
      problems.push(
        `brand/DESIGN.md (typography.${name}.fontSize): "${token.fontSize}" isn't a dimension`,
      )

    if (token.letterSpacing !== undefined && !VALID_DIMENSION.test(token.letterSpacing))
      problems.push(
        `brand/DESIGN.md (typography.${name}.letterSpacing): "${token.letterSpacing}" isn't a dimension`,
      )
  }

  for (const [name, value] of Object.entries(parsed.rounded)) {
    if (!VALID_DIMENSION.test(value))
      problems.push(`brand/DESIGN.md (rounded.${name}): "${value}" isn't a dimension`)
  }

  for (const [name, value] of Object.entries(parsed.spacing)) {
    if (!VALID_DIMENSION.test(value))
      problems.push(`brand/DESIGN.md (spacing.${name}): "${value}" isn't a dimension`)
  }

  const headings = new Set(
    [...raw.matchAll(/^## +(.+?)\s*$/gm)].map((match) => match[1]?.trim() ?? ""),
  )

  for (const aliases of DESIGN_SECTIONS) {
    if (!aliases.some((heading) => headings.has(heading)))
      problems.push(`brand/DESIGN.md: missing required "## ${aliases[0] ?? ""}" section`)
  }

  return problems
}

const same = (path: string, expected: string | Uint8Array) =>
  existsSync(path) && Buffer.from(readFileSync(path)).equals(Buffer.from(expected))

const pageProblems = (path: string, sprite: ReadonlySet<string>) => {
  const rel = relative(ROOT, path)
  const text = readFileSync(path, "utf8")
  const problems: Array<string> = []

  for (const [i, line] of text.split("\n").entries()) {
    const at = `${rel}:${i + 1}`

    if (/\.(css|html)$/.test(path) && /#[0-9a-f]{3,8}\b|\b(rgba?|hsla?|oklch)\(/i.test(line)) {
      problems.push(`${at}: a raw colour; use var(--openbelt-color-*) from brand/css/tokens.css`)
    }

    if (/\.(css|html)$/.test(path) && /border-radius:\s*[1-9]\d*px/.test(line)) {
      problems.push(`${at}: an off-scale radius; use var(--openbelt-radius-sm|md|lg|full)`)
    }

    for (const m of line.matchAll(/sprite\.svg#([a-z0-9-]+)/g)) {
      if (m[1] !== undefined && !sprite.has(m[1])) {
        problems.push(
          `${at}: no icon "${m[1]}" in the sprite; add it with bun run brand icon add ${m[1]}`,
        )
      }
    }
  }

  if (path.endsWith(".html")) {
    const words = text
      .replace(/<(script|style|code|pre|kbd)\b[\s\S]*?<\/\1>/g, " ")
      .replace(/<[^>]*>/g, " ")

    if (/(?<![\w./-])openbelt(?![\w./-])/.test(words)) {
      problems.push(`${rel}: the product is "OpenBelt" in UI text; \`openbelt\` only in code`)
    }
  }

  return problems
}

const STYLED = ["brand/css", "www", "packages/platform/src"]

const isRail = (property: string, value: string) => {
  const v = value.trim()

  if (/^(0|none|initial|inherit|unset)\b/.test(v)) return false

  const colour =
    /var\(--openbelt-color-([a-z-]+)\)|#[0-9a-f]{3,8}\b|\b(rgba?|hsla?|oklch)\(|currentColor/i.exec(
      v,
    )

  const coloured =
    colour !== null &&
    !(colour[1] !== undefined && ["border", "border-strong"].includes(colour[1])) &&
    !/^transparent$/.test(v)

  if (property.endsWith("-color")) return coloured

  const width = /(\d+(?:\.\d+)?)px/.exec(v)

  return coloured || (width?.[1] !== undefined && Number(width[1]) > 1)
}

const railProblems = (path: string) => {
  const rel = relative(ROOT, path)
  const problems: Array<string> = []

  const fix =
    "OpenBelt's pages draw no gutter rails, a coloured or thick border down one side (brand/DESIGN.md, Do's and Don'ts). Say the status with .notice (an icon and words), a .badge or a heading, and keep the surface's 1px border the same on every side"

  for (const [i, line] of readFileSync(path, "utf8").split("\n").entries()) {
    const at = `${rel}:${i + 1}`

    for (const m of line.matchAll(
      /border-(left|right|inline-start|inline-end)(-width|-color|-style)?\s*:\s*([^;}"`]+)/g,
    )) {
      if (m[2] !== "-style" && isRail(`${m[1]}${m[2] ?? ""}`, m[3] ?? "")) {
        problems.push(`${at}: a rail (border-${m[1]}${m[2] ?? ""}: ${(m[3] ?? "").trim()}). ${fix}`)
      }
    }

    if (/box-shadow\s*:[^;}]*\binset\s+-?[1-9]/.test(line)) {
      problems.push(`${at}: a rail (an inset box-shadow down one side). ${fix}`)
    }
  }

  return problems
}

const controlBorderProblems = (path: string) => {
  const rel = relative(ROOT, path)
  const text = readFileSync(path, "utf8")
  const problems: Array<string> = []

  for (const m of text.matchAll(/([^{}`;]+)\{([^{}]*)\}/g)) {
    const last = (m[1] ?? "").split(",").map((s) => s.trim().split(/\s+/).at(-1) ?? "")

    if (
      last.some((s) => /^\.(seg|input|select)\b/.test(s)) &&
      /border(-color)?\s*:[^;]*var\(--openbelt-color-border\)/.test(m[2] ?? "")
    ) {
      const line = text.slice(0, m.index).split("\n").length + (m[1] ?? "").split("\n").length - 1

      problems.push(
        `${rel}:${line}: ${(m[1] ?? "").trim()} is a control outlined in border: what you type in or pick from (inputs, selects, .seg) takes border-strong, the same as the controls beside it; border is for containers and read-only fields`,
      )
    }
  }

  return problems
}

/** A rule's selectors, without a comment that ends before them. */
const selectorsOf = (raw: string) =>
  raw
    .replace(/[\s\S]*\*\//, "")
    .split(",")
    .map((s) => s.trim().replace(/\s+/g, " "))

/** A filled box with one radius token and no line or shadow takes its squircle clip for browsers without corner-shape
 *  (components.css, "Safari and Firefox don't draw corner-shape yet"). Declarations count from every rule of the same
 *  selector in the file, so a line or shadow set in another rule keeps a box round. */
const squircleProblems = (path: string) => {
  const rel = relative(ROOT, path)
  const text = readFileSync(path, "utf8")
  const rules = [...text.matchAll(/([^{}`;]+)\{([^{}]*)\}/g)]
  const declared = new Map<string, string>()

  for (const m of rules)
    for (const s of selectorsOf(m[1] ?? ""))
      declared.set(s, `${declared.get(s) ?? ""};${m[2] ?? ""}`)

  return rules.flatMap((m) => {
    const body = m[2] ?? ""
    const token = /border-radius:\s*var\(--openbelt-radius-(sm|md|lg)\)\s*(;|$)/.exec(body)?.[1]

    if (token === undefined || body.includes(`clip-path: var(--openbelt-squircle-${token})`))
      return []

    const all = selectorsOf(m[1] ?? "")
      .map((s) => declared.get(s) ?? "")
      .join(";")

    if (
      /corner-shape:\s*round/.test(all) ||
      !/background(-color)?:\s*(?!none|transparent|inherit)[^;]+/.test(all) ||
      /border(-width)?:\s*(?!0\b|none|1px solid transparent)[^;]+/.test(all) ||
      /box-shadow:\s*(?!none)[^;]+/.test(all)
    )
      return []

    const line = text.slice(0, m.index).split("\n").length + (m[1] ?? "").split("\n").length - 1

    return [
      `${rel}:${line}: ${selectorsOf(m[1] ?? "").join(", ")} is a filled box with a ${token} radius: add clip-path: var(--openbelt-squircle-${token}) beside it, so Safari and Firefox draw the squircle Chrome does (brand/css/components.css)`,
    ]
  })
}

const PLATFORM_PAGES = "packages/platform/src"

const NOTE_WORDS = 14

const NOTE_BUDGET = 14

const SAY_ONCE =
  "Say each thing once (brand/WRITING.md): a heading has a sentence only for what it and the controls below it don't say"

const literalEnd = (text: string, at: number): number => {
  const quote = text[at]
  let i = at + 1

  while (i < text.length && text[i] !== quote) {
    if (text[i] === "\\") i += 2
    else if (quote === "`" && text.startsWith("${", i)) i = codeEnd(text, i + 2, "}")
    else i += 1
  }

  return i + 1
}

const codeEnd = (text: string, at: number, close: string): number => {
  let depth = 0
  let i = at

  while (i < text.length) {
    const c = text[i] ?? ""

    if (c === '"' || c === "'" || c === "`") i = literalEnd(text, i)
    else if (depth === 0 && c === close) return i + 1
    else {
      if ("([{".includes(c)) depth += 1

      if (")]}".includes(c)) depth -= 1
      i += 1
    }
  }

  return i
}

type Literal = {
  readonly raw: string
  readonly fixed: string
  readonly live: boolean
}

const literalsIn = (code: string): ReadonlyArray<Literal> => {
  const found: Array<Literal> = []
  let i = 0

  while (i < code.length) {
    const c = code[i] ?? ""

    if (c !== '"' && c !== "'" && c !== "`") {
      i += 1
      continue
    }

    const end = literalEnd(code, i)
    const raw = code.slice(i, end)
    let fixed = ""
    let live = false
    let j = 1

    while (j < raw.length - 1) {
      if (c === "`" && raw.startsWith("${", j)) {
        const close = codeEnd(raw, j + 2, "}")
        const inner = raw.slice(j + 2, close - 1)
        const nested = literalsIn(inner)
        let bare = inner

        for (const l of nested) bare = bare.split(l.raw).join("")

        if (/[A-Za-z_$]/.test(bare) || nested.some((l) => l.live)) live = true

        found.push(...nested)
        fixed += " "
        j = close
      } else {
        fixed += raw[j] ?? ""
        j += 1
      }
    }

    found.push({ raw, fixed: fixed.split(/<[^>]*>/).join(" "), live })
    i = end
  }

  return found
}

const wordCount = (text: string) => text.split(/\s+/).filter((w) => w !== "").length

const CONTENT_FIXED_WORDS = 4

const noteProblems = () => {
  const problems: Array<string> = []
  let notes = 0

  for (const path of walk(join(ROOT, PLATFORM_PAGES)).filter((f) => f.endsWith(".ts"))) {
    const rel = relative(ROOT, path)
    const text = readFileSync(path, "utf8")
    const at = (index: number) => `${rel}:${text.slice(0, index).split("\n").length}`

    for (const m of text.matchAll(
      /<\/h[1-3]>\s*(?:<\/div>\s*)?(?:<p[\s>]|\$\{[^}\n]{0,120}\?\s*["'`]<p[\s>])/g,
    )) {
      problems.push(
        `${at(m.index)}: a heading followed by a sentence written by hand. ${SAY_ONCE}; write it with headingHtml() and a Note (consequence, nextStep or content) so it says why it's there, or delete it`,
      )
    }

    for (const m of text.matchAll(/\b(consequence|nextStep|content)\(/g)) {
      if (/const\s+$/.test(text.slice(Math.max(0, m.index - 12), m.index))) continue

      const from = m.index + m[0].length
      const arg = text.slice(from, codeEnd(text, from, ")") - 1).trim()
      const literals = literalsIn(arg)

      if (m[1] === "content") {
        const fixed = literals.find((l) => !l.live && wordCount(l.fixed) >= CONTENT_FIXED_WORDS)

        if (fixed !== undefined)
          problems.push(
            `${at(m.index)}: content() with fixed text (${fixed.raw.slice(0, 50)}) is help text, not the page's content. ${SAY_ONCE}; make it a consequence() or nextStep(), or delete it`,
          )

        continue
      }

      notes += 1

      const only = literals.at(-1)

      if (only === undefined || only.raw !== arg) {
        problems.push(
          `${at(m.index)}: a ${m[1]}() that isn't one string literal, so its length can't be checked. Write the sentence itself there`,
        )
        continue
      }

      const words = wordCount(only.fixed) + only.raw.split("${").length - 1

      if (words > NOTE_WORDS)
        problems.push(
          `${at(m.index)}: a ${m[1]}() of ${words} words, over ${NOTE_WORDS}. Keep the one fact a person needs here; the rest belongs in docs/`,
        )
    }
  }

  if (notes > NOTE_BUDGET)
    problems.push(
      `${PLATFORM_PAGES}: ${notes} sentences under headings (consequence() and nextStep()), over the budget of ${NOTE_BUDGET}. ${SAY_ONCE}. Delete one that restates its heading or controls, or raise NOTE_BUDGET in scripts/brand.ts and say why in the PR`,
    )

  return problems
}

/** Classes components.css defines that brand/book.html has no example of. */
const unshown = () => {
  const book = readFileSync(join(BRAND, "book.html"), "utf8")

  const shown = new Set(
    [...book.matchAll(/class="([^"]+)"/g)].flatMap((m) => (m[1] ?? "").split(/\s+/)),
  )

  const defined = new Set(
    [
      ...readFileSync(join(BRAND, "css/components.css"), "utf8").matchAll(/^\.([a-z][a-z0-9-]*)/gm),
    ].map((m) => m[1] ?? ""),
  )

  return [...defined].filter((c) => !shown.has(c))
}

/** The kit's classes whose shape and fill a page takes as they are (brand/DESIGN.md, Shapes). */
const KIT_OWNED =
  /\.(btn|btn-primary|btn-secondary|btn-ghost|input|seg|list|notice|sheet|menu|badge|find|pills|chips)(?![\w-])/

// The thing a selector styles: its last compound, and a segment's own buttons (.seg > a).
const styledBy = (selector: string) => {
  const parts = selector.split(/\s*[>+~]\s*|\s+/)

  return /^(a|button)\b/.test(parts.at(-1) ?? "") ? parts.slice(-2).join(" ") : (parts.at(-1) ?? "")
}

/**
 * A page's CSS that reshapes a kit component: its own corner on a button, a segment, a list, or its own fill or
 * outline on a field. Each one is how two of the same thing came to look different (a search field filled in the
 * top bar and outlined on the page; a list boxed on one page and not the next).
 */
const kitRestyleProblems = (path: string) => {
  const rel = relative(ROOT, path)
  const text = readFileSync(path, "utf8")
  const problems: Array<string> = []

  for (const m of text.matchAll(/([^{}`;]+)\{([^{}]*)\}/g)) {
    // What a selector leaves out (:not(.btn)) isn't what it styles.
    const selectors = (m[1] ?? "")
      .replace(/:not\([^)]*\)/g, "")
      .split(",")
      .map((s) => s.trim())

    const body = m[2] ?? ""

    const kit = selectors.map(styledBy).find((s) => KIT_OWNED.test(s))

    if (kit === undefined) continue

    const line = text.slice(0, m.index).split("\n").length + (m[1] ?? "").split("\n").length - 1
    const at = `${rel}:${line}: ${(m[1] ?? "").trim()}`

    if (/(^|[;\s])border-radius\s*:/.test(body) || /corner-shape\s*:\s*(?!round)/.test(body))
      problems.push(
        `${at} sets a corner on a kit component: the kit shapes it (brand/css/components.css); change it there for every page, or give the page's own thing its own class`,
      )

    if (
      /\.input(?![\w-])/.test(kit) &&
      /(^|[;\s])(background(-color)?|border(-color)?)\s*:/.test(body)
    )
      problems.push(
        `${at} sets a fill or an outline on a field: every field looks the same (brand/DESIGN.md, an outline is something to type in). The page sets a field's size and place only`,
      )
  }

  return problems
}

const check = () => {
  const problems: Array<string> = [...lintDesign(), ...noteProblems()]

  for (const c of unshown())
    problems.push(
      `brand/book.html: no example of .${c} (brand/css/components.css): add one, so the book shows every component`,
    )

  for (const dir of STYLED) {
    for (const f of walk(join(ROOT, dir))) {
      if (/\.(css|html|ts)$/.test(f) && !f.startsWith(`${join(ROOT, COPY)}/`))
        problems.push(
          ...railProblems(f),
          ...controlBorderProblems(f),
          ...squircleProblems(f),
          ...(dir === "brand/css" ? [] : kitRestyleProblems(f)),
        )
    }
  }

  if (!same(join(BRAND, "css/tokens.css"), tokensCss())) {
    problems.push("brand/css/tokens.css is out of date with DESIGN.md: run bun run brand sync")
  }

  if (!same(join(BRAND, "icons/sprite.svg"), spriteSvg())) {
    problems.push("brand/icons/sprite.svg is out of date with icons.json: run bun run brand sync")
  }

  if (!same(APP_ICONS_FILE, appIconsJson())) {
    problems.push(
      "packages/platform/src/app-icons.json is out of date with lucide-static: run bun run brand sync",
    )
  }

  if (!same(join(BRAND, "css/logo.css"), logoCss()))
    problems.push("brand/css/logo.css is out of date: run bun run brand sync")

  for (const file of [
    ...walk(join(ROOT, "packages/platform/src")),
    join(ROOT, "scripts/tailnet.ts"),
  ]) {
    if (!file.endsWith(".ts")) continue

    const source = readFileSync(file, "utf8")

    if (/logo\/(?:wordmark|tile)\.svg|1233\.8|211\.3/.test(source))
      problems.push(
        `${relative(ROOT, file)}: use logo/openbelt.svg with class="brand-logo" and shared brand/css/logo.css; never size the icon and wordmark separately`,
      )
  }

  const r = tileRadius()

  for (const rel of LOCKUPS) {
    if (!same(join(BRAND, rel), roundedLogo(rel, r)))
      problems.push(
        `brand/${rel}: its tile isn't rounded logo.tileRadius (DESIGN.md): run bun run brand sync`,
      )
  }

  for (const [rel, svg] of Object.entries(tiles()))
    if (!same(join(BRAND, rel), svg)) problems.push(`brand/${rel}: run bun run brand sync`)

  for (const [rel, side, slot, rounded] of ICONS) {
    const file = join(BRAND, rel)

    if (
      !existsSync(file) ||
      !scanlinesOf(readFileSync(file)).equals(iconScanlines(side, slot, rounded ? r : 0))
    )
      problems.push(
        `brand/${rel} isn't the icon DESIGN.md draws (its colours, logo.tileRadius): run bun run brand sync`,
      )
  }

  const expected = new Set(FILES.map((rel) => join(ROOT, COPY, rel)))

  for (const rel of FILES) {
    if (!same(join(ROOT, COPY, rel), copyOf(rel))) {
      problems.push(
        `${COPY}/${rel} differs from brand/${rel}: edit brand/, then bun run brand sync`,
      )
    }
  }

  for (const f of existsSync(join(ROOT, COPY)) ? walk(join(ROOT, COPY)) : []) {
    if (!expected.has(f))
      problems.push(`${relative(ROOT, f)} isn't a brand file: bun run brand sync removes it`)
  }

  const sprite = new Set(icons().icons.map((i) => i.name))
  const pages = walk(join(ROOT, PAGES)).filter((f) => !f.startsWith(`${join(ROOT, COPY)}/`))

  for (const f of pages) {
    if (/\.(css|html|ts)$/.test(f)) problems.push(...pageProblems(f, sprite))
  }

  for (const p of problems) console.error(p)

  if (problems.length > 0) {
    console.error(
      `brand: ${problems.length} problem(s). The rules: brand/DESIGN.md and brand/AGENTS.md.`,
    )
    process.exitCode = 1

    return
  }

  console.log("brand: ok")
}

const iconAdd = async (names: ReadonlyArray<string>) => {
  const set = icons()
  const byName = new Map(set.icons.map((i) => [i.name, i.body]))

  for (const name of names) {
    const res = await fetch(
      `https://cdn.jsdelivr.net/npm/lucide-static@${LUCIDE}/icons/${name}.svg`,
    )

    if (!res.ok) {
      console.error(
        `brand: Lucide ${LUCIDE} has no icon "${name}" (browse https://lucide.dev/icons)`,
      )
      process.exitCode = 1

      return
    }

    const svg = await res.text()
    const body = /<svg[^>]*>([\s\S]*)<\/svg>/.exec(svg)?.[1]

    if (body === undefined) throw new Error(`unexpected SVG for ${name}`)

    byName.set(name, body.replace(/\s+/g, " ").replace(/>\s+</g, "><").trim())
    console.log(`brand: icon ${name}`)
  }

  const sorted = [...byName.entries()].toSorted(([a], [b]) => a.localeCompare(b))

  write(
    join(BRAND, "icons/icons.json"),
    `${JSON.stringify({ lucide: LUCIDE, icons: sorted.map(([name, body]) => ({ name, body })) }, null, 2)}\n`,
  )
  sync()
}

/**
 * The icons the card drops (Lucide, from icons/icons.json): the kinds of tools agents build, no one's logo.
 * Each tile is a dark tint of its icon's hue; the card gives icon i the hue (i * 4) % 9, so neighbours differ.
 */
const CARD_ICONS = [
  "mail",
  "calendar",
  "message-square",
  "chart-column",
  "database",
  "credit-card",
  "users",
  "kanban",
  "git-branch",
  "file-text",
  "bell",
  "receipt",
  "globe",
  "inbox",
  "webhook",
  "list-checks",
  "folder",
  "search",
  "shopping-cart",
  "ticket",
  "zap",
  "bot",
]

/** The card's hues: bright, like the app logos it used to drop. They live only in the card. */
const CARD_HUES = [
  "#ff5a4f",
  "#ff9f1c",
  "#ffd43b",
  "#34c759",
  "#2dd4bf",
  "#3b82f6",
  "#6366f1",
  "#a855f7",
  "#ec4899",
]

const CARD = { width: 1200, height: 630, fps: 60 }

/** What og-card.html's start() answers: how long its loop is and when the name is whole, in seconds. */
const CardFilm = Schema.decodeUnknownSync(
  Schema.Struct({ loop: Schema.Number.check(Schema.isGreaterThan(0)), still: Schema.Number }),
)

const svgUri = (text: string) => `data:image/svg+xml;base64,${Buffer.from(text).toString("base64")}`

/**
 * The link preview card (og-card.html), rendered frame by frame: logo/social/og.mp4, a loop iMessage plays in the
 * preview (og:video), and og.png, the moment the name is whole, for everything that shows a still (og:image).
 */
const VENDOR_CACHE = join(ROOT, ".verify/brand-cache")

const MATTER_CDN = {
  url: "https://cdn.jsdelivr.net/npm/matter-js@0.19.0/build/matter.min.js",
  sha256: "bdf68e297d6c4ec85b8dd693b8781d99db0090449c9a3ba69948eede08c9275a",
  file: "matter-0.19.0.min.js",
} as const

const THREE_CDN = {
  url: "https://cdn.jsdelivr.net/npm/three@0.150.1/build/three.min.js",
  sha256: "72c8a8302444fb39cb8e04be1f556b2fdca798e606a99b4b37c8cfe3e3ee3272",
  file: "three-0.150.1.min.js",
} as const

const sha256Hex = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex")

/** Offline render scripts (brand card, brand film) fetched on demand and verified by SHA-256. */
const vendorScript = async (url: string, sha256: string, file: string) => {
  const cached = join(VENDOR_CACHE, file)

  if (existsSync(cached)) {
    const text = readFileSync(cached, "utf8")

    if (sha256Hex(text) === sha256) return text
  }

  const res = await fetch(url)

  if (!res.ok) throw new Error(`brand: failed to fetch ${url} (${res.status})`)

  const text = await res.text()
  const got = sha256Hex(text)

  if (got !== sha256)
    throw new Error(`brand: ${url} sha256 mismatch (got ${got}, expected ${sha256})`)

  mkdirSync(VENDOR_CACHE, { recursive: true })
  writeFileSync(cached, text)

  return text
}

const card = async () => {
  if (Bun.which("ffmpeg") === null)
    throw new Error("brand card needs ffmpeg to encode the video: brew install ffmpeg")

  const d = design()
  const paper = d.colors["primary-dark"] ?? "white"

  const film = {
    colors: {
      backdrop: d.colors["backdrop-dark"] ?? "black",
      paper,
      ink: d.colors["neutral-dark"] ?? "black",
    },
    tileRadius: tileRadius(),
    tile: svgUri(read("logo/tile-light.svg")),
    geometry: LOGO,
    wordmark: svgUri(read("logo/openbelt-white.svg").replace("#fffefb", paper)),
    icons: CARD_ICONS.map((name) => {
      const body = icons().icons.find((i) => i.name === name)?.body

      if (body === undefined)
        throw new Error(`brand card: no icon "${name}": bun run brand icon add ${name}`)

      return body
    }),
    hues: CARD_HUES,
  }

  const html = readFileSync(join(import.meta.dir, "og-card.html"), "utf8")

  const matter = await vendorScript(MATTER_CDN.url, MATTER_CDN.sha256, MATTER_CDN.file)

  const video = join(BRAND, "logo/social/og.mp4")
  const view = new Bun.WebView({ width: CARD.width, height: CARD.height })

  try {
    await view.navigate(`data:text/html;base64,${Buffer.from(html).toString("base64")}`)
    await Bun.sleep(300)

    // evaluate() takes one expression, and matter.js is a script: run it through a global eval.
    await view.evaluate(`((0, eval)(${JSON.stringify(matter)}), true)`)

    const { loop, still } = CardFilm(await view.evaluate(`start(${JSON.stringify(film)})`))
    const frames = Math.round(loop * CARD.fps)
    const stillFrame = Math.round(still * CARD.fps)

    // The view's screenshots are 2x; ffmpeg scales each to the card's size as it encodes.
    const ffmpeg = Bun.spawn(
      [
        "ffmpeg",
        "-v",
        "error",
        "-y",
        "-f",
        "image2pipe",
        "-framerate",
        String(CARD.fps),
        "-c:v",
        "png",
        "-i",
        "-",
        "-vf",
        `scale=${CARD.width}:${CARD.height}:flags=lanczos`,
        "-c:v",
        "libx264",
        "-preset",
        "slow",
        "-crf",
        "20",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        "-an",
        video,
      ],
      { stdin: "pipe", stdout: "inherit", stderr: "inherit" },
    )

    for (let frame = 0; frame < frames; frame++) {
      await view.evaluate(`seek(${frame / CARD.fps})`)

      const shot = new Uint8Array(await view.screenshot({ format: "png", encoding: "buffer" }))

      await ffmpeg.stdin.write(shot)
      await ffmpeg.stdin.flush()

      if (frame === stillFrame) {
        const frameStill = await new Bun.Image(shot).resize(CARD.width, CARD.height).png().bytes()

        write(join(BRAND, "logo/social/og.png"), new Uint8Array(frameStill))
      }
    }

    await ffmpeg.stdin.end()

    if ((await ffmpeg.exited) !== 0) throw new Error("brand card: ffmpeg failed to encode og.mp4")
  } finally {
    view.close()
  }

  console.log(`brand: logo/social/og.mp4 (${Math.round(statSync(video).size / 1024)} KB), og.png`)
  sync()
}

/** The story film the homepage plays (www/index.html): its source is brand/film/, its renders live in R2. */
const FILM = { width: 1920, height: 1080, fps: 60, batch: 20, out: join(ROOT, ".film") }

const AGENT_BROWSER = join(ROOT, "node_modules/.bin/agent-browser")

/** What the film page answers: its length in seconds. */
const FilmLength = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Number.check(Schema.isGreaterThan(0))),
)

const FilmFrames = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(Schema.String)))

const FilmWav = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.String))

/** brand/film/ as one standalone page: the fonts, three.js, the kit, the story and the player inlined. */
const face = (family: string, path: string) =>
  `@font-face{font-family:"${family}";src:url(data:font/woff2;base64,${readFileSync(path).toString("base64")}) format("woff2");font-weight:100 900;font-display:block}`

const script = (text: string) => `<script>${text.replace(/<\/script/gi, "<\\/script")}</script>`

const ab = (...a: ReadonlyArray<string>) => {
  const r = Bun.spawnSync([AGENT_BROWSER, "--session", "brand-film", ...a], {
    stdout: "pipe",
    stderr: "pipe",
  })

  if (r.exitCode !== 0)
    throw new Error(`agent-browser ${a[0]}: ${r.stderr.toString().slice(0, 1000)}`)

  return r.stdout.toString().trim()
}

const filmHtml = async () => {
  // The film is a classic script that reads the global THREE: three's r150 build, which its exports don't name.
  const three = await vendorScript(THREE_CDN.url, THREE_CDN.sha256, THREE_CDN.file)

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>OpenBelt film</title>
<script>window.__errors=[];addEventListener("error",e=>__errors.push(String(e.message)));</script>
<style>${face("Inter Tight", join(BRAND, "fonts/inter-tight.woff2"))}
${face("Inter", join(BRAND, "fonts/inter.woff2"))}
${face("JetBrains Mono", join(BRAND, "fonts/jetbrains-mono.woff2"))}
${face("Geist", join(BRAND, "film/geist.woff2"))}
${read("film/player.css")}</style></head><body>
<div id="stage"><canvas id="film"></canvas></div>
<button id="start"><span class="card"><span id="title"></span><span id="logline"></span><span class="btn">▶ Play with sound</span></span></button>
<div id="wrap"><div id="bar"><button id="play">▶</button><span id="time">0:00</span><input id="scrub" type="range" min="0" max="1" step="0.0005" value="0"><button id="loop" title="Loop">loop</button><button id="mute" title="Mute (m)">sound</button></div></div>
${script(three)}
${script(read("film/kit.js"))}
${script(`window.BRAND = ${JSON.stringify({ ...design().logo, logo: LOGO, clasp: readFileSync(join(BRAND, "film/sounds/clasp.s16le")).toString("base64") })}`)}
${script(read("film/story.js"))}
${script(read("film/player.js"))}
</body></html>
`
}

/**
 * The story film, built from brand/film/ and rendered frame by frame in a browser at 1920x1080 and 60 fps, with
 * its score (synthesised by the film itself), into .film/openbelt-story-1080.mp4 and -720.mp4. `--page` stops
 * at .film/story.html, the film with its player, to watch it.
 */
const film = async (args: ReadonlyArray<string>) => {
  mkdirSync(FILM.out, { recursive: true })

  const page = join(FILM.out, "story.html")

  writeFileSync(page, await filmHtml())
  console.log(`brand: ${relative(ROOT, page)}`)

  if (args.includes("--page")) return

  if (Bun.which("ffmpeg") === null)
    throw new Error("brand film needs ffmpeg to encode the video: brew install ffmpeg")

  const frames = join(FILM.out, "frames")
  const wav = join(FILM.out, "score.wav")

  rmSync(frames, { recursive: true, force: true })
  mkdirSync(frames, { recursive: true })

  try {
    ab("set", "viewport", String(FILM.width), String(FILM.height))
    ab("open", `file://${page}`)
    ab("eval", "document.fonts.ready.then(() => true)")

    const length = FilmLength(ab("eval", "FILM.duration"))
    const count = Math.ceil(length * FILM.fps)

    for (let i = 0; i < count; i += FILM.batch) {
      const urls = FilmFrames(
        ab(
          "eval",
          `(() => { const c = document.getElementById("film"), out = []
          if (c.width !== ${FILM.width} || c.height !== ${FILM.height}) throw new Error("the canvas is " + c.width + "x" + c.height)
          for (let k = ${i}; k < ${Math.min(count, i + FILM.batch)}; k++) { __seek(k / ${FILM.fps}); out.push(c.toDataURL("image/jpeg", 1)) }
          return out })()`,
        ),
      )

      for (const [k, url] of urls.entries())
        writeFileSync(
          join(frames, `${String(i + k).padStart(5, "0")}.jpg`),
          Buffer.from(url.split(",")[1] ?? "", "base64"),
        )

      if (i % 600 === 0) console.log(`brand: film frame ${i} of ${count}`)
    }

    writeFileSync(wav, Buffer.from(FilmWav(ab("eval", "__wav(44100)")), "base64"))
  } finally {
    ab("close")
  }

  for (const [height, crf, audio] of [
    [1080, "14", "192k"],
    [720, "16", "160k"],
  ] as const) {
    const out = join(FILM.out, `openbelt-story-${height}.mp4`)

    const r = Bun.spawnSync(
      [
        "ffmpeg",
        "-loglevel",
        "error",
        "-y",
        "-framerate",
        String(FILM.fps),
        "-i",
        join(frames, "%05d.jpg"),
        "-i",
        wav,
        "-vf",
        `scale=-2:${height}:flags=lanczos`,
        "-c:v",
        "libx264",
        "-preset",
        "slow",
        "-tune",
        "animation",
        "-profile:v",
        "high",
        "-pix_fmt",
        "yuv420p",
        "-crf",
        crf,
        "-c:a",
        "aac",
        "-b:a",
        audio,
        "-shortest",
        "-movflags",
        "+faststart",
        out,
      ],
      { stdout: "inherit", stderr: "inherit" },
    )

    if (r.exitCode !== 0) throw new Error(`brand film: ffmpeg failed to encode ${out}`)

    console.log(`brand: ${relative(ROOT, out)} (${Math.round(statSync(out).size / 1048576)} MB)`)
  }

  rmSync(frames, { recursive: true, force: true })
  console.log(
    "brand: upload both to R2 under a new story/<date> folder, then point www/index.html at it (brand/AGENTS.md, The story film)",
  )
}

/** What `tailscale status --json` says this machine is called on the tailnet. */
const TailnetStatus = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ Self: Schema.Struct({ DNSName: Schema.String }) })),
)

/** The brand book (brand/book.html) on this machine and, when Tailscale is up, the tailnet. */
const show = () => {
  const port = Number(process.env.PORT ?? 4331)
  Bun.serve({
    port,
    hostname: "0.0.0.0",
    fetch: (request) => {
      const path = decodeURIComponent(new URL(request.url).pathname)
      const file = join(BRAND, path === "/" ? "book.html" : path)

      return file.startsWith(BRAND) && existsSync(file)
        ? new Response(Bun.file(file))
        : new Response("Not found", { status: 404 })
    },
  })
  const tailnet = Bun.spawnSync(["tailscale", "status", "--json"], { stderr: "ignore" })

  const name = tailnet.success
    ? TailnetStatus(tailnet.stdout.toString()).Self.DNSName.replace(/\.$/, "")
    : undefined

  console.log(
    `brand book: http://localhost:${port}${name === undefined ? "" : `\n            http://${name}:${port}`}`,
  )
  Bun.spawn(["open", `http://localhost:${port}`], { stdout: "ignore", stderr: "ignore" })
}

const [command, ...rest] = process.argv.slice(2)

if (command === "sync") sync()
else if (command === "check") check()
else if (command === "icon" && rest[0] === "add" && rest.length > 1) await iconAdd(rest.slice(1))
else if (command === "card") await card()
else if (command === "film") await film(rest)
else if (command === "show") show()
else {
  console.error(
    "usage: bun run brand sync | check | show | icon add <name...> | card | film [--page]   (see brand/AGENTS.md)",
  )
  process.exitCode = 1
}
