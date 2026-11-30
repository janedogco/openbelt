export const BRAND_MARKS = [
  "airtable",
  "apify",
  "asana",
  "atlassian",
  "buildkite",
  "calcom",
  "clickhouse",
  "clickup",
  "cloudflare",
  "coda",
  "datadog",
  "digitalocean",
  "dovetail",
  "dropbox",
  "fal",
  "figma",
  "framer",
  "github",
  "gitlab",
  "google",
  "googlecalendar",
  "googlechat",
  "googledocs",
  "googledrive",
  "googlegmail",
  "googlesheets",
  "googleslides",
  "googletasks",
  "grafana",
  "greenhouse",
  "hubspot",
  "huggingface",
  "intercom",
  "linear",
  "looker",
  "lucid",
  "miro",
  "mobbin",
  "neon",
  "netlify",
  "notion",
  "okta",
  "paddle",
  "pagerduty",
  "paypal",
  "planetscale",
  "posthog",
  "quickbooks",
  "salesforce",
  "sentry",
  "slack",
  "snowflake",
  "stripe",
  "supabase",
  "svelte",
  "todoist",
  "vercel",
  "webflow",
  "wikipedia",
  "wix",
  "zendesk",
] as const

export type BrandMark = (typeof BRAND_MARKS)[number]

export const BRAND_MARK_ALIASES: ReadonlyArray<readonly [string, BrandMark]> = [
  ["gcal", "googlecalendar"],
  ["gchat", "googlechat"],
  ["gdocs", "googledocs"],
  ["gdrive", "googledrive"],
  ["gmail", "googlegmail"],
  ["gsheets", "googlesheets"],
  ["gslides", "googleslides"],
  ["gtasks", "googletasks"],
]

const BRAND_MARK_KEYS: ReadonlySet<string> = new Set([
  ...BRAND_MARKS,
  ...BRAND_MARK_ALIASES.map(([alias]) => alias),
])

const squash = (text: string) => text.toLowerCase().replaceAll(/[^a-z0-9]/g, "")

const withoutApi = (text: string) => text.replace(/-api$/i, "")

export const markKeysOf = (
  view: { readonly connection: string; readonly provider?: string },
  label: string,
) => [
  ...(view.provider === undefined
    ? []
    : [squash(view.provider), squash(withoutApi(view.provider))]),
  squash(view.connection),
  squash(withoutApi(view.connection)),
  squash(label),
  squash(view.connection.split("-")[0] ?? ""),
]

export const hasBrandMark = (
  view: { readonly connection: string; readonly provider?: string },
  label: string,
) => markKeysOf(view, label).some((key) => BRAND_MARK_KEYS.has(key))

const MAX_ICON = 64_000

/** A Windows icon file: a header saying "icon" and how many images it holds. */
const isIco = (b: Uint8Array) => b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0 && b[4] !== 0

const ICON_STARTS = new Map<string, (bytes: Uint8Array) => boolean>([
  ["image/png", (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47],
  ["image/jpeg", (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ["image/gif", (b) => b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46],
  [
    "image/webp",
    (b) =>
      new TextDecoder().decode(b.slice(0, 4)) === "RIFF" &&
      new TextDecoder().decode(b.slice(8, 12)) === "WEBP",
  ],
  ["image/svg+xml", (b) => /<svg[\s>]/.test(new TextDecoder().decode(b.slice(0, 2000)))],
  ["image/x-icon", isIco],
  ["image/vnd.microsoft.icon", isIco],
])

export const ICON_RULES = `an icon is a PNG, JPEG, GIF, WebP, SVG or ICO image up to ${MAX_ICON / 1000} KB; a square one looks best`

export const iconProblem = (type: string, bytes: Uint8Array) => {
  const starts = ICON_STARTS.get(type)

  if (starts === undefined) return `${type || "no type"} isn't an image type an icon can be`

  if (bytes.length === 0) return "the image is empty"

  if (bytes.length > MAX_ICON) return `the image is ${Math.ceil(bytes.length / 1000)} KB`

  return starts(bytes) ? undefined : `those bytes aren't a ${type} image`
}

export const fromBase64 = (text: string) => {
  try {
    return Uint8Array.fromBase64(text.replaceAll(/\s/g, ""))
  } catch {
    return undefined
  }
}
