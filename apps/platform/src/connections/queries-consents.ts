import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import { isRead, levelOf, lower } from "./access.ts"
import { Refused, type AppTools, type Person } from "@openbelt/model"
import { catalogFor, providerById } from "./providers.ts"
import { queryWords, rank, wordsIn } from "../lib/words.ts"
import {
  CONNECTION_NAMESPACE,
  parseSkillUri,
  type SkillEntry,
  type SkillFile,
} from "../lib/skills.ts"
import type { ConnectionsBase } from "./context.ts"
import type { ConnectionsRefreshView } from "./refresh-view.ts"
import {
  decodeCredential,
  decodeNames,
  decodeSkillEntry,
  EVERY_TOOL,
  firstLine,
  splitTool,
  viewerTools,
  type CallingApp,
  type ConnectionRow,
  type Directory,
  type Listing,
} from "./shared.ts"

export const openConnectionsQueriesConsents = (
  base: ConnectionsBase,
  rv: ConnectionsRefreshView,
) => {
  const {
    sql,
    upstream,
    signins,
    rows,
    connectionRow,
    toolsOf,
    policyOf,
    hasCredential,
    factsOf,
    statusOf,
  } = base

  const { viewOf } = rv

  /** What removing a connection takes away: the people signed in to it (ids), the workspace's own sign-in, the apps (ids) allowed to use it. */
  const uses = Effect.fnUntraced(function* (connection: string) {
    const owners = yield* signins.owners(connection)

    const apps = yield* rows<{ app: string }>(
      "SELECT DISTINCT app FROM app_consents WHERE connection = ?",
      connection,
    )

    return {
      people: owners.filter((o) => o !== "workspace"),
      workspace: owners.includes("workspace"),
      apps: apps.map((a) => a.app),
    }
  })

  const icons = Effect.fnUntraced(function* () {
    const all = yield* rows<{ connection: string; hash: string }>(
      "SELECT connection, hash FROM connection_icons",
    )

    return Object.fromEntries(all.map((row) => [row.connection, row.hash]))
  })

  const icon = Effect.fnUntraced(function* (connection: string) {
    const [row] = yield* rows<{ type: string; body: ArrayBuffer; hash: string }>(
      "SELECT type, body, hash FROM connection_icons WHERE connection = ?",
      connection,
    )

    return row === undefined
      ? undefined
      : { type: row.type, body: new Uint8Array(row.body), hash: row.hash }
  })

  const statuses = Effect.fnUntraced(function* (origin: string) {
    const all = yield* rows<ConnectionRow>("SELECT * FROM connections ORDER BY name")

    return new Map(
      yield* Effect.forEach(all, (row) =>
        Effect.map(statusOf(row, origin), (status) => [row.name, status] as const),
      ),
    )
  })

  const find = Effect.fnUntraced(function* (
    person: Person,
    directory: Directory,
    origin: string,
    query: string,
    limit: number,
  ) {
    const words = queryWords(query)

    if (words.length === 0) return []

    const all = yield* rows<ConnectionRow>("SELECT * FROM connections")

    const tools = yield* rows<{ connection: string; name: string; description: string }>(
      "SELECT connection, name, description FROM connection_tools",
    )

    const connSkills = yield* rows<{ connection: string; name: string; description: string }>(
      "SELECT connection, name, description FROM connection_skills",
    )

    const docs = new Map<
      string,
      { item: ConnectionRow; said: Set<string>; names: Set<string>; lines: Set<string> }
    >()

    for (const row of all) {
      const entry = row.provider === null ? undefined : providerById(row.provider)

      docs.set(row.name, {
        item: row,
        said: new Set(wordsIn(`${row.name} ${entry?.name ?? ""} ${entry?.about ?? ""}`)),
        names: new Set(),
        lines: new Set(),
      })
    }

    for (const t of tools) {
      const doc = docs.get(t.connection)

      if (doc === undefined) continue

      for (const w of wordsIn(t.name)) doc.names.add(w)

      for (const w of wordsIn(firstLine(t.description))) doc.lines.add(w)
    }

    for (const s of connSkills) {
      const doc = docs.get(s.connection)

      if (doc === undefined) continue

      for (const w of wordsIn(s.name)) doc.names.add(w)

      for (const w of wordsIn(firstLine(s.description))) doc.lines.add(w)
    }

    const ranked = rank([...docs.values()], words, limit).map((m) => ({
      row: m.item,
      score: m.score,
    }))

    return yield* Effect.forEach(ranked, ({ row, score }) =>
      Effect.map(
        viewOf(row, person, directory, origin, false, { search: query, past: 0, brief: 3 }),
        (view) => ({ view, score }),
      ),
    )
  })

  const notAdded = Effect.fnUntraced(function* (query: string, limit: number) {
    const all = yield* rows<{ name: string; provider: string | null }>(
      "SELECT name, provider FROM connections",
    )

    const have = new Set(
      all.flatMap((r) => (r.provider === null ? [r.name] : [r.name, r.provider])),
    )

    return catalogFor(query, have, limit, signins.platformAt)
  })

  const count = Effect.fnUntraced(function* () {
    const [row] = yield* rows<{ n: number }>("SELECT COUNT(*) AS n FROM connections")

    return row?.n ?? 0
  })

  const view = Effect.fnUntraced(function* (
    person: Person,
    directory: Directory,
    origin: string,
    only: string | undefined,
    listing: Listing = EVERY_TOOL,
  ) {
    const all =
      only === undefined
        ? yield* rows<ConnectionRow>("SELECT * FROM connections ORDER BY name")
        : [yield* connectionRow(only, person.role)]

    return yield* Effect.forEach(all, (row) =>
      viewOf(row, person, directory, origin, only !== undefined, listing),
    )
  })

  const skillsFor = Effect.fnUntraced(function* (
    person: Person,
    directory: Directory,
    origin: string,
  ) {
    const saved = yield* rows<{ connection: string; entry: string }>(
      "SELECT connection, entry FROM connection_skills ORDER BY connection, uri",
    )

    const out: Array<{ readonly connection: string; readonly entry: SkillEntry }> = []

    if (saved.length === 0) return out

    const allowed = new Map<string, boolean>()

    for (const s of saved) {
      let ok = allowed.get(s.connection)

      if (ok === undefined) {
        const [row] = yield* rows<ConnectionRow>(
          "SELECT * FROM connections WHERE name = ?",
          s.connection,
        )

        if (row === undefined) {
          ok = false
        } else {
          const { facts } = yield* factsOf(row, person, directory, origin)
          const level = levelOf(facts.policy, facts.person)
          const effective = lower(level.level, facts.person.own.level ?? "all")

          ok = effective !== "none" && !facts.person.removed
        }

        allowed.set(s.connection, ok)
      }

      if (!ok) continue

      const entry = Option.getOrUndefined(decodeSkillEntry(s.entry))

      if (entry !== undefined) out.push({ connection: s.connection, entry })
    }

    return out
  })

  const skillRead = Effect.fnUntraced(function* (
    person: Person,
    directory: Directory,
    origin: string,
    uri: string,
  ) {
    const parsed = parseSkillUri(uri)

    if (parsed?.app !== CONNECTION_NAMESPACE)
      return yield* new Refused({ message: `"${uri}" isn't a connection skill URI` })

    const [connection] = parsed.path.split("/")

    if (connection === undefined || connection === "")
      return yield* new Refused({ message: `"${uri}" names no connection` })

    const [row] = yield* rows<ConnectionRow>("SELECT * FROM connections WHERE name = ?", connection)

    if (row === undefined)
      return yield* new Refused({ message: `there's no connection "${connection}"` })

    const { facts } = yield* factsOf(row, person, directory, origin)
    const level = levelOf(facts.policy, facts.person)
    const effective = lower(level.level, facts.person.own.level ?? "all")

    if (effective === "none" || facts.person.removed)
      return yield* new Refused({
        message: `you don't have access to ${connection}'s skills (your level is none)`,
      })

    const [file] = yield* rows<{ mime_type: string; body: ArrayBuffer; is_text: number }>(
      "SELECT mime_type, body, is_text FROM connection_skill_files WHERE connection = ? AND uri = ?",
      connection,
      uri,
    )

    if (file === undefined)
      return yield* new Refused({
        message: `${connection} has no skill file at ${uri}: skills lists the ones there are`,
      })

    const bytes = new Uint8Array(file.body)

    const result: SkillFile =
      file.is_text === 1
        ? { uri, mimeType: file.mime_type, text: new TextDecoder().decode(bytes) }
        : { uri, mimeType: file.mime_type, blob: bytes.toBase64() }

    return result
  })

  const warnings = Effect.fnUntraced(function* (tools: AppTools) {
    const said: Array<string> = []

    for (const [qualified, binding] of Object.entries(tools).toSorted(([a], [b]) =>
      a.localeCompare(b),
    )) {
      const [name = "", tool = ""] = splitTool(qualified) ?? []
      const setting = `openbelt.json "tools" "${qualified}": "${binding}"`
      const [row] = yield* rows<ConnectionRow>("SELECT * FROM connections WHERE name = ?", name)

      if (row === undefined) {
        const names = (yield* rows<{ name: string }>(
          "SELECT name FROM connections ORDER BY name",
        )).map((r) => r.name)

        said.push(
          `${setting}: the workspace has no connection "${name}" (${names.length === 0 ? "it has none yet" : `it has ${names.join(", ")}`}), so every call of it is refused until an admin adds one`,
        )
        continue
      }

      const listed = yield* toolsOf(name)
      const policy = yield* policyOf(row)
      const credential = decodeCredential(row.credential)

      if (binding === "workspace" && credential === "person") {
        said.push(
          `${setting}: ${name} takes each person's own token, not the workspace's, so this is refused for everyone: bind it to "viewer"`,
        )
        continue
      }

      if (binding === "viewer" && credential === "workspace") {
        said.push(
          `${setting}: ${name} takes only the workspace's token, so this is refused for everyone: bind it to "workspace"`,
        )
        continue
      }

      if (listed.length === 0) {
        said.push(
          `${setting}: ${name}'s tools aren't listed yet (nobody's token has listed them), so whether it has "${tool}" isn't known: calls are refused until it's listed`,
        )
        continue
      }

      if (!listed.some((t) => t.name === tool)) {
        said.push(
          `${setting}: ${name} has no tool "${tool}" (it has ${listed
            .map((t) => t.name)
            .slice(0, 20)
            .join(", ")}${listed.length > 20 ? ", ..." : ""}): the connections tool lists them`,
        )
        continue
      }

      if (policy.disabled.has(tool)) {
        said.push(`${setting}: the workspace's admins disabled ${qualified} for everyone`)
        continue
      }

      const read = isRead(
        { tools: new Map(listed.map((t) => [t.name, t.read_only === 1])), policy },
        tool,
      )

      const levels = [policy.everyone, ...policy.groups.values(), ...policy.people.values()]

      if (!levels.some((l) => l === "all" || (l === "read" && read))) {
        said.push(
          `${setting}: nobody's level on ${name} covers it (everyone ${policy.everyone}${read ? "" : "; it isn't a read tool"}), so every call is refused until an admin changes that`,
        )
        continue
      }

      if (
        binding === "workspace" &&
        credential !== "none" &&
        !(yield* hasCredential(name, "workspace"))
      ) {
        said.push(
          `${setting}: ${name} has no workspace token yet, so calls are refused until an admin sets it`,
        )
      }
    }

    return said
  })

  const consents = Effect.fnUntraced(function* (person: string) {
    return (yield* rows<{ app: string; connection: string; tools: string; granted: string }>(
      "SELECT app, connection, tools, granted FROM app_consents WHERE person = ? ORDER BY granted DESC",
      person,
    )).map((c) => ({ ...c, tools: decodeNames(c.tools) }))
  })

  const grant = Effect.fnUntraced(function* (
    person: Person,
    app: CallingApp,
    connection: string,
    seen: ReadonlyArray<string>,
  ) {
    yield* connectionRow(connection, person.role)

    const wanted = viewerTools(app.tools, connection)

    if (wanted.length === 0) {
      return yield* new Refused({
        message: `${app.name} doesn't ask to use your ${connection}: its openbelt.json binds none of ${connection}'s tools to "viewer"`,
      })
    }

    if (wanted.join(",") !== [...seen].toSorted().join(",")) {
      return yield* new Refused({
        message: `${app.name} asks for other ${connection} tools than the page showed (it was deployed since): look at the list again, then allow it`,
      })
    }

    yield* sql.exec(
      `INSERT INTO app_consents (person, app, connection, tools, granted) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (person, app, connection) DO UPDATE SET tools = excluded.tools, granted = excluded.granted`,
      person.id,
      app.id,
      connection,
      JSON.stringify(wanted),
      new Date().toISOString(),
    )
    yield* sql.exec(
      "DELETE FROM app_asks WHERE person = ? AND app = ? AND connection = ?",
      person.id,
      app.id,
      connection,
    )

    return wanted
  })

  const revokeConsent = Effect.fnUntraced(function* (
    person: Person,
    app: string,
    connection: string,
  ) {
    const gone = yield* (yield* sql.exec(
      "DELETE FROM app_consents WHERE person = ? AND app = ? AND connection = ?",
      person.id,
      app,
      connection,
    )).rowsWritten

    return gone > 0
  })

  const asks = Effect.fnUntraced(function* (person: string) {
    return yield* rows<{ app: string; connection: string; asked: string }>(
      "SELECT app, connection, asked FROM app_asks WHERE person = ? ORDER BY asked DESC, app, connection",
      person,
    )
  })

  const dismissAsk = Effect.fnUntraced(function* (person: Person, app: string, connection: string) {
    yield* sql.exec(
      "DELETE FROM app_asks WHERE person = ? AND app = ? AND connection = ?",
      person.id,
      app,
      connection,
    )
  })

  const levels = Effect.fnUntraced(function* (people: ReadonlyArray<Person>) {
    const all = yield* rows<ConnectionRow>("SELECT * FROM connections ORDER BY name")

    return yield* Effect.forEach(all, (row) =>
      Effect.map(policyOf(row), (policy) => {
        const entry = {
          connection: row.name,
          url: row.url,
          credential: decodeCredential(row.credential),
          everyone: policy.everyone,
          groups: Object.fromEntries(policy.groups),
          people: Object.fromEntries(policy.people),
          result: Object.fromEntries(people.map((p) => [p.id, levelOf(policy, p)])),
        }

        return row.provider === null ? entry : { ...entry, provider: row.provider }
      }),
    )
  })

  const forgetGroup = Effect.fnUntraced(function* (group: string) {
    yield* sql.exec("DELETE FROM connection_levels WHERE subject = ?", `group:${group}`)
  })

  const forgetPerson = Effect.fnUntraced(function* (person: string) {
    upstream.forget((k) => k.endsWith(`\u0000${person}`) || k.endsWith(`\u0000none:${person}`))

    yield* sql.exec("DELETE FROM app_consents WHERE person = ?", person)
    yield* sql.exec("DELETE FROM owner_schedule_grants WHERE owner_person_id = ?", person)
    yield* sql.exec("DELETE FROM app_asks WHERE person = ?", person)
    yield* sql.exec("DELETE FROM connection_own WHERE person = ?", person)
    yield* sql.exec("DELETE FROM level_asks WHERE person = ?", person)
    yield* sql.exec("DELETE FROM connection_levels WHERE subject = ?", `person:${person}`)

    return yield* signins.personRemoved(person)
  })

  return {
    uses,
    icons,
    icon,
    statuses,
    find,
    notAdded,
    count,
    view,
    skillsFor,
    skillRead,
    warnings,
    consents,
    grant,
    revokeConsent,
    asks,
    dismissAsk,
    levels,
    forgetGroup,
    forgetPerson,
  }
}
