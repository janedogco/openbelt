---
title: CLI
description: Install the openbelt CLI, sign in once, configure your agents, and run workspace operations from a terminal or script.
group: Start here
order: 5
---

# CLI

`openbelt` is a single ~2 MB binary that does two things: it signs you in once and configures OpenBelt in your local AI agents, and it exposes every MCP tool in your workspace as a terminal command.

```sh
curl -fsSL https://openbelt.com/install | sh
openbelt search expense claims
openbelt fn run expenses.file '{"amount": 42, "what": "lunch"}' --key lunch-1108
openbelt data list expenses/claims --limit 50 | jq '.docs[].data'
openbelt app deploy ./standup
```

## Install and update

Install `openbelt` from `openbelt.com` (or directly from your workspace's host to pin to that workspace). At sign-in, someone new gets a workspace named for their email, and someone in several workspaces picks one:

```sh
# Install and sign in
curl -fsSL https://openbelt.com/install | sh

# Or pin directly to one workspace
curl -fsSL https://acme.openbelt.app/install | sh
```

The installer downloads the binary matching your platform to `~/.local/bin` (override with `OPENBELT_INSTALL_DIR` or `XDG_BIN_HOME`), verifies its SHA-256 checksum, and runs `openbelt install`.

- **Pass flags to `openbelt install`:** Append `sh -s --` followed by flags such as `-y`, `-a codex`, or `--token <token>`. Use `curl -fsSL https://openbelt.com/install | sh -s -- --dry-run` to download and verify the binary without installing it.
- **Windows:** Download the binary from `https://openbelt.com/_cli/openbelt-x86_64-pc-windows-gnu.exe`.
- **Updates:** Run `openbelt update` to replace the binary with your signed-in workspace's current build (verified by SHA-256), `openbelt update --check` to check without replacing, or `openbelt --version` to print your 12-character build hash. Interactive terminals check for updates once a day unless `CI` or `OPENBELT_NO_UPDATE_CHECK=1` is set.

## Sign in and configure agents

`openbelt install [workspace url]` signs you in via OAuth device authorization (RFC 8628) and adds OpenBelt to the local agents it detects: Claude Code, Codex, OpenCode, Cursor, VS Code, Claude Desktop, Windsurf, Gemini CLI, Zed, Amp, Antigravity, Cline, GitHub Copilot CLI, and pi.

Each configured agent starts `openbelt mcp`, which bridges MCP traffic using your CLI login so no token is ever written into an agent's config file. Existing config comments, formatting, symlinks, and custom keys are preserved, and an unrelated server named `openbelt` is left untouched.

- **Browser and headless sign-in:** `openbelt login [workspace url]` (and `install`) prints a link and a short code such as `BCDF-GHJK` and opens your browser. Over SSH or with `--no-open`, open the link on another device (or visit `<workspace>/_oauth/device` and enter the code). The CLI waits up to 10 minutes for approval.
- **Agent-driven non-interactive sign-in:** `openbelt install -y` (or running without a TTY) prints the verification code and exits immediately, saving the pending request in `pending.json`. Run `openbelt login --wait` to wait for approval and complete agent setup.
- **API token sign-in:** Pass `--token <token>` (created at `<workspace>/agents`) to `install` or `login` to skip browser OAuth.
- **Selecting agents:** Run `openbelt install` again anytime to add more agents, or pass `-a codex cursor`, `-a '*'` / `--all-agents`, or `-a none` (prints the MCP entry without modifying files).

## Core commands

Commands and `--help` output are loaded dynamically from your workspace's MCP tool schemas, so your available commands match your current role. Run `openbelt` alone to list all commands, or `openbelt <command> --help` for any command's flags.

### Setup and account

| Command                            | Purpose                                                                                            |
| ---------------------------------- | -------------------------------------------------------------------------------------------------- |
| `openbelt install [workspace url]` | Sign in and configure OpenBelt in your local agents.                                               |
| `openbelt login [workspace url]`   | Sign in again, finish `install -y` (`--wait`), or sign in with `--token`.                          |
| `openbelt logout`                  | Sign out, revoke OAuth tokens, and clear the cached command list.                                  |
| `openbelt open [app]`              | Open your workspace (or one app) in your browser (`--no-open` prints the URL only).                |
| `openbelt status [--json]`         | Show workspace, signed-in user, CLI version, configured agents, and `PATH` status (works offline). |
| `openbelt update [--check]`        | Update the binary to match your workspace's build.                                                 |
| `openbelt uninstall`               | Sign out, remove OpenBelt from every configured agent, and delete local files and binary.          |
| `openbelt call <tool> [json]`      | Invoke any MCP tool directly by name (such as `execute`, see [Code](./code.md)).                   |

### Workspace operations

| Group                    | Common commands                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Discovery**            | `openbelt search <query>`, `openbelt docs [page] [section]`, `openbelt skills [uri]`, `openbelt whoami`                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| **Starters**             | `openbelt starter list`, `openbelt starter add <starter> [--app <name>]`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| **Apps**                 | `openbelt app list`, `openbelt app info <app>`, `openbelt app deploy [dir]`, `openbelt app pull <app> [dir]`, `openbelt app diff <app> <from> [to]`, `openbelt app promote <apps> <env>`, `openbelt app reset <env>`, `openbelt app side-effects <env>`, `openbelt app check <app>`, `openbelt app picture <app>`, `openbelt app secret <app> <name>`, `openbelt app logs <app>`, `openbelt app remix <app>`, `openbelt app delete <app> --confirm <app> [--permanent]`, `openbelt app restore <app> [--as <name>]`, `openbelt app purge <app> --confirm <app>`, `openbelt app trash` |
| **Data**                 | `openbelt data list <app>/<collection> [--all]`, `openbelt data add <app>/<collection> <json>`, `openbelt data update <app>/<collection> [id] <json>`, `openbelt data delete <app>/<collection> [id]`, `openbelt data changes <app>/<collection> [--wait <sec> \| --follow]`                                                                                                                                                                                                                                                                                                          |
| **Files**                | `openbelt file upload-url <app> [--count <n>]`, `openbelt file from-url <app> <url>`, `openbelt file delete <app> <id>`                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| **Functions**            | `openbelt fn run <app>.<function> [input]`, `openbelt fn runs <app> [function]`, `openbelt fn webhook-secret <app>.<function>`, `openbelt fn webhook-test <app>.<function> <body>`                                                                                                                                                                                                                                                                                                                                                                                                    |
| **Connections & tokens** | `openbelt connection list [search]`, `openbelt connection info <name>`, `openbelt connection call <name>.<tool> [args]`, `openbelt token list`, `openbelt token create`, `openbelt token revoke <id>`                                                                                                                                                                                                                                                                                                                                                                                 |
| **Studio**               | `openbelt studio list [--archived]`, `openbelt studio info <app>`, `openbelt studio build <prompt...> [--app <name>]`, `openbelt studio say <app> <text...> [--busy steer\|queue]`, `openbelt studio stop <app>`, `openbelt studio save <app>`, `openbelt studio discard <app>`, `openbelt studio archive <app>`, `openbelt studio restore <app>`, `openbelt studio delete <app>`                                                                                                                                                                                                     |
| **Feedback**             | `openbelt feedback <category> <summary...>` (`bug`, `not_possible`, `confusing`, or `other`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

> [!NOTE]
> Personal connection settings and tokens are the default. Workspace admins can pass `--workspace` on commands that support both scopes (such as `openbelt token list --workspace` or `openbelt connection access --workspace`). `--workspace` requires admin permissions and never falls back to personal settings. Admin-only commands such as `people invite` and `connection add` need no scope flag.

## Arguments and output

- **Compound positional arguments:** `<app>/<collection>` and `<app>.<function>` pass both names in one word. All other parameters are flags derived from the tool schema (`--kebab-case`, `--snake_case`, and `--camelCase` all match; `--no-<flag>` sets a boolean to `false`).
- **JSON, files, and stdin:** Pass values as plain strings, numbers, inline JSON (`'{"a": 1}'`), `@file.json`, or `-` for stdin.
- **Batch writes and paging:** Pass a JSON array to `data add` or an array of `{ "id", "data" }` objects to `data update` (up to 500 documents, atomic). Combine `data list --all` with `jq` to transform an entire collection in one pipeline:
  ```sh
  openbelt data list shop/orders --all \
    | jq '[.docs[] | select(.data.status == "open") | {id, data: {status: "late"}}]' \
    | openbelt data update shop/orders
  ```
- **Streaming collection changes:** `openbelt data changes board/tasks --follow` prints each change as one JSON line as it arrives (from now, or from `--since <cursor>`), ready for a shell loop. Without `--follow`, `--wait <seconds>` holds one call until a change arrives.
- **Output format:** Results render as readable YAML-like text in a terminal, and as JSON when piped or when `--json` is set. Returned images (such as `app check --screenshot` or app pictures) are saved to a temporary file or to `--output <path>`, with the file path printed in the result.
- **Agent attribution:** Pass `--agent <name>` on any command (or set `OPENBELT_AGENT`, which `openbelt mcp` also reads) to tag writes with `agent: "<name>"` so multiple agents sharing one login stay distinct (1 to 40 lowercase letters, digits, `.`, `_`, or `-`).
- **Outside a managed workspace:** Standalone deployments follow symlinks, including links outside the app folder. Review their targets before deploying. `openbelt app deploy <folder>` uploads every file in the folder except dotfiles and `node_modules` (pre-uploading large non-control assets directly as binary blobs via `/_deploy/<app>/blobs/<sha256>` so unchanged assets are skipped and deploys avoid base64 overhead), naming the app after the folder unless `--app` is given. `openbelt app pull <app> [dir]` writes an app's files to disk.

### Local app folders

Run `openbelt whoami` to check your signed-in workspace. Choose a directory for that workspace. You can name it anything.

```sh
openbelt init ~/OpenBelt/team
cd ~/OpenBelt/team
openbelt app pull invoices       # existing app → apps/invoices/
mkdir apps/notes                 # new app
echo '<h1>Notes</h1>' > apps/notes/index.html
openbelt app deploy apps/notes   # creates a preview and prints its URL
openbelt watch                   # leave running while editing
```

From a second terminal in the same workspace, review the preview before publishing.

```sh
openbelt app status --json
openbelt app publish notes
openbelt app detach invoices     # moves the checkout aside locally, keeps the hosted app
```

- **One workspace per directory.** Init creates `apps/`, minimal agent instructions and a Git exclusion for `.openbelt/`. The server address and workspace ID live in `.openbelt/config.json`. Credentials stay in the CLI's sign-in store. Sign in to the matching workspace before using its checkout commands.
- **One app per direct child of `apps/`.** Use the exact slug, 1–40 lowercase letters or digits with single dashes. Avoid Windows device names like `con` and `aux`. Include a root `index.html`. Nested pages are fine. Nested checkouts, nested `openbelt.json` and symlinks are refused. Keep private files out of the app. Dotfiles and `node_modules` are skipped.
- **Preview by default.** Watch groups saves after a quiet interval. It skips unbound folders present at startup. Use `openbelt app deploy apps/<slug>` to create one explicitly. New folders added while watching in preview mode create previews once valid. `watch --once` processes edits to checked-out apps once. `app publish` requires clean local files and promotes the recorded preview. A preview can contain incomplete work between saves.
- **Other modes.** `openbelt init <dir> --mode manual` disables watching. Explicit deploys go live. With `--mode live`, edits to tracked apps also go live automatically, including intermediate saves. Both modes require explicit creation. Choose preview for shared work.
- **Local state.** Each app's `.openbelt/metadata.json` records its binding, app ID, versions and source checksum. Keep it out of Git and out of copies. To fork, copy only source into a new slug and deploy it. Renaming a folder never renames the hosted app. Removing one never deletes the hosted app.
- **Refresh explicitly.** Status reports local changes since checkout or deploy. A pull replaces a clean checkout with a complete live snapshot and saves the previous directory under the workspace's `.openbelt/`. Unchanged pulls do nothing. For conflicts or an outstanding draft, detach to keep a local backup, pull, then reapply the changes you want. Pull and deploy in a managed workspace take no path or flag overrides. Existing standalone app directories outside the workspace still support the original commands.

### Exit codes

| Code | Meaning                                                                  |
| ---- | ------------------------------------------------------------------------ |
| `0`  | Command succeeded.                                                       |
| `1`  | OpenBelt refused the request (stderr explains why and what to run next). |
| `2`  | Invalid CLI usage or unknown flag (stderr lists valid flags).            |

## Where credentials are stored

Your active login is stored in `~/.config/openbelt/credentials.json` (or `$XDG_CONFIG_HOME/openbelt/credentials.json`) with permissions restricted to your user account. It holds either your API token or OAuth tokens that refresh automatically.

- Pending non-interactive logins (`openbelt install -y`) live in `pending.json` next to `credentials.json` until `openbelt login --wait` finishes.
- Cached workspace command metadata lives in `~/.cache/openbelt/tools.json` (or `$XDG_CACHE_HOME/openbelt/tools.json`) so `--help` and `status` work offline.
- Run `openbelt logout` to revoke OAuth tokens and clear cached commands, or `openbelt uninstall` to remove all OpenBelt agent configs, local files, and the binary.

To build the CLI binary from source, run `cargo build --release --manifest-path apps/cli/Cargo.toml` in the [OpenBelt repository](https://github.com/janedogco/openbelt).
