// Process tree and local operator helpers shared by dev, tailnet, and verify scripts.
import { Option, Schema } from "effect"

const Token = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ token: Schema.String })),
)

export const mintToken = async (
  url: string,
  admin: string,
  user: string,
  ms: number,
  stuck: () => boolean = () => false,
) => {
  const deadline = Date.now() + ms

  while (Date.now() < deadline && !stuck()) {
    const body = await fetch(`${url}/_ops/tokens`, {
      method: "POST",
      headers: { authorization: `Bearer ${admin}` },
      body: JSON.stringify({ email: user }),
      signal: AbortSignal.timeout(3000),
    }).then(
      (r) => r.text(),
      () => "",
    )

    const token = Option.getOrUndefined(Option.map(Token(body), (d) => d.token))

    if (token !== undefined) return token

    await Bun.sleep(250)
  }

  return undefined
}

export const nameWorkspaceAdmin = async (url: string, admin: string, email: string) =>
  fetch(`${url}/_ops/workspace-admins`, {
    method: "POST",
    headers: { authorization: `Bearer ${admin}` },
    body: JSON.stringify({ email }),
    signal: AbortSignal.timeout(5000),
  }).then(
    (r) => r.ok,
    () => false,
  )

export const tree = (pid: number): ReadonlyArray<number> => {
  const rows = Bun.spawnSync(["ps", "-A", "-o", "pid=,ppid="]).stdout.toString().trim().split("\n")

  const children = rows.flatMap((row) => {
    const [child, parent] = row.trim().split(/\s+/).map(Number)

    return parent === pid && child !== undefined ? [child] : []
  })

  return [pid, ...children.flatMap(tree)]
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)

    return true
  } catch {
    return false
  }
}

const signal = (pid: number, name: "SIGTERM" | "SIGKILL") => {
  try {
    process.kill(pid, name)
  } catch {}
}

export const killTree = (pid: number, crash = false) => {
  const pids = tree(pid)

  for (const p of pids.toReversed()) signal(p, crash ? "SIGKILL" : "SIGTERM")

  const deadline = Date.now() + 5000

  while (pids.some(alive) && Date.now() < deadline) Bun.sleepSync(50)

  for (const p of pids.filter(alive)) signal(p, "SIGKILL")

  return pids
}
