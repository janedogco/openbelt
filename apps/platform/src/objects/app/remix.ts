// A remix: a remix of an app someone can see, as an app of their own (WorkspaceDO.remix). It copies the live version's files, with
// openbelt.json's "public" taken out, and the documents its remixer may read; never a secret's value or a connection. The remix
// keeps where it came from (its panel's "Remixed from") and the app it came from keeps its remixes (its panel's "Remixes").
// Because a remix copies an app's code, making an app public looks for keys written into its files first (secretsIn).
import type { AppFile, WorkspaceId } from "@openbelt/model"

/**
 * About how much of a remix crosses from one app's object to the other in one call: its files' bytes, or its documents' data. A
 * remix of any size moves in calls of this size, a few at once, so neither object holds more than a few of them; the app's own
 * budgets (OPENBELT_VERSIONS_APP_MB, OPENBELT_DATA_APP_MB) are what limit it.
 */
export const REMIX_CHUNK = 8_000_000

/** How many chunks of a remix's files are under way at once (a lab: 4 was quickest of 1, 2 and 4, with 4 processes). */
export const REMIX_CALLS = 4

/** At most this many documents in one call, however small they are. */
export const REMIX_CHUNK_DOCS = 20_000

/** A file of the live version a remix names by its hash, its bytes copied in chunks before the remix's first deploy. */
export type RemixRef = { readonly path: string; readonly hash: string; readonly size: number }

/**
 * A chunk of a remix's documents, oldest first: a JSON array of [collection, id, data, author, authorName, updatedBy, created,
 * updated] each, `n` of them, the last of them at seq `last` in the app they came from.
 */
export type RemixDocs = { readonly rows: string; readonly n: number; readonly last: number }

/** How many of an app's newest remixes it keeps to list; it counts them all. */
export const REMIXES_KEPT = 200

/** How many of an app's newest remixes its panel asks about (whether each is still there and public). */
export const REMIXES_SHOWN = 30

/** `name` with `suffix`, cut so that both fit in `room` characters and no dash is left doubled or at the cut. */
export const fitted = (name: string, suffix: string, room: number) =>
  `${name.slice(0, Math.max(1, room - suffix.length)).replace(/-+$/, "")}${suffix}`

/**
 * The name a remix of `app` takes unless its remixer gives one: the app's name with -remix, in the `room` an app's name has in
 * the remixer's workspace (hosts.ts appNameRoom). A remix's own remix keeps the one suffix (potluck-remix, not
 * potluck-remix-remix), so a taken name counts up instead: potluck-remix-2.
 */
export const remixNameOf = (app: string, room: number) =>
  fitted(app.replace(/-remix(-\d+)?$/, ""), "-remix", room)

/**
 * What an app hands a remix of it (AppDO.remixSource): no bytes and no documents, which come after in chunks (AppDO.remixBlobs,
 * AppDO.remixDocs). openbelt.json comes whole, without its "public"; every other file by its hash.
 */
export type RemixSource = {
  readonly files: ReadonlyArray<AppFile>
  readonly refs: ReadonlyArray<RemixRef>
  /** How many documents of each collection its remixer may read: all of them come across. */
  readonly collections: ReadonlyArray<{ readonly collection: string; readonly docs: number }>
  readonly description: string | undefined
  /** Its functions' names, and the secrets they name: the remix needs its own value for each. */
  readonly functions: ReadonlyArray<string>
  readonly secrets: ReadonlyArray<string>
}

/** Where a remix came from, kept by the workspace that holds the remix. */
export type RemixedFrom = {
  readonly workspace: WorkspaceId
  /** The source's own id, so a remix that is deleted can tell it. */
  readonly id: string
  readonly app: string
  /** The owner's name, when they have one: never their email, which another workspace's people must not learn. */
  readonly by: string | null
  /** Its page when it was remixed: the public host's for another workspace's app, its frame for one of this workspace's. */
  readonly url: string
  readonly at: string
}

/** One remix of an app, kept by the app it came from. */
export type RemixRecord = {
  readonly id: string
  readonly workspace: WorkspaceId
  readonly workspaceName: string
  readonly app: string
  readonly by: string | null
  readonly at: string
}

/** A key written into a file: which file and line, what it looks like, and the line with the key's middle hidden. */
export type SecretFound = {
  readonly file: string
  readonly line: number
  readonly kind: string
  readonly excerpt: string
}

/** Key shapes that are a secret wherever they are written: each provider's own prefix and length. */
const KEYS: ReadonlyArray<readonly [kind: string, looks: RegExp]> = [
  ["an Anthropic key", /sk-ant-[A-Za-z0-9_-]{20,}/],
  ["an OpenAI key", /sk-(?:proj-)?[A-Za-z0-9_-]{32,}/],
  ["a Stripe key", /(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/],
  ["a Resend key", /re_[A-Za-z0-9]{8,}_[A-Za-z0-9]{16,}/],
  ["a GitHub token", /(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/],
  ["a Slack token", /xox[baprs]-[A-Za-z0-9-]{20,}/],
  ["an AWS access key", /AKIA[0-9A-Z]{16}/],
  ["a Google API key", /AIza[0-9A-Za-z_-]{35}/],
  ["a SendGrid key", /SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/],
  ["a private key", /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
]

/** A long literal given to a name that says it is a secret: `const apiKey = "…"`, `"token": "…"`, `Authorization: "Bearer …"`. */
const NAMED =
  /(?:api[_-]?key|secret|token|password|passwd|authorization|bearer)["']?\s*[:=]\s*["'`](?:Bearer\s+)?([A-Za-z0-9+/_.=-]{24,})["'`]/i

/** The most lines of one file looked at, and the most findings reported: a guard, not an audit. */
const LINES = 20_000

const FOUND = 10

const hidden = (line: string, secret: string) => {
  const shown =
    secret.length <= 12
      ? "•".repeat(secret.length)
      : `${secret.slice(0, 6)}${"•".repeat(12)}${secret.slice(-4)}`

  const at = line.indexOf(secret)
  const from = Math.max(0, at - 40)

  return `${from > 0 ? "…" : ""}${line.slice(from, at)}${shown}${line.slice(at + secret.length, at + secret.length + 20)}`.trim()
}

/**
 * Keys written into `files` (text files only): a provider's key shape anywhere, or a long literal given to a name like apiKey or
 * token. A value read from a secret (`secrets.NAME`, `{{NAME}}`) is not one. The first FOUND, in file order.
 */
export const secretsIn = (files: ReadonlyArray<AppFile>): ReadonlyArray<SecretFound> => {
  const found: Array<SecretFound> = []

  for (const file of files) {
    if (file.content === undefined) continue

    for (const [i, line] of file.content.split("\n").slice(0, LINES).entries()) {
      if (found.length >= FOUND) return found

      const known = KEYS.flatMap(([kind, looks]) => {
        const hit = looks.exec(line)

        return hit === null ? [] : [{ kind, secret: hit[0] }]
      })[0]

      const named = known === undefined ? NAMED.exec(line) : null
      const secret = known?.secret ?? named?.[1]

      if (secret === undefined) continue

      found.push({
        file: file.path,
        line: i + 1,
        kind: known?.kind ?? "a key",
        excerpt: hidden(line, secret),
      })
    }
  }

  return found
}

/** What the person is told to hand their agent to fix a finding: move the key to a secret. */
export const fixPrompt = (app: string, found: ReadonlyArray<SecretFound>) =>
  `In the OpenBelt app "${app}", ${found.length === 1 ? "a key is" : "keys are"} written in the code: ${found
    .map((f) => `${f.file} line ${f.line} (${f.kind})`)
    .join(
      ", ",
    )}. Move each one to a secret: name it in openbelt.json "secrets", write ctx.secrets.<NAME> in the function where the key was, deploy, then call set_secret and give me the link it returns, where I type the key myself. Then tell me to rotate the key, because it was in the code.`
