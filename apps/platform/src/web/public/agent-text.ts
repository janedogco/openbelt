// What OpenBelt tells an AI agent that isn't in yet: /auth.md (on a workspace host or the base host), /start.md,
// the 401 instructions for an unauthenticated MCP call, and a plain self-contained 404/410 page when marketing pages aren't mounted.
import firstToolMd from "../../../../../docs/start.md" with { type: "text" }
import { DEVICE_GRANT } from "../../auth/oauth.ts"
import { allSections } from "../../objects/mcp/docs.ts"
import { FAVICON_URL } from "../ui/favicon.ts"
import { html, renderHtml } from "../ui/html.ts"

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
  oauthDevicesEnabled = true,
  downloadsEnabled = true,
) => `# OpenBelt: the workspace ${workspace}, for an AI agent

${onOpenBelt(workspaceOrigin, workspace)}

Add the MCP server \`${workspaceOrigin}/mcp\` (Streamable HTTP, no headers). Your client gets a 401 that
points it at OAuth and opens a browser page: tell the person you're helping to sign in there and click Continue.
Then every tool works, as them, in ${workspace}.

${clients(`${workspaceOrigin}/mcp`)}${downloadsEnabled ? `\n- The CLI: \`curl -fsSL ${workspaceOrigin}/install | sh\` (it signs in and adds OpenBelt to the agents it finds)` : ""}

A client that can't sign in sends \`Authorization: Bearer <token>\` instead, with a token the person you're helping
makes at ${workspaceOrigin}/agents.
${oauthDevicesEnabled ? deviceSection(workspaceOrigin) : ""}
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

Tell the person: "Open <verification_uri_complete>, check it shows <user_code>, then sign in and click Continue on each page.
If one lists workspaces, pick one first."
Then call ${origin}/mcp (Streamable HTTP, JSON-RPC over POST) with \`Authorization: Bearer <access_token>\`; when it
expires, POST ${origin}/_oauth/token with grant_type=refresh_token, refresh_token and client_id.
`

/** What an agent with no credential is told to tell the person it works for (an MCP client with OAuth starts it by itself). */
export const tellYourHuman = (
  origin: string,
  where: string,
  mcpPath: "/mcp" | "/mcp/directory" = "/mcp",
  oauthDevicesEnabled = true,
) =>
  `OpenBelt needs the person you work for to sign in before you can use ${where}. Tell them: "To connect me to OpenBelt, a browser page will open (in Claude Code: run /mcp, pick openbelt, then Authenticate). Sign in there and click Continue; then come back here." An MCP client with OAuth starts this by itself (${origin}/.well-known/oauth-protected-resource${mcpPath}).${oauthDevicesEnabled ? ` No browser or OAuth client? Sign in with a device code: ${deviceSteps(origin, mcpPath)}.` : ""} How to get in, for an agent: ${origin}/auth.md`

/** The base host's /auth.md (under email sign-in): one MCP address for every workspace; with trials on, a trial workspace as well. */
export const authMd = (
  origin: string,
  trials: boolean,
  oauthDevicesEnabled = true,
  downloadsEnabled = true,
) => `# OpenBelt, for an AI agent

${onOpenBelt(origin, null)}

OpenBelt hosts web apps (static files plus a data and realtime SDK) for a workspace; agents build
them over MCP. Everything lives in a **workspace**: its apps, data, people and connections.
${trials ? "There are two ways in; pick by whether the person you're helping is at the keyboard now.\n\n## A. They're here (your MCP client does OAuth)\n" : ""}
Add the MCP server \`${origin}/mcp\` (Streamable HTTP, no headers). Your client gets a 401 that
points it at OAuth and opens a browser page. Tell the person you're helping: "An OpenBelt page opens: sign in with
your email (a code is mailed to you) and click Continue on each page. If one lists workspaces, pick yours or name
a new one first."
Then every tool works, as them, in one workspace. Someone in exactly one workspace gets that one, and someone in
none, with none to join, gets a new one named for their email (ada@acme.com: \`acme\`; ada.lovelace@gmail.com:
\`ada-lovelace\`), both without being asked. Anyone else picks on the page, as does someone already signed in
in that browser. \`whoami\` says which workspace it is.

${clients(`${origin}/mcp`)}${downloadsEnabled ? `\n- The CLI: \`curl -fsSL ${origin}/install | sh\` (it signs in and adds OpenBelt to the agents it finds)` : ""}

If your client can't add an MCP server by itself, give the person you're helping the steps for it
above and wait. They can also start in the browser: ${origin}/start.
${oauthDevicesEnabled ? deviceSection(origin) : ""}${trials ? trialSection(origin) : ""}
Start with the \`docs\` tool; \`deploy_app\` publishes an app and returns its URL. An app's pages are for
people signed in, and a token doesn't open them in a browser: to see one as a person does (and test it with
two people), use the \`check_app\` tool, a real browser with test people signed in.
`

/** The base host's /start.md: what an agent a person sent here from the home page's Copy prompt does first. Every section of
 * docs/start.md (the docs tool's start page), so a connected agent asked for a first tool does the same, with how to connect
 * after the pick. `providers`: the sign-in page offers Continue with each (oidc.ts), so the person needn't wait for a code. */
export const startMd = (
  origin: string,
  providers: ReadonlyArray<string>,
  downloadsEnabled = true,
) => {
  const [title = "", ...rest] = allSections(firstToolMd)
  const said = title.split("\n").slice(1).join("\n").trim()

  const signIn =
    providers.length > 0
      ? `click Continue, then ${providers.map((name) => `Continue with ${name}`).join(" or ")} (or sign in with your email)`
      : "click Continue, then sign in with your email (a code is mailed to you)"

  if (!rest.some((s) => s.startsWith("## Offer a pick\n")))
    throw new Error(
      'agent-text.ts: docs/start.md has no "## Offer a pick" for /start.md to connect after',
    )

  const connect = downloadsEnabled
    ? `## Connect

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
    : `## Connect

Skip this if the \`docs\` tool works.

Add the MCP server \`${origin}/mcp\` (Streamable HTTP, OAuth). Tell the person: "A page opens; ${signIn}."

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

/** Self-contained 404/410 HTML page for base hosts without hosted marketing pages. */
export const plainNotFound = (path: string, status: 404 | 410 = 404): string => {
  const heading = status === 410 ? "Page removed" : "Page not found"

  return renderHtml(
    html`<!doctype html>
      <html lang="en">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <meta name="color-scheme" content="dark light" />
          <meta name="robots" content="noindex, nofollow" />
          <title>${heading} · OpenBelt</title>
          <link rel="icon" href="${FAVICON_URL}" type="image/svg+xml" />
          <style>
            body {
              font-family: system-ui, sans-serif;
              margin: 4rem auto;
              max-width: 32rem;
              padding: 0 1.25rem;
              line-height: 1.5;
            }
            a {
              color: inherit;
            }
          </style>
        </head>
        <body>
          <p>${status} · <code>${path}</code></p>
          <h1>${heading}</h1>
          <nav><a href="/start">Start</a> · <a href="/auth.md">For AI agents</a></nav>
        </body>
      </html>`,
  )
}
