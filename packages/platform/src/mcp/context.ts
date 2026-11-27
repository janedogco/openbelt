import * as http from "node:http"
import * as https from "node:https"
import { isIP } from "node:net"
import type { Readable } from "node:stream"
import * as zlib from "node:zlib"
import ApexDO, { APEX } from "../apex.ts"
import AppDO, { joinHint } from "../app.ts"
import { Checker, type Person } from "../check.ts"
import { type Action, actorFor, type Caller, can } from "../door.ts"
import { openExecute } from "../execute.ts"
import { sizeOf, UPLOADS } from "../files.ts"
import { guideFor } from "../guide.ts"
import { connectionLabel } from "../home.ts"
import { appOrigin, appUrl, frameUrl } from "../hosts.ts"
import {
  type AgentConnections,
  type AgentLevel,
  type AppConfig,
  type AppFile,
  connectionsOf,
  decodeAgentApps,
  goesTo,
  grantFor,
  grantRefusal,
  type Held,
  levelOf,
  levelRefusal,
  notInApps,
  onApps,
  privateApp,
  type PublicView,
  Refused,
  storedApps,
  testEmail,
  testName,
} from "../model.ts"
import { PUBLIC_HOST, publicUrl, reachesOf } from "../public.ts"
import * as Runtime from "../runtime/index.ts"
import { SIGNIN } from "../session.ts"
import { type SkillEntry } from "../skills.ts"
import { openTasks } from "../tasks.ts"
import { REACH, type ResolvedPublic, resolvePublic, urlProblem } from "../upstream.ts"
import WorkspaceDO from "../workspace.ts"
import { openWorkspaceNames } from "../workspace-names.ts"
import {
  codePath,
  DEPLOYS_KEY,
  DEPLOYS_PER_HOUR,
  decodeWorkspaceId,
  decodeWorkspaceName,
  ENVS_NAMED,
  envOf,
  reachOf,
  remote,
  testActor,
  testPeopleIn,
  toolPath,
} from "./remote.ts"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import * as Predicate from "effect/Predicate"
import * as Redacted from "effect/Redacted"

class FileTooLargeError extends Error {
  override readonly name = "FileTooLargeError"
}

const noop = () => {}

const pinnedGet = (
  url: string,
  pinned: ResolvedPublic | undefined,
  maxBytes: number,
  signal: AbortSignal,
): Promise<Response> =>
  new Promise((resolve, reject) => {
    const parsed = new URL(url)
    const isHttps = parsed.protocol === "https:"
    const bareHost = parsed.hostname.replace(/^\[|\]$/g, "")
    const servername = isIP(bareHost) === 0 ? bareHost : undefined

    const lookup: http.RequestOptions["lookup"] =
      pinned === undefined
        ? undefined
        : (_host, opts, cb) => {
            if (Predicate.isFunction(opts)) {
              opts(null, pinned.address, pinned.family)

              return
            }

            if (opts.all) {
              cb(null, [{ address: pinned.address, family: pinned.family }])

              return
            }

            cb(null, pinned.address, pinned.family)
          }

    const baseHeaders = {
      "user-agent": "OpenBelt-Files/1 (+https://openbelt.com)",
      "accept-encoding": "gzip, deflate, br",
    }

    const onResponse = (res: http.IncomingMessage) => {
      const status = res.statusCode ?? 502
      const headers = new Headers()

      for (const [k, v] of Object.entries(res.headers)) {
        if (v === undefined) continue

        if (Array.isArray(v)) for (const item of v) headers.append(k, item)
        else headers.set(k, v)
      }

      if (status === 204 || status === 304 || (status >= 300 && status < 400)) {
        res.resume()
        resolve(new Response(null, { status, headers }))

        return
      }

      const encoding = (headers.get("content-encoding") ?? "").toLowerCase().trim()
      const maxOutputLength = maxBytes + 1

      let bodyStream: Readable = res

      if (encoding === "gzip" || encoding === "x-gzip")
        bodyStream = res.pipe(zlib.createGunzip({ maxOutputLength }))
      else if (encoding === "deflate")
        bodyStream = res.pipe(zlib.createInflate({ maxOutputLength }))
      else if (encoding === "br")
        bodyStream = res.pipe(zlib.createBrotliDecompress({ maxOutputLength }))

      if (bodyStream !== res) res.on("error", (err) => bodyStream.destroy(err))

      let closed = false
      let totalBytes = 0

      const webStream = new ReadableStream<Uint8Array>({
        start(controller) {
          const detach = () => {
            bodyStream.off("data", onData)
            bodyStream.off("end", onEnd)
            bodyStream.off("error", onError)
            bodyStream.on("error", noop)
            res.on("error", noop)
          }

          const onData = (chunk: Buffer | Uint8Array) => {
            if (closed) return

            totalBytes += chunk.byteLength

            if (totalBytes > maxBytes) {
              closed = true
              detach()
              controller.error(new FileTooLargeError())
              bodyStream.destroy()
              res.destroy()

              return
            }

            controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength))

            if ((controller.desiredSize ?? 0) <= 0) bodyStream.pause()
          }

          const onEnd = () => {
            if (closed) return

            closed = true
            detach()
            controller.close()
          }

          const onError = (err: Error) => {
            if (closed) return

            closed = true
            detach()
            controller.error(err)
            res.destroy()
          }

          bodyStream.on("data", onData)
          bodyStream.on("end", onEnd)
          bodyStream.on("error", onError)
        },
        pull() {
          if (!closed) bodyStream.resume()
        },
        cancel() {
          closed = true
          bodyStream.removeAllListeners("data")
          bodyStream.removeAllListeners("end")
          bodyStream.removeAllListeners("error")
          bodyStream.on("error", noop)
          res.on("error", noop)
          bodyStream.destroy()
          res.destroy()
        },
      })

      resolve(new Response(webStream, { status, headers }))
    }

    const httpsOpts: https.RequestOptions = {
      method: "GET",
      headers: baseHeaders,
      lookup,
      signal,
    }

    if (servername !== undefined) httpsOpts.servername = servername

    const req = isHttps
      ? https.request(parsed, httpsOpts, onResponse)
      : http.request(
          parsed,
          {
            method: "GET",
            headers: baseHeaders,
            lookup,
            signal,
          },
          onResponse,
        )

    req.on("error", reject)
    req.end()
  })

export const openMcpOuter = Effect.fn("McpDO.openOuter")(function* () {
  const state = yield* Runtime.DurableObjectState
  const workspaces = yield* WorkspaceDO
  const apex = (yield* ApexDO).getByName(APEX)

  const apps = yield* AppDO

  /** An app's skills, or none when it can't say (logged): one app asleep or failing doesn't empty a list. */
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

  const checker = yield* Checker
  const runCode = openExecute(yield* Runtime.WorkerLoader)

  /** How long a check_app call waits for one of the machine's browsers before it is refused. */
  const CHECK_WAIT_MS = 20_000

  const checksAtOnce = yield* Config.Number("OPENBELT_CHECKS_AT_ONCE").pipe(
    Config.withDefault(4),
    Effect.orDie,
  )

  /** One workspace's share of the machine's browsers, so a busy one leaves the others theirs. */
  const checksPerWorkspace = Math.max(1, Math.floor(checksAtOnce / 2))

  const tryTakeCheckSlot = (workspaceSlot: string) => {
    const ours = Runtime.takeSlot(workspaceSlot, checksPerWorkspace)

    if (ours === undefined) return { slot: undefined, full: "workspace" as const }

    const machine = Runtime.takeSlot("check", checksAtOnce)

    if (machine !== undefined)
      return {
        slot: () => {
          machine()
          ours()
        },
        full: "machine" as const,
      }

    ours()

    return { slot: undefined, full: "machine" as const }
  }

  const signIn = yield* SIGNIN.pipe(Effect.orDie)
  const publicHost = yield* PUBLIC_HOST.pipe(Effect.orDie)
  const uploads = (yield* UPLOADS.pipe(Effect.orDie)) === "on"
  const urlReach = yield* REACH.pipe(Effect.orDie)

  const secretsKey = Redacted.value(
    yield* Config.Redacted("OPENBELT_SECRETS_KEY").pipe(Effect.orDie),
  )

  const guide = guideFor(uploads)

  return {
    state,
    workspaces,
    apex,
    apps,
    skillsOf,
    checker,
    runCode,
    CHECK_WAIT_MS,
    checksAtOnce,
    checksPerWorkspace,
    tryTakeCheckSlot,
    signIn,
    publicHost,
    uploads,
    urlReach,
    secretsKey,
    guide,
  }
})

export type McpOuter = Effect.Success<ReturnType<typeof openMcpOuter>>

export const openMcpContext = Effect.fn("McpDO.openContext")(function* (outer: McpOuter) {
  const { state, workspaces, apex, apps, signIn, publicHost, urlReach } = outer

  const { kv } = state.storage
  const tasks = yield* openTasks(state.storage)
  // Another workspace by its name, for a remix of its public app: the directory each process holds (workspace-names.ts).
  const workspaceNames = yield* openWorkspaceNames((known) => apex.workspaceDirectory(known))

  const headerCache = new Map<string, string>()

  const getHeader = (key: string) => {
    const cached = headerCache.get(key)

    if (cached !== undefined) return cached

    const stored = kv.get<string>(key) ?? ""

    headerCache.set(key, stored)

    return stored
  }

  let cachedCaller:
    | {
        readonly workspace: ReturnType<typeof decodeWorkspaceId>
        readonly workspaceName: ReturnType<typeof decodeWorkspaceName>
        readonly user: string
        readonly person: string
        readonly origin: string
        readonly apps: ReturnType<typeof decodeAgentApps>
        readonly level: ReturnType<typeof levelOf>
        readonly connections: AgentConnections
        readonly agent: string | undefined
      }
    | undefined

  const putHeader = (key: string, value: string) => {
    if (headerCache.get(key) === value) return

    headerCache.set(key, value)

    if (kv.get<string>(key) !== value) kv.put(key, value)

    cachedCaller = undefined
  }

  const readCaller = () => {
    if (cachedCaller !== undefined) return cachedCaller

    cachedCaller = {
      workspace: decodeWorkspaceId(getHeader("workspace") || undefined),
      workspaceName: decodeWorkspaceName(getHeader("workspaceName") || undefined),
      user: getHeader("user"),
      person: getHeader("person"),
      origin: getHeader("origin"),
      /** The apps the calling sign-in or token may use; null for every app. */
      apps: decodeAgentApps(getHeader("apps") || storedApps("every")),
      /** How far the calling sign-in or token goes (model.ts AgentLevel). */
      level: levelOf(getHeader("level") || undefined),
      /** What the calling sign-in may do with each connection (model.ts AgentConnections). */
      connections: connectionsOf(getHeader("connections")),
      /** The agent acting for the person on this request (its writes carry it), if any. */
      agent: getHeader("agent") || undefined,
    }

    return cachedCaller
  }

  type LocalCallerSnapshot = ReturnType<typeof readCaller>

  let pinnedCaller: LocalCallerSnapshot | undefined

  const caller = () => pinnedCaller ?? readCaller()

  /** What the calling sign-in or token holds, for the workspace's own routes. */
  const held = (): Held => ({ apps: caller().apps, level: caller().level })

  /** What the calling sign-in may do with the connection a tool (<connection>.<tool>) is of. */
  const grantOf = (qualified: string) =>
    grantFor(caller().connections, caller().level, qualified.split(".")[0] ?? qualified)

  /**
   * Why the calling sign-in can't call a tool of a connection that's off for it, before anything else is looked up: its level,
   * when its connections follow it, else its own choice. Undefined when the connection isn't off (its grant judges each tool).
   */
  const connectionOff = (qualified: string) => {
    if (grantOf(qualified) !== "off") return undefined

    const [connection = qualified, tool = ""] = qualified.split(".")

    return caller().connections === "level"
      ? levelRefusal(
          caller().level,
          "live",
          `call ${qualified} (a call to a connection leaves OpenBelt)`,
          caller().user,
        )
      : grantRefusal("off", connectionLabel(connection), tool, caller().user)
  }

  /** Refuses a call the caller's level doesn't go as far as: for what has no one app to ask the door about. */
  const atLevel = Effect.fnUntraced(function* (needs: AgentLevel, doing: string) {
    if (!goesTo(caller().level, needs))
      yield* new Refused({
        message: levelRefusal(caller().level, needs, doing, caller().user),
      })
  })

  const workspace = () => workspaces.getByName(caller().workspace)

  const outsideApps = (app: string) => {
    const limits = caller().apps

    return new Refused({
      message: limits === "every" ? `"${app}" isn't open to this agent` : notInApps(limits, app),
    })
  }

  /** The first of `names` the calling agent may not use (door.ts reaches), if any: "yours" asks the workspace who owns them. */
  const outsideOf = (names: ReadonlyArray<string>) =>
    onApps(caller().apps, {
      every: () => Effect.succeed<string | undefined>(undefined),
      yours: () => workspace().outsideApps("yours", caller().person, names),
      some: (listed) => Effect.succeed(names.find((name) => !listed.includes(name))),
    })

  const mayUse = (name: string) => Effect.map(outsideOf([name]), (o) => o === undefined)

  /** A list's quick refusal, before any lookup: an agent on a list of apps names only those. */
  const unlisted = (name: string) =>
    onApps(caller().apps, {
      every: () => false,
      yours: () => false,
      some: (listed) => !listed.includes(name),
    })

  let workspaceAdmin = false

  const pinCaller = (next: LocalCallerSnapshot | undefined) => {
    pinnedCaller = next
  }

  const isWorkspaceAdmin = () => workspaceAdmin

  const setWorkspaceAdmin = (next: boolean) => {
    workspaceAdmin = next
  }

  const url = (app: string) => frameUrl(caller().origin, app)

  const hostOf = (app: string) => appOrigin(caller().origin, app)

  /** Where anyone opens an app whose live openbelt.json has "public", and what they reach there; null when it isn't public. */
  const publicOf = (app: string, config: AppConfig): typeof PublicView.Type =>
    publicHost === "" || config.public === undefined
      ? null
      : {
          url: publicUrl(caller().origin, app, caller().workspaceName, publicHost),
          reaches: reachesOf(config.public),
        }

  const deployAllowed = Effect.fnUntraced(function* () {
    const now = Date.now()

    const recent = (kv.get<ReadonlyArray<number>>(DEPLOYS_KEY) ?? []).filter(
      (at) => now - at < 3_600_000,
    )

    if (recent.length >= DEPLOYS_PER_HOUR) {
      const wait = Math.ceil(((recent[0] ?? now) + 3_600_000 - now) / 60_000)

      Runtime.recordRefused("rate", "deploys")
      yield* Effect.logWarning(
        `rate limit: ${caller().user} made ${recent.length} deploys in the last hour (OPENBELT_DEPLOYS_PER_HOUR); refused another`,
      )

      yield* new Refused({
        message: `you deployed ${recent.length} times in the last hour, the most one person may (OPENBELT_DEPLOYS_PER_HOUR): try again in ${wait} min. Batch changes into fewer deploys (deploy_app takes every changed file at once).`,
      })
    }

    kv.put(DEPLOYS_KEY, [...recent, now])
  })

  /**
   * Through the door (door.ts): what `me` may do to `app`, live or in preview environment `env`, or the refusal that says why
   * not and what to do. `doing` is what the call does, as a refusal says it ("read its logs").
   */
  const through = Effect.fnUntraced(function* (
    app: string,
    me: Caller,
    action: Action,
    env: string | undefined,
    doing: string,
  ) {
    const misnamed = getHeader("agentProblem")

    if (misnamed !== "") return yield* new Refused({ message: misnamed })

    const verdict = can(me, action, env === undefined ? "live" : "preview")

    if (verdict.allow) return verdict

    if (verdict.why === "private")
      return yield* new Refused({ message: privateApp(app, caller().workspaceName) })

    if (verdict.why === "level")
      return yield* new Refused({
        message: levelRefusal(me.level, verdict.needs, `${doing} (${app})`, me.user),
      })

    const { admins } = yield* remote(workspace().whoami(caller().workspaceName, caller().person))

    const owner = (yield* workspace().app(app))?.owner ?? "its owner"

    return yield* new Refused({
      message: `only ${owner} (who owns ${app}) or a workspace admin (${admins.join(", ")}) may ${doing}: ask one of them`,
    })
  })

  /**
   * App `app`, and the caller as they stand to it (`me`): every tool that takes an app starts here, so a private app is
   * refused to anyone it's private from whatever the tool.
   */
  const appOf = Effect.fn("McpDO.appOf")(function* (app: string) {
    if (unlisted(app)) return yield* outsideApps(app)

    const found = yield* workspace().appStanding(app, caller().person, caller().apps)

    if (found === null) {
      return yield* new Refused({
        message: `there's no app "${app}" in ${caller().workspaceName}. search({ query }) finds the ones that exist by what they do; deploy_app creates one.`,
      })
    }

    if (!found.reached) return yield* outsideApps(app)

    const me: Caller = {
      user: caller().user,
      standing: found.standing,
      level: caller().level,
      agent: caller().agent,
    }

    yield* through(app, me, "open", undefined, "open it")

    return { record: found.record, target: apps.getByName(found.record.id), me }
  })

  /**
   * A page of the workspace's skills: on the first, the own skill of each of your 20 newest apps; then, a page at a time, the skills
   * apps ship in skills/ (the directory says which apps have any, so no other app wakes). Any app's own skill is still there
   * by its URI, skill://<app>/SKILL.md.
   */

  const testGroupsAllowed = Effect.fnUntraced(function* (
    app: string,
    owner: string,
    together: ReadonlyArray<string>,
    people: ReadonlyArray<Person>,
  ) {
    const asked = [...new Set(people.flatMap((p) => p.groups))]

    if (asked.length === 0) return

    const me = yield* remote(workspace().whoami(caller().workspaceName, caller().person))

    if (me.person.role === "admin") return

    const others = together.filter((other) => other !== app)

    const owners = yield* Effect.forEach(others, (other) =>
      Effect.map(workspace().app(other), (r) => ({ app: other, owner: r?.owner })),
    )

    const notMine = owners.filter((o) => o.owner !== caller().user).map((o) => o.app)

    if (owner === caller().user && notMine.length === 0) return

    const refused = asked.filter((group) => !me.groups.includes(group))

    if (refused.length === 0) return

    const why =
      owner !== caller().user
        ? `you don't own ${app} (${owner} does)`
        : `the preview environment also holds ${notMine.join(", ")}, which you don't own`

    yield* new Refused({
      message: `test people's groups ${refused.map((g) => `"${g}"`).join(", ")} refused: you aren't in ${refused.length === 1 ? "it" : "them"}, and ${why}. A function trusts caller.groups, and in a preview it has the real secrets and connections, so a test person is only in groups you're in yourself, unless you own every app the check reaches or are a workspace admin (${me.admins.join(", ")}). Give them groups you're in, or ask the owner or an admin to run this check`,
    })
  })

  const describe = Effect.fnUntraced(function* (app: string, id: string) {
    const { description } = yield* apps.getByName(id).config()

    if (description !== undefined) yield* workspace().describe(app, description)
  })

  /** The refusal for an environment that doesn't exist, naming the ones that do (the most recently used first). */
  const noEnvironment = Effect.fn("McpDO.noEnvironment")(function* (env: string) {
    const allEnvs = yield* workspace().environments()

    const visible = yield* Effect.filter(allEnvs, (e) =>
      Effect.map(
        Effect.filter(e.apps, (other) =>
          Effect.map(
            workspace().appStanding(other, caller().person, caller().apps),
            (standing) => standing !== null && standing.reached && standing.standing !== "none",
          ),
        ),
        (appsSeen) => appsSeen.length > 0,
      ),
    )

    const there = visible.map((e) => e.env)

    const named =
      there.length === 0
        ? "it has none"
        : `it has ${there.slice(0, ENVS_NAMED).join(", ")}${there.length > ENVS_NAMED ? ` and ${there.length - ENVS_NAMED} more` : ""}`

    return new Refused({
      message: `there's no preview environment "${env}" in ${caller().workspaceName} (${named}): deploy_app with preview: "${env}" makes it`,
    })
  })

  const inEnv = Effect.fn("McpDO.inEnv")(function* (app: string, id: string, env: string) {
    const version = yield* apps.getByName(id).envVersion(env)

    if (version === undefined) {
      return yield* new Refused({
        message: `${app} isn't deployed into preview environment "${env}", so it has no data or page there (pages in "${env}" read its live data, read-only). To use it in "${env}", ${joinHint(app, env)}`,
      })
    }

    return version
  })

  const whereOf = Effect.fnUntraced(function* (
    app: string,
    id: string,
    preview: string | boolean | undefined,
  ) {
    const env = yield* envOf(preview)

    if (env !== undefined) yield* inEnv(app, id, env)

    return env
  })

  /** Who a write to `app` is made as: the caller, as the door judges them, or the test person `as` names. */
  const actingAs = Effect.fnUntraced(function* (
    app: string,
    env: string | undefined,
    as: string | undefined,
    me: Caller,
  ) {
    const verdict = yield* through(app, me, "write", env, "write its data")

    if (as === undefined) return actorFor(me, verdict)

    yield* testPeopleIn(app, env, [as])

    return testActor(caller().user, { author: testEmail(as, app), name: testName(as) })
  })

  const ownedRefusal = Effect.fnUntraced(function* (
    target: ReturnType<typeof apps.getByName>,
    env: string | undefined,
    as: string | undefined,
    collection: string,
    ops: ReadonlyArray<"create" | "update" | "delete">,
  ) {
    if (env !== undefined || as !== undefined) return

    const owned = yield* target.ownedByFunctions(collection, ops, "a direct write from MCP")

    if (owned !== undefined) yield* new Refused({ message: owned })
  })

  const usedNoted = new Set<string>()

  /** Tell the workspace's directory you ran one of `app`'s functions (once per app while this object is awake), so search ranks it. */
  const noteUse = (app: string) =>
    usedNoted.has(app)
      ? Effect.void
      : workspace()
          .appUsed(app, caller().person)
          .pipe(
            Effect.tap(() => Effect.sync(() => usedNoted.add(app))),
            Effect.catchCause((cause) => Effect.logWarning(`use of ${app} wasn't recorded`, cause)),
          )

  const foundApps = Effect.fnUntraced(function* (query: string, limit: number) {
    const records = yield* workspace().findApps(
      caller().person,
      query,
      limit,
      "rare",
      caller().apps,
      { owner: caller().user, person: caller().person },
    )

    return yield* Runtime.away(
      Effect.forEach(
        records,
        (r) => Effect.map(apps.getByName(r.id).listing(), (l) => ({ r, ...l })),
        { concurrency: 8 },
      ),
    )
  })

  /**
   * What code mode's workspace.search and describe list: the apps given (those a search found, or the ones updated most recently;
   * never every app, which a workspace of thousands can't afford) and the connections.
   */
  const catalog = Effect.fnUntraced(function* (
    records: ReadonlyArray<{ readonly id: string; readonly name: string }>,
  ) {
    const listed = yield* Runtime.away(
      Effect.forEach(
        records,
        (r) => Effect.map(apps.getByName(r.id).listing(), (l) => ({ r, ...l })),
        { concurrency: 8 },
      ),
    )

    const views = yield* remote(
      workspace().connections(caller().person, caller().origin, undefined),
    ).pipe(Effect.orElseSucceed(() => []))

    return [
      ...listed.flatMap(({ r, collections, functions }) => [
        ...functions.map((f) => ({
          path: codePath("apps", r.name, "fn", f.name),
          kind: f.kind,
          about: f.about,
          signature: f.signature,
          call: `await ${codePath("workspace.apps", r.name, "fn", f.name)}(input)`,
        })),
        ...collections.map((c) => ({
          path: codePath("apps", r.name, "collection", c.name),
          kind: "collection",
          about: `${c.about ?? "(not described)"}; ${c.docs} documents`,
          signature: "",
          call: `await ${codePath("workspace.apps", r.name)}.collection(${JSON.stringify(c.name)}).list({ limit: 100 })`,
        })),
      ]),
      ...views.flatMap((v) =>
        v.tools.map((t) => ({
          path: toolPath("connections", t.tool),
          kind: "tool",
          about: `${t.description ?? ""}${t.usable ? "" : ` (you can't use it: ${t.why ?? ""})`}`,
          signature: "",
          call: `await ${toolPath("workspace.connections", t.tool)}({ ... })`,
        })),
      ),
    ]
  })

  const wrote = Effect.fnUntraced(function* (env: string | undefined) {
    if (env !== undefined) yield* workspace().touch(env, caller().user)
  })

  const previewUrl = (app: string, env: string) => appUrl(caller().origin, app, env)

  /** Who can open what was just deployed: per the sign-in, or nobody yet in a trial workspace nobody has claimed (trials.ts). */
  const reach = Effect.fnUntraced(function* () {
    if (yield* workspace().trialUnclaimed())
      return `Nobody can open it yet: this is a trial workspace nobody has claimed. Once the person you're helping claims it (the claim_url /trial gave you), they, and whoever they invite, can open it at ${new URL(caller().origin).hostname}/a/<app>, signed in as themselves. Until then try it with check_app.`

    return reachOf(caller().origin, signIn)
  })

  /** deploy_app's files with each { path, file } an upload's bytes: a picture an agent uploaded is deployed with no base64. */
  const filedFiles = Effect.fnUntraced(function* (
    files: ReadonlyArray<AppFile> | undefined,
    appId: string,
    app: string,
    env: string | undefined,
  ) {
    if (files === undefined) return undefined

    return yield* Effect.forEach(files, (file) =>
      Effect.gen(function* () {
        if (file.file === undefined) return file

        const id = file.file

        if (!/^[A-Za-z0-9-]+$/.test(id))
          return yield* new Refused({
            message: `${file.path}: "${id.slice(0, 80)}" is not a valid file id`,
          })

        const meta = yield* apps.getByName(appId).fileMeta(id, env ?? "")

        if (meta === null)
          return yield* new Refused({
            message: `${file.path}: there's no file ${id} in ${app}'s${env === undefined ? "" : ` preview "${env}"`} files (file_upload_url or file_from_url gives the id; app_info lists the newest)`,
          })

        if (meta.size > 5_000_000)
          return yield* new Refused({
            message: `${file.path}: file ${id} is ${meta.size} bytes; deployed files are limited to 5 MB`,
          })

        const bytes = yield* Effect.promise(async () => {
          const found = await Runtime.fileStore.head(meta.key)

          return found === null
            ? null
            : new Uint8Array(await new Response(Runtime.fileStore.read(meta.key)).arrayBuffer())
        })

        if (bytes === null)
          return yield* new Refused({
            message: `${file.path}: there's no file ${id} in ${app}'s files (file_upload_url or file_from_url gives the id; app_info lists the newest)`,
          })

        return { path: file.path, base64: bytes.toBase64() }
      }),
    )
  })

  /** A file's response, followed through redirects (5 at most), each hop checked to be a public host. */
  const fetchPublic = Effect.fnUntraced(function* (first: string) {
    let at = first

    for (let hop = 0; hop <= 5; hop++) {
      const problem = urlProblem(at, urlReach, "file")

      if (problem !== undefined) return yield* new Refused({ message: problem })

      const pinned = yield* resolvePublic(at)

      const answer = yield* Effect.tryPromise({
        try: () => pinnedGet(at, pinned, Runtime.fileLimits.file, AbortSignal.timeout(60_000)),
        catch: (cause) =>
          new Refused({
            message: `couldn't fetch ${at.slice(0, 200)}: ${cause instanceof Error ? cause.message : String(cause)}`,
          }),
      })

      const next = answer.headers.get("location")

      if (answer.status >= 300 && answer.status < 400 && next !== null) {
        yield* Effect.promise(() => answer.body?.cancel() ?? Promise.resolve())

        if (!URL.canParse(next, at))
          return yield* new Refused({
            message: `${at.slice(0, 200)} redirected to an invalid URL`,
          })

        at = new URL(next, at).href
        continue
      }

      if (!answer.ok) {
        yield* Effect.promise(() => answer.body?.cancel() ?? Promise.resolve())

        return yield* new Refused({
          message:
            answer.status === 429 || answer.status >= 500
              ? `${at.slice(0, 200)} answered ${answer.status}${answer.status === 429 ? " (too many requests)" : ", a problem on its side"}: try again in a minute`
              : `${at.slice(0, 200)} answered ${answer.status}, not the file: check the URL is public (open it signed out)`,
        })
      }

      return { answer, at }
    }

    return yield* new Refused({ message: `${first.slice(0, 200)} redirects more than 5 times` })
  })

  /** A response's whole body, refused past `most` bytes without reading the rest. */
  const readUpTo = Effect.fnUntraced(function* (answer: Response, most: number) {
    const tooLarge = new Refused({
      message: `the file is over ${sizeOf(most)}, the most a file may be here: make it smaller or split it`,
    })

    const read = yield* Effect.tryPromise({
      try: async () => {
        if (answer.body === null) return { length: 0, body: new Blob([]).stream() }

        const reader = answer.body.getReader()
        const chunks: Array<Uint8Array> = []
        let size = 0

        try {
          for (;;) {
            // oxlint-disable-next-line no-await-in-loop -- streaming chunks sequentially up to size cap
            const next = await reader.read()

            if (next.done) break

            size += next.value.byteLength

            if (size > most) {
              await reader.cancel()

              return undefined
            }

            chunks.push(next.value)
          }

          return { length: size, body: new Blob(chunks).stream() }
        } finally {
          reader.releaseLock()
        }
      },
      catch: (cause) => {
        if (
          cause instanceof FileTooLargeError ||
          (cause instanceof Error && "code" in cause && cause.code === "ERR_BUFFER_TOO_LARGE")
        )
          return tooLarge

        return new Refused({
          message: `couldn't read the file: ${cause instanceof Error ? cause.message : String(cause)}`,
        })
      },
    })

    if (read === undefined) return yield* tooLarge

    return read
  })

  /** What a public app's uploads are: not on its public host, which a page showing them there must know. */
  const publicNote = Effect.fnUntraced(function* (target: ReturnType<typeof apps.getByName>) {
    const config = yield* target.config()

    return publicHost === "" || config.public === undefined || config.public.files === true
      ? {}
      : {
          note: 'This app is public, and its uploads aren\'t served on its public host (a 404 there). Deploy a picture its public page shows with the app\'s files: deploy_app with { path, file: <this id> } (up to 5 MB each). Or, for uploads its people make, add "files": true to "public" in openbelt.json: anyone then opens any of its live files there.',
        }
  })

  return {
    ...outer,
    kv,
    getHeader,
    putHeader,
    tasks,
    workspaceNames,
    readCaller,
    pinCaller,
    caller,
    held,
    grantOf,
    connectionOff,
    atLevel,
    workspace,
    outsideApps,
    outsideOf,
    mayUse,
    unlisted,
    isWorkspaceAdmin,
    setWorkspaceAdmin,
    url,
    hostOf,
    publicOf,
    deployAllowed,
    through,
    appOf,
    testGroupsAllowed,
    describe,
    noEnvironment,
    inEnv,
    whereOf,
    actingAs,
    ownedRefusal,
    noteUse,
    foundApps,
    catalog,
    wrote,
    previewUrl,
    reach,
    filedFiles,
    fetchPublic,
    readUpTo,
    publicNote,
  }
})

export type McpContext = Effect.Success<ReturnType<typeof openMcpContext>>

export type CallerSnapshot = ReturnType<McpContext["readCaller"]>
