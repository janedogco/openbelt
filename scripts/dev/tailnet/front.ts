import { createHash } from "node:crypto"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { certificatesOf, describeDomain, type Domain, tailnetAddress } from "../../lib/domain.ts"
import type { Listener } from "../../lib/frontdoor.ts"
import { servedPorts } from "../../lib/tailscale.ts"
import {
  ENV_FILE,
  FRONT,
  FRONT_CONFIG,
  FRONT_LABEL,
  FRONT_LOG,
  must,
  SHARE,
  tailscale,
  UPDATING,
} from "./paths.ts"
import { load, loaded } from "./service.ts"

export type FrontPorts = {
  readonly HTTPS_PORT: number
  readonly OPENBELT_PORT: number
  readonly INNER_PORT: number
}

const frontConfig = (env: FrontPorts, domain: Domain) => {
  const { host } = tailscale()

  for (const line of describeDomain(domain)) console.log(line)

  const certificates = certificatesOf(domain, host, join(dirname(ENV_FILE), "certs"))

  const listeners: ReadonlyArray<Listener> = [
    { address: tailnetAddress(), port: env.HTTPS_PORT, certificates },
    { address: "127.0.0.1", port: env.OPENBELT_PORT, certificates: [] },
  ]

  const version = createHash("sha256")
    .update(certificates.map((c) => readFileSync(c.cert, "utf8")).join("\n"))
    .digest("hex")
    .slice(0, 16)

  return `${JSON.stringify({ listeners, to: env.INNER_PORT, updating: UPDATING, version }, null, 2)}\n`
}

export const ensureFront = (release: string, env: FrontPorts, domain: Domain) => {
  const bundled = join(release, ".openbelt-front.js")

  const frontdoor = existsSync(join(release, "scripts", "lib", "frontdoor.ts"))
    ? join(release, "scripts", "lib", "frontdoor.ts")
    : join(release, "scripts", "frontdoor.ts")

  must([process.execPath, "build", frontdoor, "--target=bun", "--outfile", bundled], release)

  const source = readFileSync(bundled, "utf8")
  const config = frontConfig(env, domain)

  const same =
    existsSync(FRONT) &&
    readFileSync(FRONT, "utf8") === source &&
    existsSync(FRONT_CONFIG) &&
    readFileSync(FRONT_CONFIG, "utf8") === config

  if (same && loaded(FRONT_LABEL)) return

  if (servedPorts().has(env.HTTPS_PORT))
    must(["tailscale", "serve", `--https=${env.HTTPS_PORT}`, "off"])

  writeFileSync(FRONT, source)
  writeFileSync(FRONT_CONFIG, config)
  load(FRONT_LABEL, [process.execPath, FRONT, FRONT_CONFIG], SHARE, FRONT_LOG)
}
