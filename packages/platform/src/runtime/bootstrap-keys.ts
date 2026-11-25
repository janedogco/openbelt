import { randomBytes } from "node:crypto"
import { chmodSync, existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { writePrivateAtomic } from "./private-file.ts"

export type BootstrappedKeys = {
  readonly secretsKey: string
  readonly adminToken: string
  readonly created: ReadonlyArray<{ readonly variable: string; readonly path: string }>
}

const VALID_SAVED_KEY = /^[\x21-\x7e]{32,}$/

const hasObjectFiles = (dir: string): boolean =>
  existsSync(dir) &&
  readdirSync(dir).some((file) => file.endsWith(".sqlite") && !file.startsWith("."))

const readSavedKey = (path: string, variable: string): string => {
  const value = readFileSync(path, "utf8").trim()

  if (!VALID_SAVED_KEY.test(value))
    throw new Error(
      `saved ${variable} in ${path} is invalid; restore it from backup or set ${variable} in the environment`,
    )

  chmodSync(path, 0o600)

  return value
}

/**
 * Resolve OPENBELT_SECRETS_KEY and OPENBELT_ADMIN_TOKEN for a self-hosted start: explicit env vars
 * always win; otherwise load 0600 key files from `<data>/<namespace>/`, or generate them atomically
 * on first boot. Refuses to generate a replacement secrets.key when object SQLite files already exist.
 */
export const resolveBootstrapKeys = (
  data: string,
  namespace: string,
  env: Readonly<Record<string, string | undefined>>,
): BootstrappedKeys => {
  const dir = join(data, namespace)
  const created: Array<{ readonly variable: string; readonly path: string }> = []

  const envSecrets = (env["OPENBELT_SECRETS_KEY"] ?? "").trim()
  let secretsKey: string

  if (envSecrets !== "") {
    secretsKey = envSecrets
  } else {
    const file = join(dir, "secrets.key")

    if (existsSync(file)) {
      secretsKey = readSavedKey(file, "OPENBELT_SECRETS_KEY")
    } else if (hasObjectFiles(dir)) {
      throw new Error(
        `OPENBELT_SECRETS_KEY is not set and ${file} is missing for existing data in ${dir}; restore ${file} from backup or set OPENBELT_SECRETS_KEY in the environment`,
      )
    } else {
      secretsKey = randomBytes(32).toString("hex")
      writePrivateAtomic(file, `${secretsKey}\n`)
      created.push({ variable: "OPENBELT_SECRETS_KEY", path: file })
    }
  }

  const envAdmin = (env["OPENBELT_ADMIN_TOKEN"] ?? "").trim()
  let adminToken: string

  if (envAdmin !== "") {
    adminToken = envAdmin
  } else {
    const file = join(dir, "admin-token.key")

    if (existsSync(file)) {
      adminToken = readSavedKey(file, "OPENBELT_ADMIN_TOKEN")
    } else {
      adminToken = randomBytes(24).toString("hex")
      writePrivateAtomic(file, `${adminToken}\n`)
      created.push({ variable: "OPENBELT_ADMIN_TOKEN", path: file })
    }
  }

  return { secretsKey, adminToken, created }
}
