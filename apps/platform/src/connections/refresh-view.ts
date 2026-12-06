import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import {
  askAdmins,
  isRead,
  judgeCredential,
  judgeTool,
  levelOf,
  lower,
  RANK,
  setTokenHint,
  takesMine,
  takesWorkspace,
} from "./access.ts"
import type { ConnectionView, Person } from "@openbelt/model"
import { fromBase64 } from "../lib/icons.ts"
import { readSource, type ApiTool, type Read } from "./apis.ts"
import { fixesOf } from "./providers.ts"
import { connectUrl } from "./signins/context.ts"
import {
  redact,
  resolvesPrivate,
  type Upstream,
  type UpstreamSkillEntry,
  type UpstreamTool,
} from "./upstream.ts"
import {
  CONNECTION_NAMESPACE,
  connectionSkillName,
  digestOf,
  rewriteFrontmatterName,
  sha256,
  SKILL_FILE,
  skillUri,
  type SkillEntry,
} from "../lib/skills.ts"
import type { ConnectionsBase } from "./context.ts"
import {
  apiOf,
  CONNECTION_SKILL_MAX_BYTES,
  CONNECTION_SKILL_MAX_FILES,
  decodeJson,
  decodeLevel,
  firstLine,
  plain,
  RUNS_AS,
  SEARCH_MAX,
  shortWhy,
  wordsOf,
  type ConnectionRow,
  type Directory,
  type Listing,
  type SnapshottedFile,
  type SnapshottedSkill,
} from "./shared.ts"

export const openConnectionsRefreshView = (base: ConnectionsBase) => {
  const { sql, upstream, signins, reach, rows, commit, toolsOf, factsOf, upstreamFor } = base

  /**
   * Snapshot an upstream MCP server's advertised skills and their files into OpenBelt's `_connection` namespace,
   * prefixing names with `<connection>-` so two connections can never collide and hashing the stored bytes so
   * `skills/list` digests and `resources/read` content can never drift.
   */
  const snapshotSkills = Effect.fnUntraced(function* (
    connection: string,
    to: Upstream,
    rawSkills: ReadonlyArray<UpstreamSkillEntry>,
  ) {
    const out: Array<SnapshottedSkill> = []
    const usedNames = new Set<string>()
    let totalBytes = 0

    for (const raw of rawSkills) {
      const targetName = connectionSkillName(connection, raw.frontmatter.name)

      if (targetName === undefined || usedNames.has(targetName)) continue

      const slash = raw.uri.lastIndexOf("/")

      if (slash === -1) continue

      const basePrefix = raw.uri.slice(0, slash + 1)
      const relResources: Array<{ readonly rel: string; readonly upstreamUri: string }> = []

      for (const r of raw.resources.slice(0, CONNECTION_SKILL_MAX_FILES)) {
        if (!r.uri.startsWith(basePrefix)) continue

        const rel = r.uri.slice(basePrefix.length)

        if (rel === "" || rel.split("/").some((p) => p === "" || p === "." || p === "..")) continue

        relResources.push({ rel, upstreamUri: r.uri })
      }

      if (!relResources.some((r) => r.rel === SKILL_FILE)) continue

      const sorted = relResources.toSorted((a, b) =>
        a.rel === SKILL_FILE ? -1 : b.rel === SKILL_FILE ? 1 : a.rel.localeCompare(b.rel),
      )

      const files: Array<SnapshottedFile> = []
      let skillFrontmatter = raw.frontmatter
      let skillBytes = 0
      let ok = true

      for (const item of sorted) {
        const fetched = yield* upstream.readSkillResource(to, item.upstreamUri)

        if (fetched === undefined) {
          ok = false
          break
        }

        const mappedUri = skillUri(CONNECTION_NAMESPACE, `${connection}/${targetName}/${item.rel}`)

        if (item.rel === SKILL_FILE) {
          if (!("text" in fetched)) {
            ok = false
            break
          }

          const rewritten = rewriteFrontmatterName(fetched.text, targetName)

          if (rewritten === undefined) {
            ok = false
            break
          }

          skillFrontmatter = rewritten.frontmatter
          const bytes = new TextEncoder().encode(rewritten.text)

          if (totalBytes + skillBytes + bytes.length > CONNECTION_SKILL_MAX_BYTES) {
            ok = false
            break
          }

          skillBytes += bytes.length
          files.push({
            uri: mappedUri,
            mimeType: "text/markdown",
            bytes,
            isText: true,
            digest: digestOf(yield* sha256(bytes)),
          })
        } else if ("text" in fetched) {
          const bytes = new TextEncoder().encode(fetched.text)

          if (totalBytes + skillBytes + bytes.length > CONNECTION_SKILL_MAX_BYTES) {
            ok = false
            break
          }

          skillBytes += bytes.length
          files.push({
            uri: mappedUri,
            mimeType: fetched.mimeType,
            bytes,
            isText: true,
            digest: digestOf(yield* sha256(bytes)),
          })
        } else {
          const bytes = fromBase64(fetched.blob)

          if (
            bytes === undefined ||
            totalBytes + skillBytes + bytes.length > CONNECTION_SKILL_MAX_BYTES
          ) {
            ok = false
            break
          }

          skillBytes += bytes.length
          files.push({
            uri: mappedUri,
            mimeType: fetched.mimeType,
            bytes,
            isText: false,
            digest: digestOf(yield* sha256(bytes)),
          })
        }
      }

      if (!ok || files.length === 0) continue

      usedNames.add(targetName)
      totalBytes += skillBytes
      const mappedUri = skillUri(CONNECTION_NAMESPACE, `${connection}/${targetName}/${SKILL_FILE}`)

      const entry: SkillEntry = {
        uri: mappedUri,
        frontmatter: skillFrontmatter,
        resources: files.map((f) => ({ uri: f.uri, digest: f.digest, size: f.bytes.length })),
      }

      out.push({
        uri: mappedUri,
        name: targetName,
        description: skillFrontmatter.description,
        entry,
        files,
      })
    }

    return out
  })

  const refresh = Effect.fn("Connections.refresh")(function* (
    row: ConnectionRow,
    owner: string | undefined,
    origin: string,
    read?: Read,
    picked: ReadonlyArray<string> = [],
  ) {
    const api = apiOf(row)
    // The token the list is read with, once it is known: a failure after that is kept and logged without it.
    let token: string | undefined

    const listed = yield* Effect.result(
      Effect.gen(function* () {
        yield* resolvesPrivate(row.url)

        const to = yield* upstreamFor(row, owner, owner ?? "lister", origin, undefined).upstream

        token = to.credential.token

        const noSkills: ReadonlyArray<SnapshottedSkill> = []

        if (api === undefined) {
          const tools: ReadonlyArray<UpstreamTool | ApiTool> = yield* upstream.listTools(to)
          const rawSkills = yield* upstream.listSkills(to)

          const skills =
            rawSkills.length === 0 ? noSkills : yield* snapshotSkills(row.name, to, rawSkills)

          const noHeaders: Readonly<Record<string, string>> | undefined = undefined

          return {
            tools,
            skills,
            specHeaders: noHeaders,
          }
        }

        const source =
          read ??
          (yield* readSource(
            row.name,
            api.kind,
            api.spec,
            row.url,
            api.auth,
            to.credential.token,
            reach,
            api.tags,
            fixesOf(row.provider),
          ))

        const tools: ReadonlyArray<UpstreamTool | ApiTool> = source.tools

        return { tools, skills: noSkills, specHeaders: source.headers }
      }),
    )

    const now = new Date().toISOString()

    if (Result.isFailure(listed)) {
      const problem = redact(listed.failure.message, token)

      yield* sql.exec(
        "UPDATE connections SET problem = ? WHERE name = ?",
        `${now.slice(0, 16)}: ${problem}`,
        row.name,
      )
      yield* Effect.logWarning(`connection ${row.name}: refresh failed: ${problem}`)

      return { refreshed: false as const, problem }
    }

    const { tools, skills: snapshottedSkills, specHeaders } = listed.success
    const before = new Set((yield* toolsOf(row.name)).map((t) => t.name))

    const listedBefore = new Map(
      (yield* rows<{ name: string; binding: string | null; read_only: number }>(
        "SELECT name, binding, read_only FROM connection_tools WHERE connection = ?",
        row.name,
      )).map((t) => [t.name, t]),
    )

    const known = (tool: UpstreamTool | ApiTool) => {
      const was = listedBefore.get(tool.name)

      return (
        was !== undefined &&
        (!tool.readOnly || was.read_only === 1) &&
        (!("binding" in tool) || was.binding === JSON.stringify(tool.binding))
      )
    }

    const reviewed = (tool: UpstreamTool | ApiTool) =>
      "tags" in tool && tool.tags.some((tag) => picked.includes(tag))

    const held =
      before.size === 0 ? [] : tools.flatMap((t) => (known(t) || reviewed(t) ? [] : [t.name]))

    yield* commit(
      Effect.gen(function* () {
        if (api !== undefined && specHeaders !== undefined) {
          const nextApi = { ...api, headers: { ...api.headers, ...specHeaders } }

          yield* sql.exec(
            "UPDATE connections SET api = ? WHERE name = ?",
            JSON.stringify(nextApi),
            row.name,
          )
        }

        yield* sql.exec("DELETE FROM connection_tools WHERE connection = ?", row.name)

        for (const tool of held) {
          yield* sql.exec(
            "INSERT OR IGNORE INTO connection_tool_marks (connection, tool, mark) VALUES (?, ?, 'disabled')",
            row.name,
            tool,
          )
        }

        for (const tool of tools) {
          yield* sql.exec(
            `INSERT OR REPLACE INTO connection_tools (connection, name, description, input, annotations, read_only, binding)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            row.name,
            tool.name,
            tool.description,
            JSON.stringify(tool.inputSchema),
            JSON.stringify(tool.annotations),
            tool.readOnly ? 1 : 0,
            "binding" in tool ? JSON.stringify(tool.binding) : null,
          )
        }

        yield* sql.exec("DELETE FROM connection_skills WHERE connection = ?", row.name)
        yield* sql.exec("DELETE FROM connection_skill_files WHERE connection = ?", row.name)

        for (const skill of snapshottedSkills) {
          yield* sql.exec(
            `INSERT OR REPLACE INTO connection_skills (connection, uri, name, description, entry)
             VALUES (?, ?, ?, ?, ?)`,
            row.name,
            skill.uri,
            skill.name,
            skill.description,
            JSON.stringify(skill.entry),
          )

          for (const file of skill.files) {
            yield* sql.exec(
              `INSERT OR REPLACE INTO connection_skill_files (connection, uri, mime_type, body, is_text)
               VALUES (?, ?, ?, ?, ?)`,
              row.name,
              file.uri,
              file.mimeType,
              file.bytes,
              file.isText ? 1 : 0,
            )
          }
        }

        yield* sql.exec(
          "UPDATE connections SET refreshed = ?, problem = NULL WHERE name = ?",
          now,
          row.name,
        )
      }),
    )
    yield* Effect.logInfo(
      `connection ${row.name}: listed ${tools.length} tools${held.length === 0 ? "" : `; new (or sent another way) since the last list, held off until an admin turns them on: ${held.join(", ")}`}`,
    )

    return { refreshed: true as const, tools: tools.length, held }
  })

  const viewOf = Effect.fnUntraced(function* (
    row: ConnectionRow,
    person: Person,
    directory: Directory,
    origin: string,
    withInput: boolean,
    listing: Listing,
  ) {
    const { facts, tools: all } = yield* factsOf(row, person, directory, origin)
    const words = listing.search === undefined ? [] : wordsOf(listing.search)

    const tools =
      words.length > 0
        ? all
            .map((t) => {
              const name = plain(t.name)
              const about = plain(firstLine(t.description))

              const score = words.reduce(
                (n, w) => n + (name.includes(w) ? 2 : about.includes(w) ? 1 : 0),
                0,
              )

              return { t, score }
            })
            .filter((m) => m.score > 0)
            .toSorted(
              (a, b) =>
                b.score - a.score ||
                a.t.name.length - b.t.name.length ||
                a.t.name.localeCompare(b.t.name),
            )
            .filter((m, _, ranked) => m.score * 2 >= (ranked[0]?.score ?? 0))
            .slice(0, listing.brief ?? SEARCH_MAX)
            .map((m) => m.t)
        : all.length > listing.past
          ? []
          : all

    const more =
      tools.length === all.length
        ? undefined
        : words.length > 0
          ? `the ${tools.length} of its ${all.length} tools that match "${listing.search ?? ""}" best: search other words for others`
          : `${all.length} tools, too many to list here (tools is empty only for that, not because you can't use them): connections({ connection: "${row.name}", search: "<what you need, like list repos>" }) finds them, with their input schemas`

    const level = levelOf(facts.policy, facts.person)
    const own = facts.person.own
    const credential = judgeCredential(facts, undefined)

    const [asked] = yield* rows<{ want: string }>(
      "SELECT want FROM level_asks WHERE person = ? AND connection = ?",
      person.id,
      row.name,
    )

    const runsAs =
      level.level === "none"
        ? `nothing: your level is none (from ${level.from}), so no call runs, whatever token is set. ${askAdmins(facts, `give you more on ${row.name}`, `bun run workspace access ${row.name} person:${facts.person.email} read`)}`
        : credential.allowed
          ? RUNS_AS[credential.runsAs]
          : credential.message

    const connectFirst =
      !credential.allowed && level.level !== "none" ? credential.connect : undefined

    const view: ConnectionView = {
      connection: row.name,
      url: row.url,
      credential: facts.credential,
      workspaceToken: takesWorkspace(facts.credential)
        ? facts.workspaceToken
          ? "set"
          : "missing"
        : "not used",
      yourToken: takesMine(facts.credential)
        ? facts.person.ownToken
          ? "set"
          : "missing"
        : "not used",
      runsAs,
      level: level.level,
      levelFrom: level.from,
      ownLevel: own.level ?? "all",
      ownOff: [...own.off].toSorted(),
      gets: lower(level.level, own.level ?? "all"),
      toolCount: all.length,
      tools: tools.map((t) => {
        const judged = judgeTool(facts, t.name)

        const why =
          shortWhy(judged, level) ??
          (connectFirst === undefined
            ? undefined
            : `${connectFirst.why === "reconnect" ? "the sign-in stopped working" : "not connected"}: ${connectFirst.url}`)

        const shown = {
          tool: `${row.name}.${t.name}`,
          description: firstLine(t.description),
          readOnly: isRead(facts, t.name),
          usable: judged.allowed && connectFirst === undefined,
          disabled: facts.policy.disabled.has(t.name),
        }

        const explained = why === undefined ? shown : { ...shown, why }

        return (withInput || words.length > 0) && listing.brief === undefined
          ? { ...explained, input: decodeJson(t.input) }
          : explained
      }),
    }

    const listed = more === undefined ? view : { ...view, moreTools: more }
    const kind = apiOf(row)?.kind
    const kinded = kind === undefined ? listed : { ...listed, kind }

    const want = asked === undefined ? undefined : decodeLevel(asked.want)

    const asking =
      want === undefined || RANK[want] <= RANK[level.level] ? kinded : { ...kinded, asked: want }

    const missing =
      takesMine(facts.credential) && !facts.person.ownToken && level.level !== "none"
        ? { ...asking, setYourToken: setTokenHint(row.name, origin, facts.signIn.kind) }
        : asking

    const { workspaceBroken, ownBroken } = facts.signIn

    const reconnect =
      ownBroken !== undefined && takesMine(facts.credential)
        ? `your sign-in stopped working (${ownBroken}): connect it again with ${connectUrl(origin, row.name, "mine")}`
        : workspaceBroken !== undefined && takesWorkspace(facts.credential)
          ? `the workspace's sign-in stopped working (${workspaceBroken}): a workspace admin connects it again with ${connectUrl(origin, row.name, "workspace")}`
          : undefined

    const ownReason =
      ownBroken !== undefined && takesMine(facts.credential)
        ? yield* signins.brokenOf(row.name, person.id)
        : undefined

    const workspaceReason =
      ownReason === undefined && workspaceBroken !== undefined && takesWorkspace(facts.credential)
        ? yield* signins.brokenOf(row.name, "workspace")
        : undefined

    const reason = ownReason ?? workspaceReason

    const reconnectReason =
      reason === undefined
        ? undefined
        : {
            whose: ownReason === undefined ? ("workspace" as const) : ("yours" as const),
            kind: reason.kind,
            at: new Date(reason.at).toISOString(),
          }

    const scopes =
      facts.signIn.kind === "token" ? undefined : yield* signins.scopesShown(row.name, person.id)

    const signed =
      scopes === undefined
        ? missing
        : reconnect === undefined || reconnectReason === undefined
          ? { ...missing, signIn: "oauth" as const, scopes }
          : { ...missing, signIn: "oauth" as const, reconnect, reconnectReason, scopes }

    const linked = connectFirst === undefined ? signed : { ...signed, connect: connectFirst }

    const waiting =
      facts.signIn.kind === "oauth" && (yield* signins.needsApp(row.name, origin))
        ? { ...linked, needsApp: true as const }
        : linked

    const provided = row.provider === null ? waiting : { ...waiting, provider: row.provider }

    const effective = lower(level.level, own.level ?? "all")

    const skillRows =
      effective === "none"
        ? []
        : yield* rows<{ uri: string; name: string; description: string }>(
            "SELECT uri, name, description FROM connection_skills WHERE connection = ? ORDER BY uri",
            row.name,
          )

    const skilled =
      skillRows.length === 0
        ? provided
        : {
            ...provided,
            skills: skillRows.map((s) => ({
              uri: s.uri,
              name: s.name,
              description: firstLine(s.description),
            })),
          }

    return row.problem === null ? skilled : { ...skilled, problem: row.problem }
  })

  return { refresh, viewOf }
}

export type ConnectionsRefreshView = ReturnType<typeof openConnectionsRefreshView>
