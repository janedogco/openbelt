import type { AppFile } from "@openbelt/model"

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
