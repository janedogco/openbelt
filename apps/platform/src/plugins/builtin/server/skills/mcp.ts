import { Refused } from "@openbelt/model"
import * as Runtime from "@openbelt/runtime"
import { McpSchema, McpServer, Tool, Toolkit } from "effect/ai"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import {
  CONNECTION_NAMESPACE,
  parseSkillUri,
  SKILL_FILE,
  type SkillEntry,
  type SkillFile,
} from "../../../../lib/skills.ts"
import AppDO from "../../../../objects/app/index.ts"
import {
  cli,
  newTrace,
  remote,
  SKILL_PAGE,
  skillError,
  skillResult,
  type SkillResult,
  Traced,
} from "../../../../objects/mcp/remote.ts"
import WorkspaceDO from "../../../../objects/workspace/index.ts"
import type { McpPackHost, McpToolPack, SkillRpcRequest } from "../../../contracts/index.ts"

const OWN_SKILL_APPS = 20

const SkillsTool = Tool.make("skills", {
  description:
    "The workspace's skills (Agent Skills: a SKILL.md of instructions and the files it refers to). Every app has one OpenBelt writes, skill://<app>/SKILL.md, on how to use its data and functions; an app can ship more in skills/<name>/ (docs page apps, Skills). With no uri, lists them; with uri, reads that SKILL.md or one of its files. MCP clients that support skills load the same ones themselves.",
  parameters: Schema.Struct({
    uri: Schema.optionalKey(Schema.String).annotate({
      description:
        'A skill\'s SKILL.md or one of its files, e.g. "skill://expenses/SKILL.md" or "skill://expenses/file-expense/references/policy.md"',
    }),
    cursor: Schema.optionalKey(Schema.String).annotate({
      description: "The next page of the list, from the last one's end",
    }),
  }),
  success: Traced({
    skills: Schema.Array(
      Schema.Struct({
        uri: Schema.String,
        name: Schema.String,
        description: Schema.String,
        files: Schema.Number,
      }),
    ).annotate({ description: "The listed skills (empty when you read one)" }),
    next: Schema.NullOr(Schema.String).annotate({
      description: "The cursor for the next page of the list, or null",
    }),
    file: Schema.NullOr(
      Schema.Struct({
        uri: Schema.String,
        mimeType: Schema.String,
        text: Schema.NullOr(Schema.String).annotate({ description: "The file, when it's text" }),
        base64: Schema.NullOr(Schema.String).annotate({
          description: "The file's bytes, when it isn't text",
        }),
        files: Schema.Array(Schema.String).annotate({
          description: "For a SKILL.md, its skill's other files: read each by its uri",
        }),
      }),
    ).annotate({ description: "The file read (null when listing)" }),
    note: Schema.String,
  }),
  failure: Refused,
}).annotate(Tool.Readonly, true)

const SkillsToolkit = Toolkit.make(
  SkillsTool.annotate(
    Tool.Meta,
    cli(["skills [uri]", "The workspace's skills, or one skill's text"]),
  ),
)

const openSkillsPack = Effect.fn("plugin.skills.open")(function* (host: McpPackHost) {
  const apps = yield* AppDO
  const workspaces = yield* WorkspaceDO
  const { caller, outsideApps, unlisted, checkAppAccess } = host
  const workspace = () => workspaces.getByName(caller().workspace)

  const skillsOf = (id: string, app: string) =>
    apps
      .getByName(id)
      .skills()
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(`skills of ${app} didn't load`, cause).pipe(
            Effect.as<ReadonlyArray<SkillEntry>>([]),
          ),
        ),
      )

  const listSkills = Effect.fnUntraced(function* (cursor: string | undefined) {
    const offset = cursor === undefined ? 0 : Number(cursor)

    if (!Number.isSafeInteger(offset) || offset < 0)
      return yield* new Refused({
        message: `"${cursor}" isn't a cursor this server gave: list again without one`,
      })

    const own =
      offset === 0
        ? (yield* workspace().ownApps(caller().user, OWN_SKILL_APPS)).filter(
            (r) => !unlisted(r.name),
          )
        : []

    const skilled = yield* workspace().skilledApps(
      caller().person,
      offset,
      SKILL_PAGE + 1,
      caller().apps,
    )

    const [owned, shipped] = yield* Runtime.away(
      Effect.all([
        Effect.forEach(
          own,
          (r) => Effect.map(skillsOf(r.id, r.name), (entries) => entries.slice(0, 1)),
          { concurrency: 8 },
        ),
        Effect.forEach(
          skilled.slice(0, SKILL_PAGE),
          (r) => Effect.map(skillsOf(r.id, r.name), (entries) => entries.slice(1)),
          { concurrency: 8 },
        ),
      ]),
    )

    const connSkills =
      offset === 0 && caller().apps === "every"
        ? (yield* remote(workspace().connectionSkills(caller().person, caller().origin)).pipe(
            Effect.orElseSucceed(() => []),
          )).map((item) => item.entry)
        : []

    const seen = new Set<string>()

    const skills = [...connSkills, ...owned.flat(), ...shipped.flat()].filter((e) =>
      seen.has(e.uri) ? false : (seen.add(e.uri), true),
    )

    return {
      skills,
      next: skilled.length > SKILL_PAGE ? String(offset + SKILL_PAGE) : undefined,
    }
  })

  const skillAt = Effect.fnUntraced(function* (uri: string) {
    const at = parseSkillUri(uri)

    if (at === undefined)
      return yield* new Refused({
        message: `"${uri}" isn't a skill's URI: they look like skill://<app>/SKILL.md or skill://<app>/<skill>/SKILL.md`,
      })

    if (unlisted(at.app)) return yield* outsideApps(at.app)

    const found = yield* workspace().appStanding(at.app, caller().person, caller().apps)

    if (found === null)
      return yield* new Refused({
        message: `there's no app "${at.app}" in ${caller().workspaceName}, so no skill at ${uri}; skills lists those there are`,
      })

    if (!found.reached) return yield* outsideApps(at.app)

    yield* checkAppAccess(
      at.app,
      found.standing,
      found.groups,
      "open",
      undefined,
      "read its skills",
    )

    return { ...at, record: found.record }
  })

  const getSkill = Effect.fnUntraced(function* (uri: string) {
    const parsed = parseSkillUri(uri)

    if (parsed?.app === CONNECTION_NAMESPACE) {
      if (caller().apps !== "every")
        return yield* new Refused({
          message: `this agent is limited to specific apps and can't read connection skill ${uri}`,
        })

      const list = yield* remote(workspace().connectionSkills(caller().person, caller().origin))
      const found = list.find((item) => item.entry.uri === uri)

      if (found === undefined)
        return yield* new Refused({
          message: `no accessible connection skill at ${uri}: skills lists the ones you may read`,
        })

      return found.entry
    }

    const { record } = yield* skillAt(uri)
    const found = (yield* apps.getByName(record.id).skills()).find((e) => e.uri === uri)

    if (found === undefined)
      return yield* new Refused({
        message: `${record.name} has no skill at ${uri}: app_info({ app: "${record.name}" }) lists its skills`,
      })

    return found
  })

  const readSkill = Effect.fnUntraced(function* (uri: string) {
    const parsed = parseSkillUri(uri)

    if (parsed?.app === CONNECTION_NAMESPACE) {
      if (caller().apps !== "every")
        return yield* new Refused({
          message: `this agent is limited to specific apps and can't read connection skill ${uri}`,
        })

      return yield* remote(workspace().connectionSkillRead(caller().person, caller().origin, uri))
    }

    const { record, path } = yield* skillAt(uri)
    const file: SkillFile | null = yield* apps.getByName(record.id).skillFile(path)

    if (file === null)
      return yield* new Refused({
        message: `${record.name} has no skill file at ${uri}: a skill's files are listed in its entry (skills/get, or the skills tool with its SKILL.md's uri)`,
      })

    return file
  })

  const answerSkills = Effect.fnUntraced(function* (rpc: SkillRpcRequest) {
    const uri = rpc.params?.uri ?? ""

    const done = yield* Match.value(rpc.method).pipe(
      Match.when("skills/list", () =>
        Effect.map(listSkills(rpc.params?.cursor), ({ skills, next }): SkillResult =>
          next === undefined ? { skills } : { skills, nextCursor: next },
        ),
      ),
      Match.when("skills/get", () =>
        Effect.map(getSkill(uri), (skill): SkillResult => ({ skill })),
      ),
      Match.when("resources/read", () =>
        Effect.map(readSkill(uri), (file): SkillResult => ({ contents: [file] })),
      ),
      Match.exhaustive,
      Effect.result,
    )

    return Result.match(done, {
      onSuccess: (result) => skillResult(rpc.id, result),
      onFailure: (e) => skillError(rpc.id, -32602, e.message),
    })
  })

  const skillTemplate =
    McpServer.resource`skill://${McpSchema.param("app", Schema.String)}/SKILL.md`({
      name: "app skill",
      description:
        "How to use an app: its data, its functions and its own skills (OpenBelt writes it for every app)",
      mimeType: "text/markdown",
      content: (uri) =>
        readSkill(uri).pipe(Effect.map((file) => ("text" in file ? file.text : ""))),
    })

  const handlers = SkillsToolkit.toLayer({
    skills: Effect.fn("tool.skills")(function* ({
      uri,
      cursor,
    }: typeof SkillsTool.parametersSchema.Type) {
      if (uri === undefined) {
        const { skills: listed, next } = yield* listSkills(cursor)

        return {
          skills: listed.map((k) => ({
            uri: k.uri,
            name: k.frontmatter.name,
            description: k.frontmatter.description,
            files: k.resources.length,
          })),
          next: next ?? null,
          file: null,
          note: `${listed.length === 0 ? "None listed: no app ships a skill in skills/, and you have no apps of your own. " : "skills({ uri }) reads one. "}Every app has its own skill on how to use it, listed or not: skills({ uri: "skill://<app>/SKILL.md" }).`,
          trace: newTrace(),
        }
      }

      const read = yield* readSkill(uri)

      const entry = uri.endsWith(`/${SKILL_FILE}`)
        ? yield* getSkill(uri).pipe(Effect.option)
        : Option.none()

      const files = Option.match(entry, {
        onNone: () => [],
        onSome: (e) => e.resources.filter((r) => r.uri !== uri).map((r) => r.uri),
      })

      return {
        skills: [],
        next: null,
        file: {
          uri,
          mimeType: read.mimeType,
          text: "text" in read ? read.text : null,
          base64: "blob" in read ? read.blob : null,
          files,
        },
        note:
          files.length === 0
            ? "Follow it as written; a relative link in it is a file of the same skill (skills({ uri }) with its skill:// URI)."
            : "Follow it as written; read one of its files with skills({ uri }) when it says to.",
        trace: newTrace(),
      }
    }),
  })

  return {
    layer: Layer.mergeAll(
      Layer.effectDiscard(McpServer.registerToolkit(SkillsToolkit)).pipe(Layer.provide(handlers)),
      skillTemplate,
    ),
    answerSkills,
  }
})

export const skillsMcpPack: McpToolPack = {
  id: "skills",
  toolNames: ["skills"],
  readonlyToolNames: ["skills"],
  skillsExtension: true,
  open: openSkillsPack,
}
