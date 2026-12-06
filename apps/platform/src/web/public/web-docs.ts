// Indexable HTML documentation rendered from docs/*.md for openbelt.com/docs and /docs/<slug>.
import { createHash } from "node:crypto"
import { statSync } from "node:fs"
import { join } from "node:path"
import { FAVICON_VERSION } from "../ui/favicon.ts"
import * as Runtime from "@openbelt/runtime"
import { highlightCodeBlocks } from "./web-docs-highlight.ts"
import { DOC_GROUPS, DOC_SPECS, WEB_FALSE_SLUGS, type DocGroup } from "./web-docs-manifest.ts"

const escapeHtml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")

const stripHtml = (value: string) =>
  value
    .replaceAll(/<[^>]+>/g, " ")
    .replaceAll(/&amp;/g, "&")
    .replaceAll(/&lt;/g, "<")
    .replaceAll(/&gt;/g, ">")
    .replaceAll(/&quot;/g, '"')
    .replaceAll(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim()

const trimMeta = (text: string, max = 158) => {
  const clean = text.replaceAll("`", "").replace(/\s+/g, " ").trim()

  if (clean.length <= max) return clean

  const cut = clean.slice(0, max - 1)
  const space = cut.lastIndexOf(" ")

  return `${(space > 80 ? cut.slice(0, space) : cut).replace(/[.,;:-]+$/, "")}…`
}

const parseFrontmatter = (markdown: string) => {
  const match = /^---\n([\s\S]*?)\n---\n*/.exec(markdown)
  const header = match?.[1] ?? ""
  const body = match === null ? markdown : markdown.slice(match[0].length)
  const title = /^title:\s*(.+)$/m.exec(header)?.[1]?.trim() ?? "OpenBelt Docs"
  const description = /^description:\s*(.+)$/m.exec(header)?.[1]?.trim() ?? ""

  return { title, description, body }
}

const SLUGS = new Set(DOC_SPECS.map((spec) => spec.slug))

const WEB_FALSE = new Set<string>(WEB_FALSE_SLUGS)

const PUBLIC_DOCS_GITHUB = "https://github.com/janedogco/openbelt/blob/main/docs"

const docHrefFor = (slug: string, hash = "") => {
  if (SLUGS.has(slug)) {
    const path = slug === "index" ? "/docs" : `/docs/${slug}`

    return `${path}${hash}`
  }

  if (slug === "start") return `/start.md${hash}`

  if (WEB_FALSE.has(slug)) return `${PUBLIC_DOCS_GITHUB}/${slug}.md${hash}`

  return null
}

const rewriteDocLinks = (html: string) =>
  html.replace(
    /href="(?:\.\/)?([a-z0-9-]+)\.md(#[^"]*)?"/g,
    (full, slug: string, hash: string | undefined) => {
      const target = docHrefFor(slug, hash)

      return target === null ? full : `href="${target}"`
    },
  )

const rewriteMarkdownLinks = (markdown: string) => {
  let fenced = false

  return markdown
    .split("\n")
    .map((line) => {
      if (line.trimStart().startsWith("```")) {
        fenced = !fenced

        return line
      }

      if (fenced) return line

      return line.replace(
        /\]\((?:\.\/)?([a-z0-9-]+)\.md(#[^)]*)?\)/g,
        (full, slug: string, hash: string | undefined) => {
          const target = docHrefFor(slug, hash)

          return target === null ? full : `](${target})`
        },
      )
    })
    .join("\n")
}

const CALLOUT_KINDS = new Map([
  ["NOTE", { kind: "note", label: "Note" }],
  ["TIP", { kind: "tip", label: "Tip" }],
  ["WARNING", { kind: "warning", label: "Warning" }],
])

const transformCallouts = (html: string) =>
  html.replace(
    /<blockquote>\s*<p>\[!(NOTE|TIP|WARNING)\](<\/p>)?(?:<br\s*\/?>|\s)*([\s\S]*?)<\/blockquote>/g,
    (full, rawKind: string, closedPara: string | undefined, rest: string) => {
      const meta = CALLOUT_KINDS.get(rawKind)

      if (meta === undefined) return full

      const trimmed = rest.trim()
      const body = closedPara !== undefined ? trimmed : `<p>${trimmed}`

      return `<div class="docs-callout docs-callout-${meta.kind}"><p class="docs-callout-title">${meta.label}</p>${body}</div>`
    },
  )

const wrapTables = (html: string) =>
  html.replace(
    /<table>[\s\S]*?<\/table>/g,
    (table) => `<div class="docs-table-wrap">${table}</div>`,
  )

type TocItem = {
  readonly id: string
  readonly text: string
}

const extractToc = (html: string): ReadonlyArray<TocItem> =>
  [...html.matchAll(/<h2\s+id="([^"]+)">([\s\S]*?)<\/h2>/g)].map((m) => ({
    id: m[1] ?? "",
    text: stripHtml(m[2] ?? ""),
  }))

const DOCS_DIR = join(import.meta.dir, "../../../../../docs")

const FALLBACK_DATE = new Date().toISOString().slice(0, 10)

const docDateModified = (slug: string) => {
  try {
    return statSync(join(DOCS_DIR, `${slug}.md`))
      .mtime.toISOString()
      .slice(0, 10)
  } catch {
    return FALLBACK_DATE
  }
}

type CompiledDoc = {
  readonly index: number
  readonly slug: string
  readonly path: string
  readonly group: DocGroup
  readonly title: string
  readonly description: string
  readonly metaDescription: string
  readonly dateModified: string
  readonly markdown: string
  readonly html: string
  readonly toc: ReadonlyArray<TocItem>
  readonly searchText: string
}

const COMPILED: ReadonlyArray<CompiledDoc> = DOC_SPECS.map((spec, index) => {
  const { title, description, body } = parseFrontmatter(spec.markdown)
  const path = spec.slug === "index" ? "/docs" : `/docs/${spec.slug}`

  const rendered = highlightCodeBlocks(
    wrapTables(transformCallouts(rewriteDocLinks(Runtime.markdownHtml(body)))),
  )

  const toc = extractToc(rendered)

  const plain = stripHtml(rendered.replaceAll(/<pre[\s\S]*?<\/pre>/g, " "))

  return {
    index,
    slug: spec.slug,
    path,
    group: spec.group,
    title: spec.slug === "index" ? "Overview" : title,
    description,
    metaDescription: trimMeta(
      description || "OpenBelt documentation for building and hosting MCP apps.",
    ),
    dateModified: docDateModified(spec.slug),
    markdown: rewriteMarkdownLinks(body.trim()),
    html: rendered,
    toc,
    searchText: plain.slice(0, 1200),
  }
})

const BY_PATH = new Map(COMPILED.map((doc) => [doc.path, doc]))

export const DOC_ENTRIES: ReadonlyArray<{
  readonly slug: string
  readonly path: string
  readonly title: string
  readonly description: string
  readonly dateModified: string
}> = COMPILED.map(({ slug, path, title, description, dateModified }) => ({
  slug,
  path,
  title,
  description,
  dateModified,
}))

const SEARCH_INDEX_BYTES = new TextEncoder().encode(
  JSON.stringify(
    COMPILED.map((doc) => ({
      path: doc.path,
      title: doc.title,
      group: doc.group,
      description: doc.description,
      headings: doc.toc,
      text: doc.searchText,
    })),
  ),
)

const SEARCH_INDEX_HASH = createHash("sha256").update(SEARCH_INDEX_BYTES).digest("hex")

/** Lightweight client-side search index for /docs/search.json, built once at startup. */
export const docSearchIndex = () => ({
  bytes: SEARCH_INDEX_BYTES,
  hash: SEARCH_INDEX_HASH,
})

/** Raw markdown body for /docs and /docs/<slug> when requested with Accept: text/markdown. */
export const docMarkdown = (path: string): string | null => {
  const doc = BY_PATH.get(path)

  if (doc === undefined) return null

  return `${doc.markdown}\n`
}

/** Complete concatenated Markdown of every docs page for /llms-full.txt. */
export const llmsFullTxt = (origin: string) => {
  const sections = COMPILED.map((doc) => {
    const desc = doc.description === "" ? "" : `> ${doc.description}\n\n`

    return `---\nurl: ${origin}${doc.path}\ngroup: ${doc.group}\n---\n\n${desc}${doc.markdown}`
  })

  const text = `# OpenBelt Documentation\n\n> Complete documentation for OpenBelt (${origin}/docs).\n\n${sections.join("\n\n")}\n`
  const bytes = new TextEncoder().encode(text)
  const hash = createHash("sha256").update(bytes).digest("hex")

  return { bytes, hash }
}

/** Canonical 308 targets for /docs/, /docs/index, /docs/<slug>.md, and /docs/<slug>.html. */
export const docCanonicalRedirect = (path: string): string | null => {
  if (
    path === "/docs/" ||
    path === "/docs/index" ||
    path === "/docs/index.html" ||
    path === "/docs/index.md"
  )
    return "/docs"

  const match = /^\/docs\/([a-z0-9-]+)(?:\.md|\.html|\/)$/.exec(path)

  if (match === null) return null

  const slug = match[1] ?? ""

  if (!SLUGS.has(slug)) return null

  return slug === "index" ? "/docs" : `/docs/${slug}`
}

const sidebarHtml = (currentPath: string) =>
  DOC_GROUPS.flatMap((group) => {
    const items = COMPILED.flatMap((doc) => {
      if (doc.group !== group) return []

      const current = doc.path === currentPath ? ' aria-current="page"' : ""

      return [`<li><a href="${doc.path}"${current}>${escapeHtml(doc.title)}</a></li>`]
    }).join("")

    if (items === "") return []

    return [
      `<div class="docs-group"><p class="docs-group-title">${escapeHtml(group)}</p><ul>${items}</ul></div>`,
    ]
  }).join("")

const pagerHtml = (index: number) => {
  const prev = index > 0 ? COMPILED[index - 1] : undefined
  const next = index < COMPILED.length - 1 ? COMPILED[index + 1] : undefined

  if (prev === undefined && next === undefined) return ""

  const prevLink =
    prev === undefined
      ? "<span></span>"
      : `<a class="docs-pager-link docs-pager-prev" href="${prev.path}"><span class="docs-pager-dir">Previous</span><span class="docs-pager-title"><span class="docs-pager-arrow" aria-hidden="true">←</span>${escapeHtml(prev.title)}</span></a>`

  const nextLink =
    next === undefined
      ? "<span></span>"
      : `<a class="docs-pager-link docs-pager-next" href="${next.path}"><span class="docs-pager-dir">Next</span><span class="docs-pager-title">${escapeHtml(next.title)}<span class="docs-pager-arrow" aria-hidden="true">→</span></span></a>`

  return `<nav class="docs-pager" aria-label="Pagination">${prevLink}${nextLink}</nav>`
}

const tocHtml = (toc: ReadonlyArray<TocItem>) => {
  if (toc.length < 2) return ""

  const items = toc
    .map((item) => `<li><a href="#${escapeHtml(item.id)}">${escapeHtml(item.text)}</a></li>`)
    .join("")

  return `<aside class="docs-toc" aria-label="On this page"><p class="docs-group-title">On this page</p><ul>${items}</ul></aside>`
}

const versionedPath = (file: string, versionOf: (path: string) => string | null) => {
  const version = versionOf(file)

  return version === null ? `/${file}` : `/${file}?v=${version}`
}

const DOC_PAGE_TITLES = new Map<string, string>([
  ["index", "OpenBelt Documentation · Open-source MCP platform"],
  ["quickstart", "Quickstart: Build Your First MCP App · OpenBelt Docs"],
  ["examples", "Example OpenBelt MCP Apps & Code · OpenBelt Docs"],
  ["mcp", "Connect Claude Code & Cursor via MCP · OpenBelt Docs"],
  ["cli", "OpenBelt CLI: Install, Auth & Deploy · OpenBelt Docs"],
  ["apps", "Build & Host MCP Apps (openbelt.json) · OpenBelt Docs"],
  ["sdk", "Browser SDK (/sdk.js) for Data & Realtime · OpenBelt Docs"],
  ["functions", "Server Functions, Webhooks & Schedules · OpenBelt Docs"],
  ["ai", "Built-In AI Streaming & Structured JSON · OpenBelt Docs"],
  ["rules", "Declarative Collection Access Rules · OpenBelt Docs"],
  ["viewers", "Sign-In, Auth Modes & db.me() Identity · OpenBelt Docs"],
  ["debugging", "Debug & Check MCP Apps (check_app, Logs) · OpenBelt Docs"],
  ["code", "Code Execution (execute MCP Tool) · OpenBelt Docs"],
  ["connections", "MCP Gateway & External API Connections · OpenBelt Docs"],
  ["people", "Workspace People, Roles, Groups & SCIM · OpenBelt Docs"],
  ["workspace", "Workspace Automation via MCP & CLI · OpenBelt Docs"],
  ["running", "Self-Host OpenBelt with Docker or Linux · OpenBelt Docs"],
  ["tailnet", "Run OpenBelt on Your Tailscale Tailnet · OpenBelt Docs"],
  ["feature-flags", "Feature Flags & Capability Gates · OpenBelt Docs"],
  ["architecture", "Architecture: Durable Objects & SQLite · OpenBelt Docs"],
])

const GONE_DOC_PATHS = new Set(["/docs/qa", "/docs/qa.md"])

/** Previously public/indexed docs URLs that were removed and should answer 410 Gone. */
export const isGoneDocPath = (path: string) => GONE_DOC_PATHS.has(path)

/** Render one public docs page as full HTML with canonical, Open Graph, TechArticle JSON-LD, search and TOC. */
export const docPage = (
  path: string,
  origin: string,
  versionOf: (file: string) => string | null,
  analytics: string,
) => {
  const doc = BY_PATH.get(path)

  if (doc === undefined) return null

  const pageTitle = DOC_PAGE_TITLES.get(doc.slug) ?? `${doc.title} · OpenBelt Docs`

  const canonical = `${origin}${doc.path}`
  const faviconHref = `/brand/logo/favicon.svg?v=${versionOf("brand/logo/favicon.svg") ?? FAVICON_VERSION}`
  const openbeltCss = versionedPath("brand/css/openbelt.css", versionOf)
  const styleCss = versionedPath("style.css", versionOf)
  const docsJs = versionedPath("docs.js", versionOf)
  const spriteSvg = versionedPath("brand/icons/sprite.svg", versionOf)
  const copyButton = `<button type="button" class="docs-copy-md" id="docs-copy-md" aria-label="Copy as markdown"><svg class="icon icon-copy" aria-hidden="true"><use href="${escapeHtml(spriteSvg)}#copy" /></svg><svg class="icon icon-check" aria-hidden="true"><use href="${escapeHtml(spriteSvg)}#check" /></svg><span class="docs-copy-label">Copy as markdown</span></button>`
  const themeButton = `<button type="button" class="docs-theme-toggle" id="docs-theme-toggle" aria-label="Toggle theme" title="Toggle theme"><svg class="icon icon-sun" aria-hidden="true"><use href="${escapeHtml(spriteSvg)}#sun" /></svg><svg class="icon icon-moon" aria-hidden="true"><use href="${escapeHtml(spriteSvg)}#moon" /></svg></button>`

  const articleHtml = /<h1\b[^>]*>[\s\S]*?<\/h1>/.test(doc.html)
    ? doc.html.replace(
        /(<h1\b[^>]*>[\s\S]*?<\/h1>)/,
        `<div class="docs-title-row">$1${copyButton}</div>`,
      )
    : `<div class="docs-title-row"><h1>${escapeHtml(doc.title)}</h1>${copyButton}</div>${doc.html}`

  const breadcrumbs =
    doc.slug === "index"
      ? [
          { "@type": "ListItem", position: 1, name: "OpenBelt", item: `${origin}/` },
          { "@type": "ListItem", position: 2, name: "Docs", item: `${origin}/docs` },
        ]
      : [
          { "@type": "ListItem", position: 1, name: "OpenBelt", item: `${origin}/` },
          { "@type": "ListItem", position: 2, name: "Docs", item: `${origin}/docs` },
          { "@type": "ListItem", position: 3, name: doc.title, item: canonical },
        ]

  const publisher = {
    "@type": "Organization",
    "@id": `${origin}/#publisher`,
    name: "OpenBelt",
    url: `${origin}/`,
    logo: {
      "@type": "ImageObject",
      url: `${origin}/brand/logo/png/apple-touch-icon.png`,
    },
  }

  const jsonLd = JSON.stringify({
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "TechArticle",
        headline: doc.title,
        description: doc.metaDescription,
        url: canonical,
        image: `${origin}/brand/logo/social/og.png`,
        dateModified: doc.dateModified,
        author: publisher,
        isPartOf: { "@type": "WebSite", name: "OpenBelt", url: `${origin}/` },
        publisher,
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: breadcrumbs,
      },
    ],
  }).replaceAll("<", "\\u003c")

  const toc = tocHtml(doc.toc)
  const shellClass = toc === "" ? "docs-shell" : "docs-shell docs-shell-has-toc"

  const html = `<!doctype html>
<html lang="en" data-theme="system">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="dark light" />
    <script>(()=>{try{const t=localStorage.getItem("openbelt-docs-theme");if(t==="dark"||t==="light")document.documentElement.dataset.theme=t}catch{}})()</script>
    <title>${escapeHtml(pageTitle)}</title>
    <meta name="description" content="${escapeHtml(doc.metaDescription)}" />
    <link rel="canonical" href="${escapeHtml(canonical)}" />
    <meta property="og:title" content="${escapeHtml(pageTitle)}" />
    <meta property="og:description" content="${escapeHtml(doc.metaDescription)}" />
    <meta property="og:type" content="article" />
    <meta property="og:site_name" content="OpenBelt" />
    <meta property="og:url" content="${escapeHtml(canonical)}" />
    <meta property="og:image" content="${escapeHtml(`${origin}/brand/logo/social/og.png`)}" />
    <meta property="og:image:type" content="image/png" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta property="og:image:alt" content="OpenBelt: Any agent. Your tools." />
    <meta name="twitter:card" content="summary_large_image" />
    <link rel="icon" href="${escapeHtml(faviconHref)}" type="image/svg+xml" />
    <link rel="apple-touch-icon" href="/brand/logo/png/apple-touch-icon.png" />
    <link rel="stylesheet" href="${escapeHtml(openbeltCss)}" />
    <link rel="stylesheet" href="${escapeHtml(styleCss)}" />
    <link rel="preload" as="font" type="font/woff2" crossorigin href="/brand/fonts/inter.woff2" />
    <link rel="alternate" type="text/markdown" href="${escapeHtml(doc.path)}" title="Markdown" />
    <script type="speculationrules">{"prefetch":[{"source":"document","where":{"href_matches":"/docs/*"},"eagerness":"moderate"}]}</script>
    <script type="application/ld+json">${jsonLd}</script>
  </head>
  <body>
    <header class="nav">
      <div class="nav-brand">
        <a class="logo" href="/" aria-label="OpenBelt"></a><span class="badge">Beta</span>
      </div>
      <nav aria-label="Main">
        <a class="wide" href="/docs" aria-current="page">Docs</a>
        <a class="wide" href="https://github.com/janedogco/openbelt">GitHub</a>
        ${themeButton}
        <a rel="nofollow" href="/signin">Sign in</a>
        <a class="nav-cta" rel="nofollow" href="/start">Start building</a>
      </nav>
    </header>
    <main class="${shellClass}">
      <aside class="docs-sidebar" aria-label="Documentation">
        <div class="docs-search">
          <input
            type="search"
            id="docs-search"
            placeholder="Search docs"
            aria-label="Search documentation"
            autocomplete="off"
          />
          <kbd class="docs-search-kbd" aria-hidden="true">/</kbd>
          <div class="docs-search-results" id="docs-search-results" hidden></div>
        </div>
        <details class="docs-mobile-nav">
          <summary>Documentation menu</summary>
          <nav aria-label="Documentation pages">${sidebarHtml(doc.path)}</nav>
        </details>
        <nav class="docs-desktop-nav" aria-label="Documentation pages">${sidebarHtml(doc.path)}</nav>
      </aside>
      <article class="docs-prose">
        ${articleHtml}
        ${pagerHtml(doc.index)}
      </article>
      ${toc}
    </main>
    <footer class="foot">
      <div class="foot-inner">
        <div class="foot-brand">
          <a class="logo" href="/" aria-label="OpenBelt"></a>
          <span class="muted">Your personal workspace for apps and agents.</span>
        </div>
        <nav aria-label="Product">
          <p class="foot-heading">Product</p>
          <ul>
            <li><a href="/docs">Docs</a></li>
            <li><a href="/#connections">Connections</a></li>
            <li><a href="/#built-in">Built in</a></li>
            <li><a href="/pricing">Pricing</a></li>
            <li><a href="/#faq">Questions</a></li>
            <li><a href="https://github.com/janedogco/openbelt">GitHub</a></li>
          </ul>
        </nav>
        <nav aria-label="For agents">
          <p class="foot-heading">For agents</p>
          <ul>
            <li><a href="/start.md" type="text/markdown">start.md</a></li>
            <li><a href="/auth.md" type="text/markdown">auth.md</a></li>
            <li><a href="/llms.txt" type="text/plain">llms.txt</a></li>
            <li><a href="/llms-full.txt" type="text/plain">llms-full.txt</a></li>
          </ul>
        </nav>
        <nav aria-label="Account">
          <p class="foot-heading">Account</p>
          <ul>
            <li><a rel="nofollow" href="/start">Start building</a></li>
            <li><a rel="nofollow" href="/signin">Sign in</a></li>
            <li><a href="/privacy">Privacy</a></li>
            <li><a href="/terms">Terms</a></li>
          </ul>
        </nav>
      </div>
    </footer>
    <script src="${escapeHtml(docsJs)}" defer></script>
    ${analytics}</body>
</html>
`

  const bytes = new TextEncoder().encode(html)
  const hash = createHash("sha256").update(bytes).digest("hex")

  return { bytes, hash }
}

/** Branded 404/410 HTML page for openbelt.com with navigation back to /docs and /. */
export const notFoundPage = (
  path: string,
  versionOf: (file: string) => string | null,
  analytics: string,
  status: 404 | 410 = 404,
) => {
  const faviconHref = `/brand/logo/favicon.svg?v=${versionOf("brand/logo/favicon.svg") ?? FAVICON_VERSION}`
  const openbeltCss = versionedPath("brand/css/openbelt.css", versionOf)
  const styleCss = versionedPath("style.css", versionOf)
  const heading = status === 410 ? "Page removed" : "Page not found"
  const title = status === 410 ? "Page removed · OpenBelt" : "Page not found · OpenBelt"

  return `<!doctype html>
<html lang="en" data-theme="system">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="dark light" />
    <meta name="robots" content="noindex, nofollow" />
    <title>${title}</title>
    <link rel="icon" href="${escapeHtml(faviconHref)}" type="image/svg+xml" />
    <link rel="apple-touch-icon" href="/brand/logo/png/apple-touch-icon.png" />
    <link rel="stylesheet" href="${escapeHtml(openbeltCss)}" />
    <link rel="stylesheet" href="${escapeHtml(styleCss)}" />
    <link rel="preload" as="font" type="font/woff2" crossorigin href="/brand/fonts/inter.woff2" />
  </head>
  <body>
    <header class="nav">
      <div class="nav-brand">
        <a class="logo" href="/" aria-label="OpenBelt"></a><span class="badge">Beta</span>
      </div>
      <nav aria-label="Main">
        <a class="wide" href="/docs">Docs</a>
        <a class="wide" href="https://github.com/janedogco/openbelt">GitHub</a>
        <a rel="nofollow" href="/signin">Sign in</a>
        <a class="nav-cta" rel="nofollow" href="/start">Start building</a>
      </nav>
    </header>
    <main class="not-found">
      <p class="not-found-code">${status} · <code>${escapeHtml(path)}</code></p>
      <h1>${heading}</h1>
      <div class="row-actions">
        <a class="pill pill-solid" href="/docs">Browse docs</a>
        <a class="pill pill-soft" href="/">Go home</a>
      </div>
    </main>
    <footer class="foot">
      <div class="foot-inner">
        <div class="foot-brand">
          <a class="logo" href="/" aria-label="OpenBelt"></a>
          <span class="muted">Your personal workspace for apps and agents.</span>
        </div>
        <nav aria-label="Product">
          <p class="foot-heading">Product</p>
          <ul>
            <li><a href="/docs">Docs</a></li>
            <li><a href="/#connections">Connections</a></li>
            <li><a href="/#built-in">Built in</a></li>
            <li><a href="/pricing">Pricing</a></li>
            <li><a href="/#faq">Questions</a></li>
            <li><a href="https://github.com/janedogco/openbelt">GitHub</a></li>
          </ul>
        </nav>
        <nav aria-label="For agents">
          <p class="foot-heading">For agents</p>
          <ul>
            <li><a href="/start.md" type="text/markdown">start.md</a></li>
            <li><a href="/auth.md" type="text/markdown">auth.md</a></li>
            <li><a href="/llms.txt" type="text/plain">llms.txt</a></li>
            <li><a href="/llms-full.txt" type="text/plain">llms-full.txt</a></li>
          </ul>
        </nav>
        <nav aria-label="Account">
          <p class="foot-heading">Account</p>
          <ul>
            <li><a rel="nofollow" href="/start">Start building</a></li>
            <li><a rel="nofollow" href="/signin">Sign in</a></li>
            <li><a href="/privacy">Privacy</a></li>
            <li><a href="/terms">Terms</a></li>
          </ul>
        </nav>
      </div>
    </footer>
    ${analytics}</body>
</html>
`
}
