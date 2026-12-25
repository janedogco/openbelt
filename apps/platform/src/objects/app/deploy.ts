import { staticWidgetWarnings } from "../../lib/widget.ts"
import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import { matchKey } from "@openbelt/model/rules"
import * as Option from "effect/Option"
import { purgeHost } from "../../lib/cdn.ts"
import type { DirectoryEntry } from "../workspace/directory.ts"
import { sizeOf } from "../../lib/files.ts"
import { launchUrl } from "@openbelt/model/hosts"
import {
  type AppFile,
  type AppTools,
  type CollectionSummary,
  crossOriginIsolatedOf,
  type DatasetName,
  envDataset,
  type FunctionSummary,
  type Json,
  type PublicBlock,
  Refused,
  type WorkspaceId,
} from "@openbelt/model"
import { publicLabel } from "../../lib/public.ts"
import { secretsIn } from "../../lib/publish-secrets.ts"
import {
  appSkill,
  appSkillEntry,
  entryOf,
  filePathOf,
  foldersOf,
  frontmatterByHash,
  SKILL_FILE,
  type SkillEntry,
  skillFileOf,
  skillUri,
} from "../../lib/skills.ts"
import { starterOf } from "../workspace/starters.ts"
import { type DeployRequest, type PromoteUndo, settingsOf } from "./versions.ts"
import { webhookRaces } from "./races.ts"
import { functionPath } from "./functions-protocol.ts"
import type { AppBase, AppDataAccess, AppLive, AppSchedules, AppShots } from "./context.ts"
import type { AppRealtime } from "./realtime.ts"
import {
  APP_SKILL,
  contentType,
  type Dataset,
  decodeJobText,
  decodeOpenbeltJson,
  LISTED_COLLECTIONS,
  publicHides,
  publicOpener,
  SCAN_FILE,
  minifiedSourceIn,
  sdkMisuseIn,
  SEED_CAP,
  servedAt,
  skillSummaries,
  SocketTag,
  workspaceStub,
} from "./shared.ts"

export type DeployOpsDeps = {
  readonly access: () => AppDataAccess
  readonly shots: () => AppShots
  readonly watched: () => AppLive
  readonly realtime: AppRealtime
  readonly schedules: () => AppSchedules
  readonly job: () => Runtime.Callback<Json>
  readonly broadcast: (
    dataset: DatasetName,
    message: Readonly<Record<string, Json>>,
  ) => Effect.Effect<void, never, Runtime.HoldingTurn>
  readonly summaries: (
    data: Dataset,
    version?: string,
  ) => Effect.Effect<Array<CollectionSummary>, never, Runtime.HoldingTurn>
  readonly functionsOf: (
    version: string | undefined,
  ) => Effect.Effect<Array<FunctionSummary>, never, Runtime.HoldingTurn>
  readonly storageFull: (
    trace: string,
  ) => Effect.Effect<string | undefined, never, Runtime.HoldingTurn>
}

export const openDeployOps = (base: AppBase, deps: DeployOpsDeps) => {
  const {
    state,
    sql,
    kv,
    config,
    name,
    workspaceId,
    workspaceOf,
    log,
    runs,
    pageOpened,
    trees,
    opened,
    envVersion,
    hookSecrets,
  } = base

  const { publicHost, purger } = config

  /** The connection tools a version calls (the live one, or a preview environment's): null when there's none. */
  const toolsOf = Effect.fnUntraced(function* (env: string | undefined) {
    const { versions } = deps.access()
    const version = env === undefined ? versions.liveName() : yield* envVersion(env)

    if (version === undefined) return null

    const settings = settingsOf(yield* versions.config(version))

    const tools: AppTools = {
      ...settings.tools,
      ...Object.fromEntries(
        Object.keys(settings.uses ?? {}).map((c) => [`${c}.*`, "viewer" as const]),
      ),
    }

    return tools
  })

  /** The live version's own skills (skills/<name>/ with a SKILL.md whose frontmatter names it), by name. */
  const ownSkills = Effect.fnUntraced(function* () {
    const { versions } = deps.access()
    const current = yield* versions.live()

    if (current === undefined) return []

    const out: Array<SkillEntry> = []

    for (const [folder, inside] of [...foldersOf(current.files).folders].toSorted(([a], [b]) =>
      a.localeCompare(b),
    )) {
      const md = inside.get(SKILL_FILE)

      if (md === undefined) continue

      const front = yield* frontmatterByHash(folder, md.hash, versions.body(md.hash))

      if (front !== undefined) out.push(entryOf(name(), folder, inside, front))
    }

    return out
  })

  const writeAppSkill = Effect.fnUntraced(function* () {
    const { live, versions } = deps.access()
    const settings = settingsOf(yield* versions.config())
    const { origin } = workspaceOf()

    return appSkill({
      app: name(),
      url: URL.canParse(origin) ? launchUrl(origin, name()) : name(),
      description: settings.description ?? "",
      collections: yield* deps.summaries(live),
      functions: yield* deps.functionsOf(undefined),
      uses: Object.keys(settings.uses ?? {}),
      skills: skillSummaries(yield* ownSkills()),
    })
  })

  const appSkillText = Effect.fnUntraced(function* () {
    const { versions } = deps.access()
    const version = (yield* versions.live())?.version ?? ""
    const kept = kv.get<{ readonly version: string; readonly text: string }>(APP_SKILL)

    if (kept?.version === version) return kept.text

    const text = yield* writeAppSkill()

    kv.put(APP_SKILL, { version, text })

    return text
  })

  /** Every skill of the live version: the app's own (OpenBelt's) first, then those in its skills/. None before it's live. */
  const skills = Effect.fnUntraced(function* () {
    const { versions } = deps.access()

    if ((yield* versions.live()) === undefined) return []

    return [yield* appSkillEntry(name(), yield* appSkillText()), ...(yield* ownSkills())]
  })

  /** One file of a skill, by its path after skill://<app>/: undefined when no skill of the live version has it. */
  const skillFile = Effect.fnUntraced(function* (path: string) {
    const { versions } = deps.access()
    const current = yield* versions.live()

    if (current === undefined) return undefined

    const uri = skillUri(name(), path)
    const file = filePathOf(path)

    if (file === undefined)
      return skillFileOf(
        uri,
        contentType(SKILL_FILE),
        new TextEncoder().encode(yield* appSkillText()),
      )

    const folder = path.split("/")[0] ?? ""
    const entry = current.files.get(file)

    if (entry === undefined || !(yield* ownSkills()).some((s) => s.frontmatter.name === folder))
      return undefined

    const bytes = yield* versions.body(entry.hash)

    return bytes === undefined ? undefined : skillFileOf(uri, contentType(file), bytes)
  })

  // Typed here: WorkspaceDO asks for it and AppDO calls WorkspaceDO, so inferring either type would go round in a circle.
  const directoryEntry: () => Effect.Effect<DirectoryEntry, never, Runtime.HoldingTurn> = Effect.fn(
    "AppDO.entry",
  )(function* () {
    const { live, versions } = deps.access()
    const shots = deps.shots()
    const current = yield* versions.live()

    const collections = (yield* deps.summaries(live)).map((c) => ({
      name: c.name,
      about: c.about,
    }))

    kv.put(
      LISTED_COLLECTIONS,
      collections.map((c) => c.name),
    )

    const liveConfig =
      current === undefined ? undefined : settingsOf(yield* versions.config(current.version))

    let snippet: string | null = null
    const indexEntry = current?.files.get("index.html")

    if (indexEntry !== undefined) {
      const bytes = yield* versions.body(indexEntry.hash)

      if (bytes !== undefined) {
        const raw = new TextDecoder().decode(bytes.subarray(0, 16_384))

        const text = raw
          .replaceAll(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
          .replaceAll(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
          .replaceAll(/<[^>]+>/g, " ")
          .replaceAll(/\s+/g, " ")
          .trim()

        if (text !== "") snippet = text.slice(0, 320)
      }
    }

    const shown: DirectoryEntry = {
      widgetFile: current?.files.has("widget.json") ?? false,
      menuFile: current?.files.has("menubar.json") ?? false,
      updated: current === undefined ? null : (current.promotedAt ?? current.deployedAt),
      shot: (yield* shots.taken()) ?? null,
      backgrounds: shots.backgrounds(),
      title: liveConfig?.title ?? null,
      color: (yield* shots.own()) ?? null,
      icon: liveConfig?.icon ?? null,
      category: liveConfig?.category ?? null,
      tags: liveConfig?.tags ?? null,
      snippet,
      tools: Object.keys((yield* toolsOf(undefined)) ?? {}),
      functions: (yield* deps.functionsOf(undefined)).map((f) => ({
        name: f.name,
        about: f.about,
      })),
      collections,
      skills: skillSummaries(yield* ownSkills()),
    }

    return shown
  })

  /** Send the workspace this app's directory entry (what the home page and search show of it), when what it shows changed. */
  const listInWorkspace: () => Effect.Effect<void, never, Runtime.HoldingTurn> = Effect.fnUntraced(
    function* () {
      const workspace = workspaceId()

      if (workspace === undefined) return

      yield* workspaceStub(workspace)
        .list(state.id.toString(), yield* directoryEntry())
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("directory: the workspace didn't take this app's entry", cause),
          ),
        )
    },
  )

  /**
   * The CDN's copies of the app's public files dropped when a version goes live (cdn.ts): one that is public, or the first after one
   * that was (its files must go too). "edge-public" says whether the last live version was.
   */
  const purgeEdge = Effect.fnUntraced(function* () {
    const { versions } = deps.access()
    const origin = kv.get<string>("origin") ?? ""

    if (publicHost === "" || !URL.canParse(origin)) return

    const now = settingsOf(yield* versions.config()).public !== undefined
    const was = kv.get<boolean>("edge-public") === true

    if (now !== was) kv.put("edge-public", now)

    if (now || was)
      yield* purgeHost(
        purger,
        `${publicLabel(name(), new URL(origin).hostname.split(".")[0] ?? "")}.${publicHost}`,
      )
  })

  /**
   * The operator's line when a public version goes live: its address on the public host, for alerts on new public
   * pages (anyone can put one up once sign-ups are open). Not in the app's own log: it says nothing the owner didn't do.
   */
  const notePublic = Effect.fnUntraced(function* (version: string) {
    const { versions } = deps.access()
    const origin = kv.get<string>("origin") ?? ""

    if (publicHost === "" || !URL.canParse(origin)) return

    if (settingsOf(yield* versions.config()).public === undefined) return

    const host = `${publicLabel(name(), new URL(origin).hostname.split(".")[0] ?? "")}.${publicHost}`

    const ws = workspaceId()

    const line = Effect.logInfo(`public app: ${host} is live at version ${version}`).pipe(
      Effect.annotateLogs({ app: name() }),
    )

    yield* ws === undefined ? line : line.pipe(Effect.annotateLogs("workspace", ws))
  })

  const unbookEnv: (env: string) => Effect.Effect<void, never, Runtime.HoldingTurn> =
    Effect.fnUntraced(function* (env: string) {
      const job = deps.job()

      yield* runs.forgetEnv(env)
      yield* base.appCache.dropEnv(env)

      const booked = yield* (yield* sql.exec<{ booking: string }>(
        "SELECT booking FROM laters WHERE env = ?",
        env,
      )).toArray()

      for (const one of booked) yield* job.cancel(`later:${one.booking}`).pipe(Effect.orDie)

      yield* sql.exec("DELETE FROM laters WHERE env = ?", env)

      const triggered = yield* job.pending(`data:${env}:`)

      for (const one of triggered) {
        yield* job.cancel(one.id).pipe(Effect.orDie)

        const tree = Option.flatMap(decodeJobText(one.payload), (j) => Option.fromNullishOr(j.tree))

        if (Option.isSome(tree)) yield* trees.settled(tree.value, one.id)
      }

      const workspace = workspaceId()

      const gone = yield* (yield* sql.exec<{ id: string; size: number }>(
        "DELETE FROM files WHERE env = ? RETURNING id, size",
        env,
      )).toArray()

      if (workspace !== undefined && gone.length > 0) {
        const self = state.id.toString()

        yield* Runtime.away(
          Effect.forEach(
            gone,
            (file) =>
              Effect.tryPromise(() =>
                Runtime.fileStore.remove(`${workspace}/${self}/${file.id}`),
              ).pipe(
                Effect.tapError(() => Effect.sync(() => Runtime.recordFileStoreError("remove"))),
                Effect.ignore,
              ),
            { concurrency: 8 },
          ),
        )
        yield* workspaceStub(workspace).filesRelease(
          self,
          gone.reduce((n, f) => n + f.size, 0),
        )
        yield* log(
          "info",
          "-",
          `files of ${env} deleted with it: ${gone.length} (${sizeOf(gone.reduce((n, f) => n + f.size, 0))})`,
        )
      }
    })

  const resetEnv = Effect.fn("AppDO.resetEnv")(function* (env: string, trace: string) {
    const { envData } = deps.access()

    if ((yield* envVersion(env)) === undefined) return { deleted: 0 }

    const result = yield* (yield* envData(env)).reset("preview_reset", trace)

    yield* unbookEnv(env)

    yield* deps.watched().aggregatesChanged(env)
    yield* deps.broadcast(envDataset(env), { type: "reload", version: null })

    return result
  })

  const dropEnv = Effect.fn("AppDO.dropEnv")(function* (env: string, why: string, trace: string) {
    const { envData } = deps.access()

    if ((yield* envVersion(env)) === undefined) return { deleted: 0 }

    const result = yield* (yield* envData(env)).drop(why, trace)
    const targetDataset = envDataset(env)

    yield* unbookEnv(env)
    opened.delete(env)
    hookSecrets.dropEnv(env)
    yield* sql.exec("DELETE FROM environments WHERE env = ?", env)
    yield* deps.watched().aggregatesChanged(env)
    yield* deps.broadcast(targetDataset, { type: "reload", version: null })

    // Immediately detach realtime rooms and close every socket bound to the dropped preview so recreating
    // a preview with the same name can never inherit stale subscribers.
    const watched = deps.watched()

    for (const open of yield* state.getWebSockets()) {
      const tag = yield* open
        .getAttachment(SocketTag)
        .pipe(Effect.orElseSucceed(() => ({ dataset: "live", viewer: null })))

      if (tag.dataset === targetDataset) {
        deps.realtime.detach(open)
        yield* watched.closed(open)
        yield* open.close(4403, "preview dropped")
      }
    }

    base.revokeWaiters((w) => w.dataset === targetDataset)

    return result
  })

  /**
   * `version` runs in preview `env` (it ran `there`): its open pages reload, and with `seed` live data is copied in when the
   * environment's is empty. What seeding did, or undefined without `seed`.
   */
  const intoEnv = Effect.fnUntraced(function* (
    app: string,
    env: string,
    there: string | undefined,
    version: string,
    seed: boolean,
    trace: string,
  ) {
    const { versions, envData } = deps.access()

    yield* sql.exec(
      "INSERT INTO environments (env, version) VALUES (?, ?) ON CONFLICT (env) DO UPDATE SET version = excluded.version",
      env,
      version,
    )

    if (there !== version) {
      yield* deps.watched().aggregatesChanged(env)
      yield* deps.broadcast(envDataset(env), {
        type: "reload",
        version,
        ...(yield* versions.patch(there ?? null, version)),
      })
    }

    if (!seed) return undefined

    const data = yield* envData(env)

    if ((yield* data.size()) > 0)
      return {
        docs: 0,
        capped: false,
        skipped: `${app} already has data in "${env}", so nothing was copied (seed copies once, into empty data). preview_reset({ env: "${env}", app: "${app}" }) empties it; deploy with seed again to copy live data in.`,
      }

    const full = yield* deps.storageFull(trace)

    if (full !== undefined)
      return { docs: 0, capped: false, skipped: `nothing was copied: ${full}` }

    const seeded = yield* data.seed("live", SEED_CAP, trace).pipe(
      Effect.catchTag("Refused", (e) =>
        Effect.succeed({
          docs: 0,
          capped: false,
          skipped: `nothing was copied: ${e.message}`,
        }),
      ),
    )

    yield* deps.watched().aggregatesChanged(env)
    yield* deps.broadcast(envDataset(env), { type: "reload", version: null })

    return seeded
  })

  const deploy = Effect.fn("AppDO.deploy")(function* (
    app: string,
    request: DeployRequest,
    seed: boolean,
    where?: { readonly workspace: WorkspaceId; readonly origin: string },
  ) {
    const { versions } = deps.access()

    kv.put("name", app)

    if (where !== undefined) {
      kv.put("workspace", where.workspace)
      kv.put("origin", where.origin)
    }

    const env = request.env

    if (env === undefined) return yield* versions.deploy(request)

    const there = yield* envVersion(env)

    const deployed = yield* versions.deploy({
      ...request,
      seedLive: seed && (yield* (yield* deps.access().envData(env)).size()) === 0,
      base: request.base ?? (request.keepOthers || request.edits.length > 0 ? there : undefined),
    })

    const result = { ...deployed, previous: there ?? null }
    const seeded = yield* intoEnv(app, env, there, deployed.version, seed, request.trace)

    return seeded === undefined ? result : { ...result, seeded }
  })

  /**
   * An existing version, as it is, into a preview environment (the panel's History): no new version, so its date and place
   * in History stay. Its data there is emptied and live data copied in again, so each preview is of today's live data.
   */
  const preview = Effect.fn("AppDO.preview")(function* (
    app: string,
    env: string,
    version: string,
    by: string,
    trace: string,
  ) {
    const { versions, envData } = deps.access()

    if ((yield* versions.get(version)) === undefined)
      return yield* new Refused({
        message: `${app} has no version "${version}" any more (it keeps its last 20). Reload the panel.`,
      })

    const there = yield* envVersion(env)

    yield* versions.guardRules(settingsOf(yield* versions.config(version)))

    if (there !== undefined) yield* (yield* envData(env)).reset("history_preview", trace)

    const seeded = yield* intoEnv(app, env, there, version, true, trace)

    yield* log(
      "info",
      trace,
      `version ${version} into preview ${env} as it is (was ${there ?? "none"}), by ${by}`,
    )

    return { version, previous: there ?? null, seeded: seeded ?? null }
  })

  const restore = Effect.fn("AppDO.restore")(function* (
    previous: string | null,
    trace: string,
    undo?: PromoteUndo,
  ) {
    const { versions } = deps.access()

    yield* versions.restore(previous, trace, undo)

    if (previous === null) {
      yield* deps.broadcast("live", { type: "reload", version: null })
      yield* deps.watched().aggregatesChanged(undefined)
      yield* deps.schedules().sync(trace)
      yield* listInWorkspace()
      yield* purgeEdge()
    }
  })

  const disconnect = Effect.fn("AppDO.disconnect")(function* (
    email: string,
    why: string,
    kind: "removed" | "regrouped" | "signed_out" = "removed",
  ) {
    const watched = deps.watched()
    let closed = 0

    for (const open of yield* state.getWebSockets()) {
      const tag = yield* open
        .getAttachment(SocketTag)
        .pipe(Effect.orElseSucceed(() => ({ dataset: "live", viewer: null })))

      if (tag.viewer === email) {
        deps.realtime.detach(open)
        yield* watched.closed(open)
        // A close reason is at most 123 bytes.
        yield* kind === "regrouped"
          ? open.close(4409, "groups changed: reconnect")
          : open.close(4403, kind === "removed" ? "removed from the workspace" : "signed out")
        closed += 1
      }
    }

    base.revokeWaiters((w) => w.viewer === email)

    if (closed > 0) yield* log("info", "-", `closed ${closed} pages of ${email}: ${why}`)

    return closed
  })

  const disconnectExcept = Effect.fn("AppDO.disconnectExcept")(function* (
    allowedEmails: ReadonlyArray<string>,
    why: string,
  ) {
    const allowed = new Set(allowedEmails)
    const watched = deps.watched()
    let closed = 0

    for (const open of yield* state.getWebSockets()) {
      const tag = yield* open
        .getAttachment(SocketTag)
        .pipe(Effect.orElseSucceed(() => ({ dataset: "live", viewer: null })))

      const audience = "audience" in tag ? tag.audience : "workspace"
      const via = "via" in tag && tag.via !== undefined ? tag.via : "page"

      if (
        audience === "public" ||
        via !== "page" ||
        tag.viewer === null ||
        !allowed.has(tag.viewer)
      ) {
        deps.realtime.detach(open)
        yield* watched.closed(open)
        yield* open.close(4403, "app is now private")
        closed += 1
      }
    }

    base.revokeWaiters(
      (w) =>
        w.audience === "public" || w.via !== "page" || w.viewer === null || !allowed.has(w.viewer),
    )

    if (closed > 0) yield* log("info", "-", `closed ${closed} pages: ${why}`)

    return closed
  })

  /** A starter just added (starters.ts): its picture made ahead, when it has a current one, else one taken soon. */
  const starterPicture = Effect.fn("AppDO.starterPicture")(function* (
    starter: string,
    root: string,
  ) {
    const shots = deps.shots()
    const found = starterOf(starter)
    const picture = found?.picture

    if (found !== undefined && picture?.kind === "current")
      yield* shots.given(root, picture.light, picture.dark, found.color)
    else yield* shots.soon(root)
  })

  const listing = Effect.fn("AppDO.listing")(function* () {
    const { live } = deps.access()

    return {
      collections: yield* deps.summaries(live),
      functions: yield* deps.functionsOf(undefined),
      skills: skillSummaries(yield* ownSkills()),
    }
  })

  const skillsMethod = Effect.fn("AppDO.skills")(function* () {
    return yield* skills()
  })

  const skillFileMethod = Effect.fn("AppDO.skillFile")(function* (path: string) {
    return (yield* skillFile(path)) ?? null
  })

  const sourceWarnings = Effect.fn("AppDO.sourceWarnings")(function* (
    version: string,
    changed: ReadonlyArray<string>,
  ) {
    const { versions } = deps.access()
    const files = (yield* versions.get(version))?.files ?? new Map<string, never>()
    const found: Array<string> = []

    const widget = files.get("widget.json")

    if (widget !== undefined) {
      const bytes = yield* versions.body(widget.hash)

      if (bytes !== undefined)
        found.push(...staticWidgetWarnings(name(), new TextDecoder().decode(bytes)))

      if (files.has("functions/widget.js"))
        found.push(
          "widget.json takes precedence over functions/widget.js on iPhone. Remove widget.json to show dynamic data.",
        )
    } else if (files.has("functions/widget.js")) {
      found.push(
        'Preview all sizes with check_app using path "_widget-preview" in this environment. Test the iPhone widget with call_function using function "widget" and inputs [{family:"small"},{family:"medium"},{family:"large"}] in the same environment. See docs({page:"apps",section:"iPhone widgets"}).',
      )
    }

    for (const path of changed) {
      const entry = files.get(path)

      if (entry === undefined || !/\.(?:html?|css|m?js)$/i.test(path)) continue

      const bytes = yield* versions.body(entry.hash)

      if (bytes === undefined) continue

      const text = new TextDecoder().decode(bytes)

      if (/\.(?:html?|m?js)$/i.test(path)) {
        for (const problem of sdkMisuseIn(path, text)) found.push(problem)
      }

      for (const problem of minifiedSourceIn(path, text)) found.push(problem)
    }

    return { warnings: found, widget: widget !== undefined || files.has("functions/widget.js") }
  })

  const racesMethod = Effect.fn("AppDO.webhookRaces")(function* (version: string) {
    const { versions } = deps.access()
    const settings = settingsOf(yield* versions.config(version))
    const files = (yield* versions.get(version))?.files ?? new Map<string, never>()
    const codes = new Map<string, string>()

    for (const fn of Object.keys(settings.functions ?? {})) {
      const entry = files.get(functionPath(fn))
      const bytes = entry === undefined ? undefined : yield* versions.body(entry.hash)

      if (bytes !== undefined) codes.set(fn, new TextDecoder().decode(bytes))
    }

    return webhookRaces(settings, codes)
  })

  /**
   * `change` as the live openbelt.json's "public", deployed by `by` as a new live version with nothing else changed: who can
   * view the app and what visitors can use, from its panel. A block replaces it, null takes it out, and "open" makes the app
   * public with its pages and files only unless it already is. Null when it already says that.
   */
  const publish = Effect.fn("AppDO.publish")(function* (
    change: PublicBlock | null | "open",
    by: string,
    trace: string,
  ) {
    const { versions } = deps.access()
    const current = yield* versions.live()

    if (current === undefined)
      return yield* new Refused({ message: "it has no live version yet: deploy it first" })

    const [written] = current.files.has("openbelt.json")
      ? (yield* versions.contents(undefined, ["openbelt.json"], undefined)).files
      : []

    const parsed = decodeOpenbeltJson(written?.content ?? "{}")

    if (Option.isNone(parsed))
      return yield* new Refused({
        message:
          "its openbelt.json isn't a JSON object, so it wasn't changed: fix it with a deploy",
      })

    const { public: was, ...rest } = parsed.value

    if (change === "open" && was !== undefined) return null

    const block = change === "open" ? {} : change
    const settings = settingsOf(yield* versions.config())
    const held = new Set((yield* deps.summaries(deps.access().live)).map((c) => c.name))

    // The panel offers every collection that holds documents. One openbelt.json never listed is listed now, as "public" needs.
    const unlisted = Object.keys(block?.collections ?? {}).filter(
      (key) =>
        held.has(key) &&
        matchKey(settings.collections ?? {}, key) === undefined &&
        matchKey(settings.rules ?? {}, key) === undefined,
    )

    const listed =
      unlisted.length === 0
        ? rest
        : {
            ...rest,
            collections: Object.assign(
              {},
              rest["collections"],
              Object.fromEntries(unlisted.map((key) => [key, `the app's ${key}`])),
            ),
          }

    const next = block === null ? rest : { public: block, ...listed }

    if (JSON.stringify(was ?? null) === JSON.stringify(block)) return null

    return yield* versions.deploy({
      files: [{ path: "openbelt.json", content: `${JSON.stringify(next, null, 2)}\n` }],
      keepOthers: true,
      remove: [],
      edits: [],
      base: current.version,
      env: undefined,
      by,
      trace,
      // The panel's change, by a signed-in person.
      reach: true,
    })
  })

  /**
   * Whether a browser opening `path` on the public host gets it under the OpenBelt bar: the live version is public, its "bar"
   * isn't false, and `path` is one of its pages, as publicFile would serve it. If so the visit is counted here, with where it
   * came from, as that page's own open would be; a path that isn't a page gets the 404 itself, counted as nothing.
   */
  const publicPage = Effect.fn("AppDO.publicPage")(function* (
    path: string,
    address: string | undefined,
    agent: string,
    referer: string | undefined,
    host: string,
  ) {
    const { versions } = deps.access()
    const version = versions.liveName()

    if (version === undefined) return { framed: false as const, isolated: false }

    const cfg = settingsOf(yield* versions.config())
    const block = cfg.public

    if (block === undefined || block.bar === false)
      return { framed: false as const, isolated: false }

    const manifest = yield* versions.get(version)
    const filename = path === "" || path.endsWith("/") ? `${path}index.html` : path

    const served =
      manifest === undefined || publicHides(filename)
        ? undefined
        : servedAt(path, (f) => !publicHides(f) && manifest.files.has(f), true)

    if (
      served === undefined ||
      "moved" in served ||
      !contentType(served.file).startsWith("text/html")
    )
      return { framed: false as const, isolated: false }

    yield* pageOpened(publicOpener(address, agent, referer, host))

    return { framed: true as const, isolated: crossOriginIsolatedOf(cfg) }
  })

  /** Whether the live version is public (openbelt.json "public"): the public host's old names move only for one that is. */
  const published = Effect.fn("AppDO.published")(function* () {
    const { versions } = deps.access()

    return (
      versions.liveName() !== undefined && settingsOf(yield* versions.config()).public !== undefined
    )
  })

  /** Keys written into the live version's files (lib/publish-secrets.ts secretsIn): what making it public, and so remixable, would hand out. */
  const secretsFound = Effect.fn("AppDO.secretsFound")(function* () {
    const { versions } = deps.access()
    const current = yield* versions.live()

    if (current === undefined) return []

    const files: Array<AppFile> = []

    for (const [path, entry] of current.files) {
      if (entry.size > SCAN_FILE) continue

      const [text] = (yield* versions.contents(current.version, [path], undefined)).files

      if (text?.content !== undefined) files.push({ path, content: text.content })
    }

    return secretsIn(files)
  })

  const tools = Effect.fn("AppDO.tools")(function* (env: string | undefined) {
    return yield* toolsOf(env)
  })

  return {
    skills,
    directoryEntry,
    listInWorkspace,
    purgeEdge,
    notePublic,
    resetEnv,
    dropEnv,
    deploy,
    preview,
    restore,
    disconnect,
    disconnectExcept,
    starterPicture,
    listing,
    skillsMethod,
    skillFileMethod,
    sourceWarnings,
    webhookRaces: racesMethod,
    publish,
    publicPage,
    published,
    secretsFound,
    tools,
  }
}
