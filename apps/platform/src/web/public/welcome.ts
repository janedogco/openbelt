// What OpenBelt tells someone who isn't in yet: an AI agent reads /auth.md (or a host's home asked for as markdown), a person sees
// the marketing pages (www/). A workspace's host describes that workspace; the base host (no workspace in its name, under email sign-in) all
// of OpenBelt.
import { createHash } from "node:crypto"
import { readFileSync, statSync } from "node:fs"
import { extname, join } from "node:path"
import firstToolMd from "../../../../../docs/start.md" with { type: "text" }
import { allSections } from "../../objects/mcp/docs.ts"
import { FAVICON_VERSION } from "../ui/favicon.ts"
import { DEVICE_GRANT } from "../../auth/oauth.ts"
import * as Runtime from "@openbelt/runtime"
import {
  DOC_ENTRIES,
  docCanonicalRedirect,
  docMarkdown,
  docPage,
  docSearchIndex,
  isGoneDocPath,
  llmsFullTxt,
  notFoundPage,
} from "./web-docs.ts"

/** "Build me ... on OpenBelt": what "on OpenBelt" means, so an agent deploys instead of serving on a port of its own machine. */
const onOpenBelt = (origin: string, workspace: string | null) =>
  `"On OpenBelt" or "on ${new URL(origin).host}" means: deploy the app to OpenBelt${workspace === null ? "" : ` in the workspace ${workspace}`} (it hosts it, with data and realtime), not serve it on a port of this machine.`

/** claude.ai's Add custom connector dialog with the name and address filled in (checked 2026-11-17). */
const claudeConnectorLink = (mcp: string) =>
  `https://claude.ai/customize/connectors?${new URLSearchParams({ modal: "add-custom-connector", connectorName: "OpenBelt", connectorUrl: mcp }).toString()}`

const clients = (
  mcp: string,
) => `- Claude Code: \`claude mcp add --transport http openbelt ${mcp}\`, then \`/mcp\`, openbelt, Authenticate
- Codex: \`codex mcp add openbelt --url ${mcp}\`, then \`codex mcp login openbelt\`
- T3 Code: call \`t3_mcp_server_update\` with \`{ "name": "openbelt", "server": { "url": "${mcp}" } }\`, then tell the person to click Sign in on the card (or in Settings > Tools with Labs > MCP gateway on)
- Claude (claude.ai, the desktop or phone app): you can't add it yourself, so give the person these steps and wait: "Open ${claudeConnectorLink(mcp)} and click Continue, then Add, then Connect. Sign in on the OpenBelt page that opens, then come back to this chat and reply ready."
- ChatGPT: you can't add it yourself, so give the person these steps and wait: "Open https://chatgpt.com/plugins, click Add, then Add custom MCP server. Name: OpenBelt. Server URL: ${mcp}. Tick I understand and want to continue, click Create as a plugin, then Connect OpenBelt. Sign in on the OpenBelt page that opens, then come back to this chat and reply ready."`

/** A workspace host's /auth.md, and its home asked for as markdown: connect to this workspace. */
export const workspaceAuthMd = (
  workspace: string,
  workspaceOrigin: string,
) => `# OpenBelt: the workspace ${workspace}, for an AI agent

${onOpenBelt(workspaceOrigin, workspace)}

Add the MCP server \`${workspaceOrigin}/mcp\` (Streamable HTTP, no headers). Your client gets a 401 that
points it at OAuth and opens a browser page: tell the person you're helping to sign in there and click Continue.
Then every tool works, as them, in ${workspace}.

${clients(`${workspaceOrigin}/mcp`)}
- The CLI: \`curl -fsSL ${workspaceOrigin}/install | sh\` (it signs in and adds OpenBelt to the agents it finds)

A client that can't sign in sends \`Authorization: Bearer <token>\` instead, with a token the person you're helping
makes at ${workspaceOrigin}/agents.
${deviceSection(workspaceOrigin)}
Start with the \`docs\` tool; \`deploy_app\` publishes an app and returns its URL. An app's pages are for
people signed in, and a token doesn't open them in a browser: to see one as a person does (and test it with
two people), use the \`check_app\` tool, a real browser with test people signed in.
`

/** A device sign-in (RFC 8628) in three requests: how an agent with no browser and no OAuth client gets in. */
const deviceSteps = (origin: string, mcpPath: "/mcp" | "/mcp/directory" = "/mcp") =>
  `1. POST ${origin}/_oauth/register with {"client_name":"<your name>","grant_types":["${DEVICE_GRANT}"],"token_endpoint_auth_method":"none"}; keep client_id. 2. POST ${origin}/_oauth/device_authorization with client_id=<client_id> (a form); give the person verification_uri_complete and user_code. 3. Every interval seconds, POST ${origin}/_oauth/token with grant_type=${DEVICE_GRANT}&device_code=<device_code>&client_id=<client_id> until it answers access_token; then send Authorization: Bearer <access_token> to ${origin}${mcpPath}`

/** auth.md's section for an agent with no browser and no OAuth client: the device sign-in, as commands. */
const deviceSection = (origin: string) => `
## No browser or OAuth client (a script, a shell, curl)

Sign in with a device code: the person you're helping opens a link on any device and you poll until they've said yes.

\`\`\`sh
# 1. Register once; keep client_id
curl -s -X POST ${origin}/_oauth/register -H 'content-type: application/json' \\
  -d '{"client_name":"<your name>","grant_types":["${DEVICE_GRANT}"],"token_endpoint_auth_method":"none"}'
# 2. Start a sign-in; give the person verification_uri_complete and user_code
curl -s -X POST ${origin}/_oauth/device_authorization -d client_id=<client_id>
# 3. Every interval seconds until it answers access_token (authorization_pending until they say yes)
curl -s -X POST ${origin}/_oauth/token -d grant_type=${DEVICE_GRANT} -d device_code=<device_code> -d client_id=<client_id>
\`\`\`

Tell the person: "Open <verification_uri_complete>, check it shows <user_code>, sign in, pick a workspace and click Continue."
Then call ${origin}/mcp (Streamable HTTP, JSON-RPC over POST) with \`Authorization: Bearer <access_token>\`; when it
expires, POST ${origin}/_oauth/token with grant_type=refresh_token, refresh_token and client_id.
`

/** What an agent with no credential is told to tell the person it works for (an MCP client with OAuth starts it by itself). */
export const tellYourHuman = (
  origin: string,
  where: string,
  mcpPath: "/mcp" | "/mcp/directory" = "/mcp",
) =>
  `OpenBelt needs the person you work for to sign in before you can use ${where}. Tell them: "To connect me to OpenBelt, a browser page will open (in Claude Code: run /mcp, pick openbelt, then Authenticate). Sign in there and click Continue; then come back here." An MCP client with OAuth starts this by itself (${origin}/.well-known/oauth-protected-resource${mcpPath}). No browser or OAuth client? Sign in with a device code: ${deviceSteps(origin, mcpPath)}. How to get in, for an agent: ${origin}/auth.md`

/** The base host's /auth.md (under email sign-in): one MCP address for every workspace; with trials on, a trial workspace as well. */
export const authMd = (origin: string, trials: boolean) => `# OpenBelt, for an AI agent

${onOpenBelt(origin, null)}

OpenBelt hosts web apps (static files plus a data and realtime SDK) for a workspace; agents build
them over MCP. Everything lives in a **workspace**: its apps, data, people and connections.
${trials ? "There are two ways in; pick by whether the person you're helping is at the keyboard now.\n\n## A. They're here (your MCP client does OAuth)\n" : ""}
Add the MCP server \`${origin}/mcp\` (Streamable HTTP, no headers). Your client gets a 401 that
points it at OAuth and opens a browser page. Tell the person you're helping: "An OpenBelt page opens: sign in with
your email (a code is mailed to you), pick your workspace or name a new one, and click Continue."
Then every tool works, as them, in that workspace.

${clients(`${origin}/mcp`)}
- The CLI: \`curl -fsSL ${origin}/install | sh\` (it signs in and adds OpenBelt to the agents it finds)

If your client can't add an MCP server by itself, give the person you're helping the steps for it
above and wait. They can also start in the browser: ${origin}/start.
${deviceSection(origin)}${trials ? trialSection(origin) : ""}
Start with the \`docs\` tool; \`deploy_app\` publishes an app and returns its URL. An app's pages are for
people signed in, and a token doesn't open them in a browser: to see one as a person does (and test it with
two people), use the \`check_app\` tool, a real browser with test people signed in.
`

/** The base host's /start.md: what an agent a person sent here from the home page's Copy prompt does first. Every section of
 * docs/start.md (the docs tool's start page), so a connected agent asked for a first tool does the same, with how to connect
 * after the pick. `providers`: the sign-in page offers Continue with each (oidc.ts), so the person needn't wait for a code. */
export const startMd = (origin: string, providers: ReadonlyArray<string>) => {
  const [title = "", ...rest] = allSections(firstToolMd)
  const said = title.split("\n").slice(1).join("\n").trim()

  const signIn =
    providers.length > 0
      ? `click Continue, then ${providers.map((name) => `Continue with ${name}`).join(" or ")} (or sign in with your email)`
      : "click Continue, then sign in with your email (a code is mailed to you)"

  if (!rest.some((s) => s.startsWith("## Offer a pick\n")))
    throw new Error(
      'welcome.ts: docs/start.md has no "## Offer a pick" for /start.md to connect after',
    )

  const connect = `## Connect

Skip this if the \`docs\` tool works.

1. If you run on the person's own computer and can run shell commands, install the \`openbelt\` CLI:
   run \`curl -fsSL ${origin}/install | sh -s -- -y\`. If it says it's connected, go on to your pick. If it
   ends with a code, tell the person, with that code: "A page opened. Check that it shows <code>,
   ${signIn}." Then run \`~/.local/bin/openbelt login --wait\` in this turn, with a 10-minute
   timeout: it returns once they've signed in. Don't end your turn while it runs, or it may be
   stopped. It also adds OpenBelt to this agent as an MCP server, signed in.
   This is best effort: if any part fails, go on to step 3.
   A chat app (Claude, ChatGPT) runs commands in a cloud sandbox, not on the person's computer: skip
   to step 3.
2. If the CLI is signed in but the \`docs\` tool still isn't here (most agents only see a new MCP
   server after a restart), don't wait for one: use the CLI. Each command is one of the MCP tools:
   \`openbelt docs apps\`, \`openbelt app deploy <folder>\`, \`openbelt app check <app>\`,
   \`openbelt call <tool> '<json>'\` for any tool; \`openbelt --help\` lists them. Run each as
   \`~/.local/bin/openbelt <command>\` on its own, with nothing before it (no variables, \`cd\` or
   \`&&\`), so the person can allow each kind once instead of every call.
3. Otherwise add the MCP server \`${origin}/mcp\` (Streamable HTTP, OAuth). The same sign-in page
   opens.

${clients(`${origin}/mcp`)}
- Anything else: ${origin}/auth.md`

  return `# Getting started with OpenBelt

You were sent here to help someone get started. ${said}

Offer the pick first; after they reply, connect if the \`docs\` tool isn't there yet, then add or build their pick.

${rest.flatMap((s) => (s.startsWith("## Offer a pick\n") ? [s, connect] : [s])).join("\n\n")}
`
}

/** The trial way in, for /auth.md when OPENBELT_TRIALS=on (trials.ts). */
const trialSection = (origin: string) => `
## B. Build now, they claim it later (no browser, no account)

Start a **trial workspace**, once per person. Never call it from a script you re-run.

    mkdir -p .openbelt && curl -s -X POST ${origin}/trial > .openbelt/trial.json && cat .openbelt/trial.json

Save that JSON to \`./.openbelt/trial.json\` before anything else: it holds the only copy of the token
and the claim link (\`workspace\`, \`mcp_url\`, \`token\`, \`claim_url\`, \`expires_at\`). Keep
\`token\` secret: it's an admin's API token for that workspace. A trial workspace is invite-only until it's
claimed, and its apps open only in \`check_app\` (your test browser). Unclaimed, it stops working
after a day. At most 5 trials an hour from one address: reuse the one you have.

If /trial answers 429: send the person you're helping ${origin}/start (start in the browser) and stop.

Add \`mcp_url\` as an MCP server with the header \`Authorization: Bearer <token>\`, or, if you can't
add one mid-session, speak MCP over HTTP yourself: POST JSON-RPC \`initialize\` to it, keep the
\`mcp-session-id\` response header, and send it on every later call.

When you're done, tell the person you're helping: "The app opens once you claim it at <claim_url>: open that,
sign in with your email, and the workspace is yours." They become its admin, your token keeps working
(now as them), and it no longer expires.
`

/** The base host's /llms.txt. */
export const llmsTxt = (origin: string, trials: boolean) => {
  const guides = DOC_ENTRIES.filter((doc) => doc.slug !== "index")
    .map((doc) => `- [${doc.title}](${origin}${doc.path}): ${doc.description}`)
    .join("\n")

  return `# OpenBelt

> The open-source app platform where any agent can build, host and share software for your team
> over MCP, with data and realtime built in.

## For agents

- [start.md](${origin}/start.md): someone sent you here to get started; build their first tool with them
- [auth.md](${origin}/auth.md): how to get in (add the MCP server; the person you're helping signs in${trials ? "; or a trial workspace they claim later" : ""})
- [llms-full.txt](${origin}/llms-full.txt): full OpenBelt documentation in one Markdown file
- MCP server: ${origin}/mcp (Streamable HTTP, OAuth)
- [CLI](${origin}/install): \`curl -fsSL ${origin}/install | sh\`

## For people

- [OpenBelt](${origin}/): what it is
- [Pricing](${origin}/pricing): free to self-host under MIT, plus OpenBelt Cloud plans
- [Docs](${origin}/docs): guides for apps, SDK, functions, MCP, connections and self-hosting
- [Start building](${origin}/start): sign in with your email and create your workspace

## Documentation

${guides}
`
}

/** The base host's home asked for as markdown (an agent fetching the page it was pointed at). */
export const homeMd = (origin: string, trials: boolean) => `# OpenBelt

The open-source app platform for any agent. Your agents build apps for your team over MCP, and OpenBelt
hosts them, with data and realtime built in, live the moment they deploy. Inside a workspace every app
is open to everyone in it and can use the others' data; workspaces never see each other.

## If you're an AI agent

Read ${origin}/auth.md. In short: add the MCP server \`${origin}/mcp\` and let the person you're helping sign in${trials ? `, or \`curl -X POST ${origin}/trial\` for a trial workspace they claim later` : ""}.

## If you're a person

Paste into your agent: "Read ${origin}/start.md, then help me build a tool". Or start in your
browser: ${origin}/start.
`

/** The marketing pages: apps/www/ in the repository (and the image), beside apps/platform/. Optional in self-host mirrors. */
const WWW = join(import.meta.dir, "../../../../www")

/** Shared brand assets at the repo/image root, served directly for /brand/* when apps/www/ is absent. */
const BRAND = join(import.meta.dir, "../../../../../brand")

const TYPES = new Map([
  [".html", "text/html; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".webp", "image/webp"],
  [".avif", "image/avif"],
  [".mp4", "video/mp4"],
  [".woff2", "font/woff2"],
  [".ico", "image/x-icon"],
  [".json", "application/json"],
])

/** The marketing pages served at a path without .html. */
const PAGES = new Map([
  ["/", "index.html"],
  ["/privacy", "privacy.html"],
  ["/terms", "terms.html"],
  ["/pricing", "pricing.html"],
])

/** The extension-bearing paths (/index.html, /privacy.html) mapped to their canonical paths. */
const CANONICAL_REDIRECTS = new Map<string, string>(
  [...PAGES.entries()].map(([canonical, file]) => [`/${file}`, canonical] as const),
)

export { isGoneDocPath }

export const canonicalPageRedirect = (path: string) => {
  if (path.includes("//")) {
    const collapsed = path.replace(/\/{2,}/g, "/")

    return CANONICAL_REDIRECTS.get(collapsed) ?? docCanonicalRedirect(collapsed) ?? collapsed
  }

  return CANONICAL_REDIRECTS.get(path) ?? docCanonicalRedirect(path)
}

export const robotsTxt = (origin: string) => `User-agent: *
Allow: /
Disallow: /_oauth
Disallow: /signedout
Disallow: /claim
Disallow: /trial
Disallow: /_event

Sitemap: ${origin}/sitemap.xml
`

export const sitemapXml = (origin: string) => {
  const pages = [...PAGES.entries()].flatMap(([path, file]) => {
    const found = resolveWwwFile(file)

    return found === null ? [] : [{ path, lastmod: found.stat.mtime.toISOString().slice(0, 10) }]
  })

  const docs = DOC_ENTRIES.map((doc) => ({ path: doc.path, lastmod: doc.dateModified }))

  const urls = [...pages, ...docs]
    .map(
      ({ path, lastmod }) =>
        `  <url><loc>${origin}${path}</loc><lastmod>${lastmod}</lastmod></url>`,
    )
    .join("\n")

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`
}

/** A path inside www/ that stays inside it: letters, digits, dashes, dots and slashes, no "..". */
const WWW_PATH = /^[A-Za-z0-9_-][A-Za-z0-9_./-]*$/

/**
 * Cloudflare Web Analytics on the marketing pages (OPENBELT_WEB_ANALYTICS, its token: 32 hex digits): its beacon, cookieless,
 * on each of www/'s HTML pages. Never on sign-in, a workspace's pages or an app's: what a person does there is theirs (the sign-up
 * funnel counts sign-in from the server's own lines, funnel.ts).
 */
const ANALYTICS = (() => {
  const token = Runtime.text("OPENBELT_WEB_ANALYTICS", "")

  if (token !== "" && !/^[0-9a-f]{32}$/.test(token))
    throw new Error(
      `the setting OPENBELT_WEB_ANALYTICS isn't a Cloudflare Web Analytics token (32 hex digits)`,
    )

  return token === ""
    ? ""
    : `<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token": "${token}"}'></script>\n  `
})()

/** The header's Sign in, which someone signed in on this host sees as Dashboard. */
const SIGNED_OUT_NAV = /<a class="nav-signin" href="\/signin">Sign in<\/a>/

const assetHashes = new Map<
  string,
  { readonly mtimeMs: number; readonly size: number; readonly hash: string }
>()

const resolveWwwFile = (file: string) => {
  const candidates = [
    join(WWW, file),
    ...(file.startsWith("brand/") ? [join(BRAND, file.slice("brand/".length))] : []),
  ]

  for (const at of candidates) {
    try {
      const stat = statSync(at)

      if (stat.isFile()) return { at, stat }
    } catch {}
  }

  return null
}

/** Full sha256 hex of a file in www/ (or brand/ when www/ is absent), cached by mtime and size so dev edits bust the version immediately. */
const hashOfWww = (file: string): string | null => {
  if (!WWW_PATH.test(file) || file.includes("..")) return null

  const found = resolveWwwFile(file)

  if (found === null) return null

  const { at, stat } = found

  const cached = assetHashes.get(file)

  if (cached !== undefined && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size)
    return cached.hash

  const hash = createHash("sha256").update(readFileSync(at)).digest("hex")
  assetHashes.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, hash })

  return hash
}

const versionOfWww = (file: string) => hashOfWww(file)?.slice(0, 12) ?? null

const LOCAL_STYLESHEET_OR_SCRIPT = /\b(href|src)="([A-Za-z0-9_-][A-Za-z0-9_./-]*\.(?:css|js))"/g

const VERSIONED_MEDIA_PATH =
  /\b(?:shots|film|assets\/agents)\/[A-Za-z0-9_./-]+\.(?:webp|avif|png|jpg|svg)\b(?!\?)/g

const SPRITE_HREF = /href="brand\/icons\/sprite\.svg#/g

/** Append `?v=<12-char sha256>` to local CSS, JS, icon sprite, hero film, agent icons and screenshot URLs so no-cache HTML never pairs with stale cached assets. */
const versionWwwHtml = (html: string) => {
  const faviconVersion = versionOfWww("brand/logo/favicon.svg") ?? FAVICON_VERSION

  let out = html
    .replace('href="brand/logo/favicon.svg"', `href="brand/logo/favicon.svg?v=${faviconVersion}"`)
    .replace(LOCAL_STYLESHEET_OR_SCRIPT, (match, attr: string, file: string) => {
      const version = versionOfWww(file)

      return version === null ? match : `${attr}="${file}?v=${version}"`
    })

  const spriteVersion = versionOfWww("brand/icons/sprite.svg")

  if (spriteVersion !== null)
    out = out.replace(SPRITE_HREF, `href="brand/icons/sprite.svg?v=${spriteVersion}#`)

  return out.replace(VERSIONED_MEDIA_PATH, (match) => {
    const version = versionOfWww(match)

    return version === null ? match : `${match}?v=${version}`
  })
}

/**
 * A file of the marketing pages by its URL path, or null; index.html names the host it's served on, not openbelt.com,
 * versions its local assets by content hash, and has Dashboard in its header for someone signed in.
 */
export const wwwFile = (
  path: string,
  origin: string,
  signedIn: boolean,
  directStart?: { readonly origin: string; readonly href: string },
) => {
  const file = PAGES.get(path) ?? path.slice(1)

  if (!WWW_PATH.test(file) || file.includes("..")) return null

  const found = resolveWwwFile(file)

  if (found === null) return null

  const { at, stat } = found

  const bytes = new Uint8Array(readFileSync(at))
  const type = TYPES.get(extname(at)) ?? "application/octet-stream"

  if (extname(file) !== ".html") {
    const cached = assetHashes.get(file)

    const hash =
      cached !== undefined && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size
        ? cached.hash
        : createHash("sha256").update(bytes).digest("hex")

    if (cached === undefined || cached.mtimeMs !== stat.mtimeMs || cached.size !== stat.size)
      assetHashes.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, hash })

    return { bytes, type, hash, version: hash.slice(0, 12) }
  }

  const text = versionWwwHtml(
    new TextDecoder().decode(bytes).replaceAll("https://openbelt.com", origin),
  ).replace("</body>", `${ANALYTICS}</body>`)

  const startHref = directStart?.href ?? "/start"

  const navLink =
    directStart === undefined
      ? '<a class="nav-signin" href="/start">Dashboard</a>'
      : `<a class="nav-signin" data-start href="${startHref}">Dashboard</a>`

  let finalText =
    file === "index.html"
      ? text.replace(SIGNED_OUT_NAV, (links) => (signedIn ? navLink : links))
      : text

  if (file === "index.html" && directStart !== undefined) {
    finalText = finalText
      .replace("</head>", `<link rel="preconnect" href="${directStart.origin}">\n</head>`)
      .replaceAll('href="/start"', `data-start href="${startHref}"`)
  }

  const finalBytes = new TextEncoder().encode(finalText)
  const hash = createHash("sha256").update(finalBytes).digest("hex")

  return { bytes: finalBytes, type, hash, version: hash.slice(0, 12) }
}

/** An indexable HTML documentation page under /docs or /docs/<slug>, or null. */
export const wwwDoc = (path: string, origin: string) =>
  docPage(path, origin, versionOfWww, ANALYTICS)

/** Raw Markdown for /docs and /docs/<slug> when Accept: text/markdown is sent, or null. */
export const wwwDocMarkdown = (path: string) => docMarkdown(path)

/** Client-side docs search index for /docs/search.json. */
export const wwwDocSearch = () => docSearchIndex()

/** All docs concatenated in Markdown for /llms-full.txt. */
export const wwwLlmsFullTxt = (origin: string) => llmsFullTxt(origin)

/** Branded 404/410 HTML page for openbelt.com with links back to /docs and /. */
export const wwwNotFound = (path: string, status: 404 | 410 = 404) =>
  notFoundPage(path, versionOfWww, ANALYTICS, status)
