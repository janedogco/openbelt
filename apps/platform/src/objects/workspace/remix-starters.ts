import * as Runtime from "@openbelt/runtime"
import { objectFileId } from "@openbelt/runtime/object-id"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Schema from "effect/Schema"
import type { Listed } from "./directory.ts"
import { standingOf } from "../../auth/door.ts"
import { appNameRoom, appUrl } from "@openbelt/model/hosts"
import { type AgentApps, type AppRecord, Refused, storedApps, WorkspaceId } from "@openbelt/model"
import { fitted, REMIX_CALLS, REMIX_CHUNK, type RemixedFrom, remixNameOf } from "../app/remix.ts"
import { STARTER_WRITER, STARTERS } from "./starters.ts"
import { shutUntilClaimed } from "../../billing/trials.ts"
import type { WorkspaceBase } from "./context.ts"

export const openRemixStarters = (base: WorkspaceBase) => {
  const {
    state,
    sql,
    kv,
    appDOs,
    billing,
    appDirectory,
    app,
    standable,
    describe,
    people,
    seenFor,
  } = base

  /**
   * Names claimed for a first deploy that hasn't landed: how many deploy_app calls are on it, and whether one landed. When the
   * last of them settles and none landed (each was refused), the name is given back, so a refused first deploy leaves no app.
   * Held in memory: after a restart in between, the name stays claimed, as every claim did before.
   */
  const firsts = new Map<string, { id: string; deploying: number; landed: boolean }>()

  const checkAppLimit = Effect.fnUntraced(function* () {
    const [counted] = yield* (yield* sql.exec<{ n: number }>(
      "SELECT COUNT(*) AS n FROM apps",
    )).toArray()

    yield* billing.checkAppLimit(counted?.n ?? 0)
  })

  const claimApp = Effect.fn("WorkspaceDO.claim")(function* (
    name: string,
    user: string,
    person: string,
    description: string | undefined,
    by: AgentApps,
    deploying = false,
    /** The app's id, for one built before it is claimed (a remix); a new one otherwise. */
    id: string = crypto.randomUUID(),
  ) {
    const existing = yield* app(name)

    if (existing !== null && existing.owner !== user) {
      const taken = yield* Effect.forEach([2, 3, 4, 5, 6, 7, 8, 9], (n) =>
        app(`${name}-${n}`).pipe(Effect.map((s) => (s === null ? `${name}-${n}` : undefined))),
      )

      const free = taken.find((n) => n !== undefined)
      const isPrivate = (yield* standable(name))?.view === "private"

      return yield* new Refused({
        message: isPrivate
          ? `the app name "${name}" is already taken, so you can't deploy over it. Pick another name${free === undefined ? "" : `, like "${free}"`}.`
          : `the app "${name}" belongs to ${existing.owner}, so you can't deploy over it. Pick another name${free === undefined ? "" : `, like "${free}"`}, or ask ${existing.owner} to deploy it.`,
      })
    }

    if (existing !== null) {
      yield* sql.exec("UPDATE apps SET reach = ? WHERE name = ?", storedApps(by), name)

      const first = deploying ? firsts.get(name) : undefined
      const joined = first !== undefined && first.id === existing.id

      if (joined) first.deploying += 1

      if (description !== undefined) yield* describe(name, description)

      return {
        ...existing,
        description: description ?? existing.description,
        first: joined,
      }
    }

    yield* checkAppLimit()

    const record: AppRecord = {
      name,
      id,
      owner: user,
      created: new Date().toISOString(),
      description: description ?? "",
    }

    yield* sql.exec(
      "INSERT INTO apps (name, id, owner, owner_person, created, description, reach) VALUES (?, ?, ?, ?, ?, ?, ?)",
      record.name,
      record.id,
      record.owner,
      person,
      record.created,
      record.description,
      storedApps(by),
    )
    yield* appDirectory.put(record.id, {
      updated: null,
      shot: null,
      tools: [],
      functions: [],
      collections: [],
    })

    if (deploying) firsts.set(name, { id: record.id, deploying: 1, landed: false })

    return { ...record, first: deploying }
  })

  /** A first deploy claim made has ended: `landed` unless it was refused. The last to end, with none landed, gives the name back. */
  const settleApp = Effect.fn("WorkspaceDO.settle")(function* (
    name: string,
    id: string,
    landed: boolean,
  ) {
    const first = firsts.get(name)

    if (first === undefined || first.id !== id) return

    first.deploying -= 1
    first.landed ||= landed

    if (first.deploying > 0) return

    firsts.delete(name)

    if (first.landed) return

    yield* state.storage.transaction(
      Effect.gen(function* () {
        yield* sql.exec("DELETE FROM apps WHERE name = ? AND id = ?", name, id)
        yield* sql.exec("DELETE FROM directory WHERE app_id = ?", id)
        yield* appDirectory.reindex(id)
      }),
    )
  })

  /** Which starter each app came from (addStarter), by the app's id. */
  const startersOf = () => kv.get<Readonly<Record<string, string>>>("starters") ?? {}

  /**
   * Each starter added here: the app it was added as (named otherwise when added so) and its owner, who with an admin may
   * remove it. A starter added twice (as tasks, then tasks-2) is its first app.
   */
  const startersHere = Effect.fn("WorkspaceDO.startersHere")(function* (
    viewer: string | null = null,
  ) {
    const from = startersOf()
    const seen = yield* seenFor(viewer)

    const apps = yield* (yield* sql.exec<{ name: string; id: string; owner: string }>(
      `SELECT a.name, a.id, a.owner FROM apps a WHERE ${seen.where} ORDER BY a.created DESC`,
      ...seen.bindings,
    )).toArray()

    return Object.fromEntries(
      apps.flatMap((a) =>
        from[a.id] === undefined ? [] : [[from[a.id], { app: a.name, owner: a.owner }] as const],
      ),
    )
  })

  /**
   * Each starter whose name an app not from it already has: that app, as the directory lists it, and the first free name to
   * add the starter as instead (journal-2, journal-3…).
   */
  const startersTaken = Effect.fn("WorkspaceDO.startersTaken")(function* (
    viewer: string | null = null,
  ) {
    const from = startersOf()
    const seen = yield* seenFor(viewer)
    const taken: Record<string, { readonly app: Listed; readonly free: string }> = {}

    for (const starter of STARTERS) {
      const [there] = yield* (yield* sql.exec<{ id: string }>(
        `SELECT a.id FROM apps a WHERE a.name = ? AND (${seen.where})`,
        starter.name,
        ...seen.bindings,
      )).toArray()

      if (there === undefined || from[there.id] === starter.name) continue

      const entry = yield* appDirectory.listed(there.id)
      let n = 2

      while ((yield* app(`${starter.name}-${n}`)) !== null) n++

      if (entry !== null) taken[starter.name] = { app: entry, free: `${starter.name}-${n}` }
    }

    return taken
  })

  const addStarter = Effect.fn("WorkspaceDO.addStarter")(function* (
    starterName: string,
    name: string,
    owner: { readonly email: string; readonly person: string },
    origin: string,
    trace: string,
  ) {
    const starter = STARTERS.find((s) => s.name === starterName)

    if (starter === undefined)
      return yield* new Refused({
        message: `there's no starter "${starterName}": starter_list lists them (${STARTERS.map((s) => s.name).join(", ")})`,
      })

    const existing = yield* app(name)

    if (existing !== null) {
      if (existing.owner === owner.email && startersOf()[existing.id] === starter.name)
        return { added: false }

      const isPrivate = (yield* standable(name))?.view === "private"

      return yield* new Refused({
        message: isPrivate
          ? `there's already an app "${name}", so the ${starter.name} starter wasn't added: add it under another name, starter_add({ starter: "${starter.name}", app: "${name}-2" })`
          : `there's already an app "${name}" (${existing.owner}'s), so the ${starter.name} starter wasn't added: add it under another name, starter_add({ starter: "${starter.name}", app: "${name}-2" })`,
        said: `There's already an app called "${name}".`,
      })
    }

    const workspace = Schema.decodeUnknownSync(WorkspaceId)(state.id.toString())
    const record = yield* claimApp(name, owner.email, owner.person, undefined, "every", true)
    const target = appDOs.getByName(record.id)

    yield* target
      .deploy(
        name,
        {
          files: starter.files,
          keepOthers: false,
          remove: [],
          edits: [],
          base: undefined,
          env: undefined,
          by: owner.email,
          trace,
          // A starter is OpenBelt's own app: what it reaches was reviewed with it.
          reach: true,
        },
        false,
        { workspace, origin },
      )
      .pipe(
        Effect.onExit((exit) =>
          record.first ? settleApp(name, record.id, Exit.isSuccess(exit)) : Effect.void,
        ),
      )

    kv.put("starters", { ...startersOf(), [record.id]: starter.name })

    const { description } = yield* target.config()

    if (description !== undefined) yield* describe(name, description)

    yield* Effect.forEach(
      starter.seed,
      ({ collection, writes }) =>
        target.writeMany(
          undefined,
          collection,
          writes,
          { writer: STARTER_WRITER, rules: "bypass", testFor: null, groups: [] },
          trace,
        ),
      { discard: true },
    )

    yield* target.starterPicture(starter.name, appUrl(origin, name))
    yield* Effect.logInfo(`added the ${starter.name} starter as ${name} for ${owner.email}`).pipe(
      Effect.annotateLogs({
        trace,
        workspace,
        person: owner.email,
        app: name,
        event: "starter_added",
        starter: starter.name,
      }),
    )

    return { added: true }
  })

  /**
   * An app a remix built and never put in the workspace (its documents didn't fit, or its name was taken meanwhile), taken
   * out by its id: what the workspace counted for it, then the app's own storage. It had no record, so nothing names it.
   */
  const scrapApp = Effect.fn("WorkspaceDO.scrapApp")(function* (id: string, trace: string) {
    yield* sql.exec("DELETE FROM data_usage WHERE app_id = ?", id)
    yield* appDOs.getByName(id).destroy(trace)
    yield* Runtime.away(Effect.promise(() => Runtime.sleepActor(objectFileId("AppDO", id))))
  })

  /**
   * The ids of remixes being built, kept so one a restart cut short isn't counted against the workspace's storage for
   * good: an id kept here that this process isn't building is such a one, and is taken out the next time a remix is asked
   * for or looked at.
   */
  const building = new Set<string>()

  const buildsBegun = () => kv.get<ReadonlyArray<string>>("remixBuilds") ?? []

  const sweepBuilds = Effect.fnUntraced(function* (trace: string) {
    for (const id of buildsBegun()) {
      if (building.has(id)) continue

      yield* Effect.ignore(scrapApp(id, trace))
      kv.put(
        "remixBuilds",
        buildsBegun().filter((begun) => begun !== id),
      )
      yield* Effect.logWarning(`a remix's build (${id}) was cut short by a restart: taken out`)
    }
  })

  /** Where each remix here came from, by the remix's id. */
  const remixedOf = () => kv.get<Readonly<Record<string, RemixedFrom>>>("remixed") ?? {}

  /**
   * App `name` here as a remix's source for `remixer` (null: someone of another workspace, who gets only a public app): its id
   * its owner's name, and whether `remixer` opens it as a member. Null when there's no such app; whether it is public is the
   * app's to say (AppDO.remixSource), so a private app and a missing one read the same to whoever it is private from.
   */
  const remixOffer = Effect.fn("WorkspaceDO.remixOffer")(function* (
    name: string,
    remixer: string | null,
  ) {
    if (shutUntilClaimed(state.storage) !== undefined) return null

    const publicAllowed = yield* billing.publicApps()

    if (remixer === null && !publicAllowed) return null

    const found = yield* standable(name)

    if (found === null) return null

    const person =
      remixer === null ? null : yield* people.find(remixer).pipe(Effect.orElseSucceed(() => null))

    const owner = yield* people.find(found.record.owner).pipe(Effect.orElseSucceed(() => null))
    const entry = yield* appDirectory.listed(found.record.id)

    return {
      id: found.record.id,
      member: standingOf(person, found.owned) !== "none",
      publicAllowed: publicAllowed && found.view !== "private",
      // A name only: an owner with none set is nobody to another workspace, never their email.
      by: owner !== null && owner.name !== "" && owner.name !== owner.email ? owner.name : null,
      color: entry?.color ?? null,
    }
  })

  const others = Runtime.namespaceOf<
    {
      remixOffer: (name: string, remixer: string | null) => ReturnType<typeof remixOffer>
    },
    WorkspaceId
  >("WorkspaceDO")

  /** A remix's source, found: the app's object and who made it, or a refusal that names no private app. */
  const remixFound = Effect.fn("WorkspaceDO.remixFound")(function* (
    source: { readonly workspace: WorkspaceId; readonly app: string },
    remixer: string,
  ) {
    const here = Schema.decodeUnknownSync(WorkspaceId)(state.id.toString())
    const same = source.workspace === here

    // A name nobody has made a workspace under is asked nothing: asking would make that workspace's file.
    const offer = same
      ? yield* remixOffer(source.app, remixer)
      : Runtime.hasFile("WorkspaceDO", source.workspace)
        ? yield* others.getByName(source.workspace).remixOffer(source.app, null)
        : null

    const none = new Refused({
      message: `there's no app "${source.app}" you can see there, so nothing was remixed`,
      said: `There's no app called "${source.app}" that you can see.`,
    })

    if (offer === null) return yield* none

    if (!(same && offer.member) && !offer.publicAllowed) return yield* none

    const member =
      same && offer.member
        ? yield* people.find(remixer).pipe(Effect.orElseSucceed(() => null))
        : null

    const reader =
      same && offer.member
        ? ({ audience: "workspace", me: remixer, groups: member?.groups ?? [] } as const)
        : ({ audience: "public" } as const)

    const copy = yield* appDOs.getByName(offer.id).remixSource(reader)

    // To another workspace an app that isn't public reads as one that isn't there: the same refusal, so no private app's
    // name is confirmed. Any other refusal (it has no live version) is about an app they can see.
    if (copy === null) return yield* none

    return { here, offer, copy, reader }
  })

  /**
   * The first name free here for a remix of `name`: the name itself, else name-2, name-3…, each cut to the `room` an app's
   * name has here, so a name offered is one that can be taken.
   */
  const freeName = Effect.fnUntraced(function* (name: string, room: number) {
    if ((yield* app(name)) === null) return name

    let n = 2

    while ((yield* app(fitted(name, `-${n}`, room))) !== null) n++

    return fitted(name, `-${n}`, room)
  })

  /** What a remix under a name this workspace already has is told: the name is taken, and one that is free. */
  const taken = Effect.fnUntraced(function* (name: string, room: number) {
    const free = yield* freeName(name, room)

    return new Refused({
      message: `there's already an app "${name}" here, so nothing was remixed: remix it under another name, like "${free}"`,
      said: `There's already an app called "${name}". Try "${free}".`,
    })
  })

  /** What a remix of `source` would copy, for the page that asks before it does: counts and names, no contents. */
  const remixLook = Effect.fn("WorkspaceDO.remixLook")(function* (
    source: { readonly workspace: WorkspaceId; readonly app: string },
    remixer: string,
    workspaceName: string,
  ) {
    yield* sweepBuilds("-")

    const { offer, copy } = yield* remixFound(source, remixer)
    const room = appNameRoom(workspaceName)

    return {
      by: offer.by,
      color: offer.color,
      free: yield* freeName(remixNameOf(source.app, room), room),
      // Its functions are listed by name, so they aren't counted with its pages and files.
      files: [...copy.files, ...copy.refs].filter(
        (f) => f.path !== "openbelt.json" && !f.path.startsWith("functions/"),
      ).length,
      collections: copy.collections.map((c) => ({ name: c.collection, docs: c.docs })),
      functions: copy.functions,
      secrets: copy.secrets,
    }
  })

  /**
   * A remix: `source` copied as the app `name` here, owned by `owner` (remix.ts). Its files go live as a first deploy, then
   * its documents are written as they were; this workspace keeps where it came from and the source keeps the remix. A name
   * already taken refuses it and offers a free one.
   */
  const remix = Effect.fn("WorkspaceDO.remix")(function* (
    source: {
      readonly workspace: WorkspaceId
      readonly app: string
      /** Its page, for the remix's "Remixed from". */
      readonly url: string
    },
    name: string,
    owner: { readonly email: string; readonly person: string },
    at: {
      readonly origin: string
      readonly workspaceName: string
      /**
       * Whether whoever asks may make live a version that reaches outside (its network, secrets and connections), as
       * deploy_app asks: a person on the page, an agent at level "all".
       */
      readonly reach: boolean
      /**
       * The apps whoever asks may use, kept with the remix as a deploy keeps them: its pages read no app its maker
       * couldn't. A person on the page may use every app; an agent, the ones its sign-in or token holds.
       */
      readonly apps: AgentApps
    },
    trace: string,
  ) {
    const room = appNameRoom(at.workspaceName)

    if ((yield* app(name)) !== null) return yield* yield* taken(name, room)

    const { here, offer, copy, reader } = yield* remixFound(source, owner.email)

    yield* checkAppLimit()

    const from = appDOs.getByName(offer.id)

    // The app is built whole before the workspace has it: its files go live and its documents are written under an id no
    // name leads to yet, so nobody opens, writes to or deploys over a half-made remix, and one that can't be finished (its
    // documents don't fit the workspace's storage) is taken out with nothing else touched.
    yield* sweepBuilds(trace)

    const id = crypto.randomUUID()
    const target = appDOs.getByName(id)

    building.add(id)
    kv.put("remixBuilds", [...buildsBegun(), id])

    // Built or taken out, it is no longer a build under way.
    const settled = Effect.sync(() => {
      building.delete(id)
      kv.put(
        "remixBuilds",
        buildsBegun().filter((begun) => begun !== id),
      )
    })

    const built = yield* Effect.gen(function* () {
      // Its files' bytes come across in chunks of about REMIX_CHUNK, a few at once, before its first deploy names them.
      const chunks: Array<Array<string>> = []
      let size = REMIX_CHUNK

      for (const ref of copy.refs) {
        if (size + ref.size > REMIX_CHUNK) {
          chunks.push([])
          size = 0
        }

        chunks.at(-1)?.push(ref.hash)
        size += ref.size
      }

      yield* Runtime.away(
        Effect.forEach(
          chunks,
          (hashes) => Effect.flatMap(from.remixBlobs(hashes), (chunk) => target.blobsIn(chunk)),
          { concurrency: REMIX_CALLS, discard: true },
        ),
      )

      const deployed = yield* target.deploy(
        name,
        {
          refs: copy.refs,
          files: copy.files,
          keepOthers: false,
          remove: [],
          edits: [],
          base: undefined,
          env: undefined,
          by: owner.email,
          trace,
          reach: at.reach,
        },
        false,
        { workspace: here, origin: at.origin },
      )

      // Then its documents, oldest first: the next chunk is read there while this one is written here.
      let docs = 0
      let after = 0
      let chunk = yield* from.remixDocs(reader, after)

      while (chunk.last > after) {
        after = chunk.last

        const [written, next] = yield* Runtime.away(
          Effect.all([target.remixDocsIn(chunk, trace), from.remixDocs(reader, after)], {
            concurrency: 2,
          }),
        )

        docs += written
        chunk = next
      }

      // The name and plan limit are claimed only now: another remix or deploy may have taken the name or the last app slot
      // while this one was built, and then this one is taken out instead.
      if ((yield* app(name)) !== null) return yield* yield* taken(name, room)

      const record = yield* claimApp(
        name,
        owner.email,
        owner.person,
        copy.description,
        at.apps,
        false,
        id,
      )

      return { version: deployed.version, docs, record }
    }).pipe(Effect.onError(() => Effect.andThen(Effect.ignore(scrapApp(id, trace)), settled)))

    const { record } = built

    yield* settled

    // A remix starts private: it may hold what its source keeps from others (a private app's documents, or the ones only
    // its remixer may read), so its owner is the one who shares it.
    yield* sql.exec("UPDATE apps SET view = 'private' WHERE id = ?", record.id)

    const now = new Date().toISOString()

    kv.put("remixed", {
      ...remixedOf(),
      [record.id]: {
        workspace: source.workspace,
        id: offer.id,
        app: source.app,
        by: offer.by,
        url: source.url,
        at: now,
      },
    })

    // What the app said of itself while it had no record went nowhere, and it won't say it again unasked: asked now that
    // it has one, as the directory asks an app it has no entry for. Its picture is taken as after any first deploy.
    yield* appDirectory.put(record.id, yield* target.entry())
    yield* target.shootSoon(appUrl(at.origin, name))

    const me = yield* people.find(owner.email).pipe(Effect.orElseSucceed(() => null))

    yield* appDOs.getByName(offer.id).remixed({
      id: record.id,
      workspace: here,
      workspaceName: at.workspaceName,
      app: name,
      by: me !== null && me.name !== "" && me.name !== me.email ? me.name : null,
      at: now,
    })

    yield* Effect.logInfo(
      `remixed ${source.app} (${source.workspace}) as ${name} for ${owner.email}: ${copy.files.length + copy.refs.length} files, ${built.docs} documents`,
    ).pipe(Effect.annotateLogs({ trace, workspace: here }))

    return {
      version: built.version,
      files: copy.files.length + copy.refs.length,
      docs: built.docs,
      needs: yield* target.unsetSecrets(built.version),
    }
  })

  /** The name a remix of app `source` gets here when none is given: `<app>-remix`, or the first free count of it. */
  const remixName = Effect.fn("WorkspaceDO.remixName")(function* (
    source: string,
    workspaceName: string,
  ) {
    const room = appNameRoom(workspaceName)

    return yield* freeName(remixNameOf(source, room), room)
  })

  /** Where the app with this id was remixed from, or null for one that wasn't. */
  const remixedFrom = (id: string) => Effect.sync(() => remixedOf()[id] ?? null)

  return {
    claimApp,
    settleApp,
    startersHere,
    startersTaken,
    addStarter,
    remixedOf,
    remixOffer,
    remixLook,
    remix,
    remixName,
    remixedFrom,
  }
}
