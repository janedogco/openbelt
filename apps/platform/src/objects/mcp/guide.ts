import * as Effect from "effect/Effect"
import aiMd from "../../../../../docs/ai.md" with { type: "text" }
import connectionsMd from "../../../../../docs/connections.md" with { type: "text" }
import debuggingMd from "../../../../../docs/debugging.md" with { type: "text" }
import functionsMd from "../../../../../docs/functions.md" with { type: "text" }
import rulesMd from "../../../../../docs/rules.md" with { type: "text" }
import sdkMd from "../../../../../docs/sdk.md" with { type: "text" }
import startMd from "../../../../../docs/start.md" with { type: "text" }
import appsMd from "../../../../../docs/apps.md" with { type: "text" }
import codeMd from "../../../../../docs/code.md" with { type: "text" }
import viewersMd from "../../../../../docs/viewers.md" with { type: "text" }
import workspaceMd from "../../../../../docs/workspace.md" with { type: "text" }
import { allSections, section } from "./docs.ts"
import { Refused } from "@openbelt/model"
import { platformPlugins } from "../../plugins/kernel/index.ts"

const BASE_INSTRUCTIONS =
  'OpenBelt builds and runs small web apps for a workspace (pages, data, functions, connections). Two tools: search({ query }) finds the operations for a task with input schemas, plus matching apps and connections; call({ tool, args }) runs one operation. Run operations named in docs or refusals (deploy_app, check_app…) with call. Personal and workspace settings are separate; every call checks permissions. For an app, search existing apps and connections. Before deploying, read just the apps and sdk sections "Deploying" and "SDK" via call({ tool: "docs", args: { page: "sdk", section: "SDK" } }). Use preview data for browser writes; check_app proves the result. Public apps: docs apps, Public apps. Workspace settings: docs workspace. Never ask for credentials in chat: call connection_connect or set_secret to open OpenBelt\'s secure prompt.'

export const currentGuideInstructions = () =>
  `${BASE_INSTRUCTIONS}${platformPlugins
    .mcpGuideFragments()
    .map((f) => f.text)
    .join("")}`

const instructions = currentGuideInstructions

const PAGE_NAMES = [
  "start",
  "apps",
  "sdk",
  "ai",
  "functions",
  "code",
  "rules",
  "viewers",
  "debugging",
  "connections",
  "workspace",
] as const

type PageName = (typeof PAGE_NAMES)[number]

/** What the docs tool's page takes: a page, or a name agents reach for that means one (check_app's actions are on debugging). */
const PAGE_OF = {
  start: "start",
  apps: "apps",
  sdk: "sdk",
  ai: "ai",
  llm: "ai",
  chatgpt: "ai",
  openai: "ai",
  models: "ai",
  functions: "functions",
  duckdb: "functions",
  wasm: "functions",
  wasi: "functions",
  jobs: "functions",
  webhooks: "functions",
  payments: "functions",
  stripe: "functions",
  code: "code",
  rules: "rules",
  viewers: "viewers",
  debugging: "debugging",
  connections: "connections",
  workspace: "workspace",
  check_app: "debugging",
  check: "debugging",
  testing: "debugging",
  files: "sdk",
  uploads: "sdk",
  realtime: "sdk",
  presence: "sdk",
  public: "apps",
  widgets: "apps",
  widget: "apps",
  people: "workspace",
} as const satisfies Record<string, PageName>

/**
 * A name that means one section of its page: docs({ page }) returns that section, not the page from its top, then where the
 * page the section points at is, since it is not one of these.
 */
const widgetSection = {
  section: "iPhone widgets",
  more: 'For deployment, read docs({ page: "apps", section: "Deploying" }).',
}

const SECTION_OF: Partial<
  Record<keyof typeof PAGE_OF, { readonly section: string; readonly more: string }>
> = {
  widget: widgetSection,
  widgets: widgetSection,
  people: {
    section: "People and groups",
    more: "The People & groups page it names is on the web: https://openbelt.com/docs/people",
  },
}

/** Names asked for that no docs page covers: docs({ page }) says where each is, instead of refusing the name. */
const ELSEWHERE = {
  pricing:
    "Pricing is not one of the docs pages. OpenBelt is free and self-hosted under the MIT license.",
} as const

const isElsewhere = (name: string): name is keyof typeof ELSEWHERE => name in ELSEWHERE

type DocPage = keyof typeof PAGE_OF | keyof typeof ELSEWHERE

export const DOC_PAGES = [...Object.keys(PAGE_OF), ...Object.keys(ELSEWHERE)].filter(
  (name): name is DocPage => name in PAGE_OF || isElsewhere(name),
)

/** A link to a docs page this tool doesn't have (mcp, people, running, tailnet): its web address, since docs({ page }) refuses the name. */
const onTheWeb = (text: string) =>
  text.replaceAll(/\]\(\.\/([a-z-]+)\.md(#[^)]*)?\)/g, (link, name: string, anchor = "") =>
    PAGE_NAMES.some((served) => served === name)
      ? link
      : `](https://openbelt.com/docs/${name}${anchor})`,
  )

const page = (markdown: string, sections: ReadonlyArray<string>) => ({
  about: /^description: (.*)$/m.exec(markdown)?.[1] ?? "",
  sections: sections.map(onTheWeb),
})

/**
 * What the sdk page says about uploads beyond its "## Files" section, each left out when uploads are off (files.ts UPLOADS). Each
 * must be in the page: a docs edit that changes one fails here, at start, instead of telling agents about uploads they can't use.
 */
const UPLOAD_MENTIONS: ReadonlyArray<{ readonly pattern: RegExp; readonly replacement: string }> = [
  { pattern: /files people upload \(files\.put, a url for `<img>`\), /, replacement: "" },
  {
    pattern:
      /^\| `file_too_large`, `workspace_storage_full`, `disk_low`, `busy`, `storage`[^\n]*\n/m,
    replacement: "",
  },
  {
    pattern: /no such document, app, environment or file\./,
    replacement: "no such document, app or environment.",
  },
  { pattern: / Upload it with `files\.put`\./, replacement: "" },
]

const withoutUploads = (text: string): string =>
  UPLOAD_MENTIONS.reduce(
    (left, { pattern, replacement }) => left.replace(pattern, replacement),
    text,
  )

for (const { pattern } of UPLOAD_MENTIONS) {
  if (!pattern.test(sdkMd))
    throw new Error(
      `guide.ts: docs/sdk.md no longer matches ${pattern.source.slice(0, 60)}: update UPLOAD_MENTIONS`,
    )
}

/** The functions page's ctx.files, left out with uploads off: it reads only files people upload. Like UPLOAD_MENTIONS, checked at start. */
const CTX_FILES = /^- `files`: the app's own uploaded files[^]*?(?=^- )/m

if (!CTX_FILES.test(functionsMd))
  throw new Error(
    "guide.ts: docs/functions.md no longer has its `files` bullet in ctx: update CTX_FILES",
  )

/** The apps page's bullet on files the app shows as content, left out with uploads off. Like UPLOAD_MENTIONS, checked at start. */
const APPS_FILES = /^- Pictures, PDFs, audio and video the app shows as content[^]*?(?=^- )/m

if (!APPS_FILES.test(appsMd))
  throw new Error(
    "guide.ts: docs/apps.md no longer has its bullet on content files: update APPS_FILES",
  )

const pagesFor = (uploads: boolean): Record<PageName, ReturnType<typeof page>> => {
  if (uploads) return PAGES

  const sdk = PAGES.sdk
  const functions = PAGES.functions

  return {
    ...PAGES,
    apps: {
      ...PAGES.apps,
      sections: PAGES.apps.sections.map((text) => text.replace(APPS_FILES, "")),
    },
    functions: {
      ...functions,
      sections: functions.sections.map((text) => text.replace(CTX_FILES, "")),
    },
    sdk: {
      about: withoutUploads(sdk.about),
      sections: sdk.sections.filter((text) => !text.startsWith("## Files\n")).map(withoutUploads),
    },
  }
}

/** Sections kept on the web docs only (not sent in the MCP docs tool): guard.ts requires every ## heading in a guide page to be in PAGES or here. */
const WEB_ONLY_SECTIONS: Partial<Record<PageName, ReadonlyArray<string>>> = {
  apps: [
    "## More on environments",
    "## More on reading and patching",
    "## Versions",
    "## The workspace's home page",
    "## Workspaces",
  ],
  sdk: ["## Sign-in", "## Examples", "## Realtime and preview environments", "## Under the hood"],
  rules: ["## More on rule syntax", "## Testing a denial", "## MCP writes"],
  viewers: [
    "## More on test people",
    "## Who says so",
    "## Email sign-in",
    "## Sign-in on a public host",
    "## Every app on its own host",
    "## Installed workspace",
    "## Notifications",
  ],
  debugging: ["## More on check_app", "## Errors from the browser", "## Trace ids and logs"],
  connections: ["## Marks", "## Your settings", "## For admins", "## HTTP", "## How it works"],
  workspace: [
    "## Apps that embed other apps",
    "## Make another workspace",
    "## Reference: every operation",
  ],
}

const MD_BY_PAGE: Partial<Record<PageName, string>> = {
  apps: appsMd,
  sdk: sdkMd,
  rules: rulesMd,
  viewers: viewersMd,
  debugging: debuggingMd,
  connections: connectionsMd,
  workspace: workspaceMd,
}

for (const name of PAGE_NAMES) {
  const md = MD_BY_PAGE[name]
  const headings = WEB_ONLY_SECTIONS[name]

  if (md === undefined || headings === undefined) continue

  for (const heading of headings) section(md, heading)
}

const PAGES: Record<PageName, ReturnType<typeof page>> = {
  start: page(startMd, allSections(startMd)),
  apps: page(appsMd, [
    section(appsMd, "# Apps"),
    section(appsMd, "## Deploying"),
    section(appsMd, "## iPhone widgets"),
    section(appsMd, "## Files and names"),
    section(appsMd, "## In the frame"),
    section(appsMd, "## Preview environments"),
    section(appsMd, "## Changing an existing app"),
    section(appsMd, "## openbelt.json"),
    section(appsMd, "## Public apps: anyone opens them on the public host"),
    section(appsMd, "## Installable apps and notifications"),
    section(appsMd, "## Remix: an app made from another, as your own"),
    section(appsMd, "## Skills"),
  ]),
  sdk: page(sdkMd, [
    section(sdkMd, "# SDK"),
    section(sdkMd, "## Documents"),
    section(sdkMd, "## Importing documents over MCP"),
    section(sdkMd, "## Using another app's data"),
    section(sdkMd, "## Files"),
    section(sdkMd, "## Aggregates: db.aggregate"),
    section(sdkMd, "## Functions: db.fn and db.query"),
    section(sdkMd, "## Presence and broadcast: realtime"),
    section(sdkMd, "## Connections: tools.call"),
    section(sdkMd, "## Theme"),
    section(sdkMd, "## Device"),
    section(sdkMd, "## Errors"),
  ]),
  ai: page(aiMd, allSections(aiMd)),
  functions: page(functionsMd, [
    section(functionsMd, "# Functions"),
    section(functionsMd, "## Writing a function"),
    section(functionsMd, "## Function context (ctx)"),
    section(functionsMd, "## DuckDB SQL and WASI commands"),
    section(functionsMd, "## Transactions and retries"),
    section(functionsMd, "## Live queries"),
    section(functionsMd, "## Input and output schemas"),
    section(functionsMd, "## Calling functions"),
    section(functionsMd, "## Secrets, network, and connections"),
    section(functionsMd, "## Schedules, webhooks, triggers and later: runs nobody calls"),
    section(functionsMd, "## Long jobs: work that takes minutes"),
    section(functionsMd, "## Payments with Stripe"),
    section(functionsMd, "## Testing functions"),
    section(functionsMd, "## Limits"),
  ]),
  code: page(codeMd, [
    section(codeMd, "# Code (execute)"),
    section(codeMd, "## The workspace API"),
    section(codeMd, "## Limits"),
  ]),
  rules: page(rulesMd, [
    section(rulesMd, "# Access rules"),
    section(rulesMd, "## Rule syntax"),
    section(rulesMd, "## Denials"),
  ]),
  viewers: page(viewersMd, [
    section(viewersMd, "# Users & auth"),
    section(viewersMd, "## Test as several people"),
  ]),
  debugging: page(debuggingMd, [section(debuggingMd, "## Check your work")]),
  connections: page(connectionsMd, [
    section(connectionsMd, "# MCP Gateway & Connections"),
    section(connectionsMd, "## Finding one"),
    section(connectionsMd, "## Skills from connections"),
    section(connectionsMd, "## Whose token"),
    section(connectionsMd, "## Who may use what"),
    section(connectionsMd, "## In apps"),
  ]),
  workspace: page(workspaceMd, [
    section(workspaceMd, "# Manage a workspace"),
    section(workspaceMd, "## Find operations"),
    section(workspaceMd, "## People and groups"),
    section(workspaceMd, "## Connections and access"),
    section(workspaceMd, "## Tokens, consent and agent sign-outs"),
  ]),
}

const headingOf = (text: string) => (text.split("\n", 1)[0] ?? "").replace(/^#+\s*/, "")

const norm = (text: string) =>
  text
    .replace(/^#+\s*/, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "")

/** The instructions and the docs tool as an agent on this OpenBelt reads them: uploads in them only when they're on. */
const build = (uploads: boolean) => {
  const pages = pagesFor(uploads)
  const guideText = instructions()

  const index = [
    guideText,
    "",
    'OpenBelt\'s docs, a page at a time: docs({ page: "apps" }) returns that page, docs({ page: "functions", section: "Limits" }) one section of it. Before your first deploy_app, read apps and sdk.',
    "",
    ...PAGE_NAMES.map((name) => {
      const [title = "", ...rest] = pages[name].sections.map(headingOf)
      const listed = rest.length === 0 ? "" : `\n  Sections: ${rest.join("; ")}`

      return `- ${name} (${title}): ${pages[name].about}${listed}`
    }),
  ].join("\n")

  const docsFor = (sent: { readonly page?: DocPage; readonly section?: string }) => {
    if (sent.page !== undefined && isElsewhere(sent.page))
      return Effect.succeed(ELSEWHERE[sent.page])

    const part =
      sent.page === undefined || sent.section !== undefined ? undefined : SECTION_OF[sent.page]

    const asked = {
      page: sent.page === undefined ? undefined : PAGE_OF[sent.page],
      section: sent.section ?? part?.section,
    }

    if (asked.section === undefined)
      return Effect.succeed(
        asked.page === undefined ? index : pages[asked.page].sections.join("\n\n"),
      )

    const among = asked.page === undefined ? PAGE_NAMES : [asked.page]
    const all = among.flatMap((name) => pages[name].sections.map((text) => ({ name, text })))
    const wanted = norm(asked.section)
    const exact = all.filter((s) => norm(headingOf(s.text)) === wanted)

    const found =
      exact.length > 0 ? exact : all.filter((s) => norm(headingOf(s.text)).startsWith(wanted))

    const [only] = found

    if (found.length === 1 && only !== undefined)
      return Effect.succeed(part === undefined ? only.text : `${only.text}\n\n${part.more}`)

    const named = (found.length > 1 ? found : all).map((s) => `${s.name}: "${headingOf(s.text)}"`)

    const what =
      found.length > 1
        ? `several sections start "${asked.section}"`
        : `there's no section "${asked.section}"${asked.page === undefined ? "" : ` in ${asked.page}`}`

    return Effect.fail(
      new Refused({
        message: `${what}. Pass one of these as section, with its page: ${named.join(", ")}. docs() with no arguments is the index.`,
      }),
    )
  }

  return { instructions: guideText, docsFor }
}

let cachedGuides:
  | { readonly on: ReturnType<typeof build>; readonly off: ReturnType<typeof build> }
  | undefined

/** What agents read on this OpenBelt: OPENBELT_UPLOADS on or off (files.ts). */
export const guideFor = (uploads: boolean) => {
  cachedGuides ??= { on: build(true), off: build(false) }

  return cachedGuides[uploads ? "on" : "off"]
}
