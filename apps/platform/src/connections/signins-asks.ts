import * as Effect from "effect/Effect"
import { levelOf, RANK, takesMine, takesWorkspace, type Policy } from "./access.ts"
import { Refused, type Person } from "@openbelt/model"
import { connectUrl } from "./signins/context.ts"
import { TOKEN, type SignInReturn } from "./signins/index.ts"
import type { ConnectionsBase } from "./context.ts"
import type { ConnectionsRefreshView } from "./refresh-view.ts"
import {
  ASK_DAYS,
  bare,
  decodeCredential,
  decodeWant,
  movedBy,
  NOTE_MAX,
  tokenOf,
  withChange,
  type ConnectionRow,
  type Directory,
  type Subject,
} from "./shared.ts"

export const openConnectionsSignInsAsks = (base: ConnectionsBase, rv: ConnectionsRefreshView) => {
  const { sql, signins, rows, connectionRow, toolsOf, policyOf, hasCredential, ownOf, factsOf } =
    base

  const { refresh } = rv

  const startSignIn = Effect.fnUntraced(function* (
    person: Person,
    name: string,
    whose: "me" | "workspace",
    origin: string,
    back: string,
    more: ReadonlyArray<string> = [],
  ) {
    const row = yield* connectionRow(name, person.role)
    const credential = decodeCredential(row.credential)
    const signIn = yield* signins.signInOf(name)

    if (signIn === undefined)
      return yield* new Refused({
        message: `${name} doesn't sign in with OAuth: its token is pasted, ${whose === "workspace" ? "the workspace's by a workspace admin" : "yours by you"}, on ${origin}/connections/${name} (never in a chat with an agent)`,
      })

    if (whose === "workspace" && !takesWorkspace(credential))
      return yield* new Refused({
        message: `${name} takes each person's own sign-in, not the workspace's: each connects their own with ${connectUrl(origin, name, "mine")}`,
      })

    if (whose === "workspace" && person.role !== "admin")
      return yield* new Refused({
        message: `only a workspace admin connects ${name} for the workspace; you can connect your own${takesMine(credential) ? "" : `, but ${name} takes only the workspace's`}`,
      })

    if (whose === "me" && !takesMine(credential))
      return yield* new Refused({
        message: `${name} takes only the workspace's sign-in, which a workspace admin connects: nobody connects their own`,
      })

    const started = yield* signins.start(
      name,
      signIn,
      whose === "workspace" ? "workspace" : person.id,
      person,
      origin,
      back,
      more,
    )

    return {
      connection: name,
      for: whose === "workspace" ? "the workspace" : person.email,
      url: started.url,
      expires: started.expires,
      note: `Open the url in a browser signed in to OpenBelt as ${person.email} within 10 minutes, sign in to ${name} there and allow OpenBelt; it comes back to ${origin}/connections/${name}.`,
    }
  })

  const finishSignIn = Effect.fnUntraced(function* (
    person: Person,
    answer: SignInReturn,
    origin: string,
    arrived: string,
  ) {
    const done = yield* signins.finish(person, answer, origin, arrived)
    const row = yield* connectionRow(done.connection, person.role)

    const listed =
      row.refreshed === null || row.problem !== null
        ? yield* refresh(row, done.owner, origin)
        : undefined

    return {
      connection: done.connection,
      back: done.back,
      whose: done.whose,
      message: `${done.connection} is connected for ${done.owner === "workspace" ? "everyone in the workspace" : "you"}: calls run as the account you signed in with.${listed !== undefined && !listed.refreshed ? ` Listing its tools failed: ${listed.problem}` : ""}`,
    }
  })

  const setToken = Effect.fnUntraced(function* (
    row: ConnectionRow,
    owner: string,
    text: string | undefined,
    by: string,
    origin: string,
  ) {
    if (text === undefined) return { cleared: yield* signins.clear(row.name, owner) }

    const token = tokenOf(text)

    if (!TOKEN.test(token)) {
      return yield* new Refused({
        message:
          token === ""
            ? 'send the token as the request body (raw, or JSON {"token": "..."}): bun run workspace connections token reads it from stdin or --from-env'
            : "that isn't a token: one line of printable characters without spaces, up to 8 KB",
      })
    }

    yield* signins.setPasted(row.name, owner, token, by, origin)

    return { set: true }
  })

  const setOwnToken = Effect.fnUntraced(function* (
    me: Person,
    name: string,
    text: string | undefined,
    log: (line: string) => Effect.Effect<void>,
    origin: string,
  ) {
    const row = yield* connectionRow(name, me.role)

    if (!takesMine(decodeCredential(row.credential))) {
      return yield* new Refused({
        message: `${name} ${row.credential === "none" ? "takes no token" : "takes only the workspace's token, which an admin sets"}: people don't set their own`,
      })
    }

    const changed = yield* setToken(row, me.id, text, me.email, origin)

    yield* log(`${text === undefined ? "cleared" : "set"} their own token for ${name}`)

    const listed =
      text !== undefined &&
      (row.refreshed === null || row.problem !== null) &&
      !(yield* hasCredential(name, "workspace"))
        ? yield* refresh(row, me.id, origin)
        : undefined

    const answer = {
      connection: name,
      yourToken: text === undefined ? "cleared" : "set",
      ...changed,
    }

    return listed === undefined ? answer : { ...answer, listed }
  })

  const setWorkspaceToken = Effect.fnUntraced(function* (
    person: { readonly role: string; readonly email: string },
    name: string,
    text: string | undefined,
    log: (line: string) => Effect.Effect<void>,
    origin: string,
  ) {
    if (person.role !== "admin")
      return yield* new Refused({
        message: `only a workspace admin ${text === undefined ? "removes" : "sets"} the workspace's token for ${name}`,
      })

    const row = yield* connectionRow(name, "admin")

    if (!takesWorkspace(decodeCredential(row.credential))) {
      return yield* new Refused({
        message: `${name} ${row.credential === "none" ? "takes no token" : "takes each person's own token, not the workspace's: each sets theirs (bun run workspace connections token " + name + " --mine)"}`,
      })
    }

    const changed = yield* setToken(row, "workspace", text, person.email, origin)

    yield* log(`${text === undefined ? "cleared" : "set"} the workspace's token for ${name}`)

    const listed = text !== undefined ? yield* refresh(row, "workspace", origin) : undefined

    const answer = {
      connection: name,
      workspaceToken: text === undefined ? "cleared" : "set",
      ...changed,
    }

    return listed === undefined ? answer : { ...answer, listed }
  })

  const disconnect = Effect.fnUntraced(function* (
    person: Person,
    name: string,
    whose: "me" | "workspace",
    log: (line: string) => Effect.Effect<void>,
    origin: string,
  ) {
    if (whose === "me") return yield* setOwnToken(person, name, undefined, log, origin)

    const row = yield* connectionRow(name, person.role)

    if (person.role !== "admin")
      return yield* new Refused({
        message: `only a workspace admin disconnects ${name} for the workspace`,
      })

    const changed = yield* setToken(row, "workspace", undefined, person.email, origin)

    yield* log(`disconnected the workspace's sign-in to ${name}`)

    return { connection: name, workspaceToken: "cleared", ...changed }
  })

  const setOwn = Effect.fnUntraced(function* (
    me: Person,
    name: string,
    asked:
      | { readonly level: "all" | "read" | "none" }
      | { readonly tool: string; readonly on: boolean }
      | { readonly group: "read" | "edit"; readonly on: boolean },
    log: (line: string) => Effect.Effect<void>,
  ) {
    const row = yield* connectionRow(name, me.role)
    const was = yield* ownOf(me.id, row.name)
    const off = new Set(was.off)
    let level = was.level

    const change = "tool" in asked ? { ...asked, tool: bare(row.name, asked.tool) } : asked

    if ("level" in change) level = change.level === "all" ? undefined : change.level
    else if ("group" in change) {
      const [tools, policy] = yield* Effect.all([toolsOf(row.name), policyOf(row)])
      const wantRead = change.group === "read"

      for (const t of tools) {
        const isReadTool = t.read_only === 1 || policy.read.has(t.name)

        if (isReadTool !== wantRead) continue

        if (change.on) off.delete(t.name)
        else if (!policy.disabled.has(t.name)) off.add(t.name)
      }
    } else {
      if (!(yield* toolsOf(row.name)).some((t) => t.name === change.tool))
        return yield* new Refused({
          message: `${row.name} has no tool "${change.tool}" (the connections tool lists its tools)`,
        })

      if (change.on) off.delete(change.tool)
      else off.add(change.tool)
    }

    yield* level === undefined && off.size === 0
      ? sql.exec("DELETE FROM connection_own WHERE person = ? AND connection = ?", me.id, row.name)
      : sql.exec(
          `INSERT INTO connection_own (person, connection, level, off, changed) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (person, connection) DO UPDATE SET level = excluded.level, off = excluded.off, changed = excluded.changed`,
          me.id,
          row.name,
          level ?? null,
          JSON.stringify([...off].toSorted()),
          new Date().toISOString(),
        )

    yield* log(
      "level" in change
        ? `chose ${change.level} for themselves on ${row.name}`
        : "group" in change
          ? `turned all ${change.group} tools on ${row.name} ${change.on ? "on" : "off"} for themselves`
          : `turned ${row.name}.${change.tool} ${change.on ? "on" : "off"} for themselves`,
    )

    return { connection: row.name, own: { level: level ?? "all", off: [...off].toSorted() } }
  })

  const unask = Effect.fnUntraced(function* (
    me: Person,
    name: string,
    log: (line: string) => Effect.Effect<void>,
  ) {
    yield* connectionRow(name, me.role)
    yield* sql.exec("DELETE FROM level_asks WHERE person = ? AND connection = ?", me.id, name)
    yield* log(`took back their ask for more on ${name}`)
  })

  const askMore = Effect.fnUntraced(function* (
    me: Person,
    name: string,
    want: "read" | "all" | undefined,
    note: string,
    directory: Directory,
    origin: string,
    log: (line: string) => Effect.Effect<void>,
  ) {
    const row = yield* connectionRow(name, me.role)
    const { facts } = yield* factsOf(row, me, directory, origin)
    const has = levelOf(facts.policy, facts.person).level

    if (has === "all")
      return yield* new Refused({
        message: `${me.email} already has every tool the workspace gives on ${row.name} (level all): there's nothing more to ask for`,
      })

    const wanted = want ?? (has === "none" ? "read" : "all")

    const why = note.replaceAll(/\s+/g, " ").trim()

    if (why.length > NOTE_MAX)
      return yield* new Refused({
        message: `say why in ${NOTE_MAX} characters or fewer (this is ${why.length})`,
      })

    if (RANK[wanted] <= RANK[has])
      return yield* new Refused({
        message: `${me.email}'s level on ${row.name} is already ${has}: ask for all`,
      })

    yield* sql.exec(
      `INSERT INTO level_asks (person, connection, want, note, asked) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (person, connection) DO UPDATE SET want = excluded.want, note = excluded.note, asked = excluded.asked`,
      me.id,
      row.name,
      wanted,
      why,
      new Date().toISOString(),
    )
    yield* log(`asked the admins for ${wanted} on ${row.name}${why === "" ? "" : `: ${why}`}`)

    return { connection: row.name, asked: wanted }
  })

  const openAsks = Effect.fnUntraced(function* (everyone: ReadonlyArray<Person>) {
    const cutoff = new Date(Date.now() - ASK_DAYS * 86_400_000).toISOString()

    yield* sql.exec("DELETE FROM level_asks WHERE asked < ?", cutoff)

    const all = yield* rows<{
      person: string
      connection: string
      want: string
      note: string
      asked: string
    }>(
      "SELECT person, connection, want, note, asked FROM level_asks ORDER BY asked DESC, person, connection",
    )

    const byId = new Map<string, Person>(everyone.map((p) => [p.id, p]))
    const policies = new Map<string, Policy | undefined>()

    const open = []

    for (const a of all) {
      if (!policies.has(a.connection)) {
        const [row] = yield* rows<ConnectionRow>(
          "SELECT * FROM connections WHERE name = ?",
          a.connection,
        )

        policies.set(a.connection, row === undefined ? undefined : yield* policyOf(row))
      }

      const policy = policies.get(a.connection)
      const person = byId.get(a.person)
      const want = decodeWant(a.want)
      const now = person === undefined || policy === undefined ? undefined : levelOf(policy, person)

      if (person === undefined || now === undefined || RANK[now.level] >= RANK[want]) {
        yield* sql.exec(
          "DELETE FROM level_asks WHERE person = ? AND connection = ?",
          a.person,
          a.connection,
        )
        continue
      }

      open.push({ person, connection: a.connection, want, note: a.note, asked: a.asked, now })
    }

    return open
  })

  /** How many asks for more are open, a connection and level each, as Requests lists them. */
  const askCount = Effect.fnUntraced(function* (everyone: ReadonlyArray<Person>) {
    const open = yield* openAsks(everyone)

    return new Set(open.map((a) => `${a.connection}|${a.want}`)).size
  })

  const askGroups = Effect.fnUntraced(function* (everyone: ReadonlyArray<Person>) {
    const open = yield* openAsks(everyone)
    const keyed = new Map<string, typeof open>()

    for (const a of open) {
      const group = `${a.connection}|${a.want}`

      keyed.set(group, [...(keyed.get(group) ?? []), a])
    }

    const emails = new Map(everyone.map((p) => [p.email, p.id]))

    const groups = yield* Effect.forEach([...keyed.values()], (asks) =>
      Effect.gen(function* () {
        const first = asks[0] ?? (yield* Effect.die("a group has an ask"))
        const row = yield* connectionRow(first.connection, "admin")
        const policy = yield* policyOf(row)
        const asked = new Set(asks.map((a) => a.person.id))
        const sources = new Map<string, number>()

        for (const a of asks) sources.set(a.now.from, (sources.get(a.now.from) ?? 0) + 1)

        const candidates: ReadonlyArray<Subject> = [
          "everyone",
          ...new Set(asks.flatMap((a) => a.person.groups.map((g) => `group:${g}`))),
        ]

        const scored = candidates.flatMap((who) => {
          const after = withChange(policy, { who, level: first.want }, emails)
          const moved = movedBy(policy, after, everyone)

          const answered = asks.filter(
            (a) => RANK[levelOf(after, a.person).level] >= RANK[first.want],
          )

          const others = moved.filter((p) => !asked.has(p.id))

          return answered.length === 0 || others.length !== 0
            ? []
            : [{ who, answered: answered.length, moved, others }]
        })

        const best = scored.toSorted(
          (x, y) =>
            y.answered - y.others.length - (x.answered - x.others.length) ||
            x.others.length - y.others.length,
        )[0]

        return {
          connection: first.connection,
          want: first.want,
          asks: asks.map((a) => ({
            email: a.person.email,
            name: a.person.name,
            groups: a.person.groups,
            note: a.note,
            asked: a.asked,
            level: a.now.level,
            from: a.now.from,
          })),
          sources: [...sources].toSorted((x, y) => y[1] - x[1]),
          nextActions: asks.map((a) => ({
            tool: "connection_access_request_grant",
            input: { connection: a.connection, want: a.want, person: a.person.email },
            affects: [a.person.email],
          })),
          suggestion:
            best === undefined
              ? null
              : {
                  who: best.who,
                  answered: best.answered,
                  moved: best.moved.map((p) => p.email),
                  others: best.others.map((p) => p.email),
                },
        }
      }),
    )

    return groups.toSorted(
      (x, y) => y.asks.length - x.asks.length || x.connection.localeCompare(y.connection),
    )
  })

  return {
    startSignIn,
    finishSignIn,
    setToken,
    setOwnToken,
    setWorkspaceToken,
    disconnect,
    setOwn,
    unask,
    askMore,
    openAsks,
    askCount,
    askGroups,
  }
}

export type ConnectionsSignInsAsks = ReturnType<typeof openConnectionsSignInsAsks>
