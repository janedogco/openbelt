import * as Runtime from "@openbelt/runtime"
import { localViewer } from "@openbelt/runtime/admission"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { AI_CONFIG } from "../../lib/ai-shared.ts"
import ApexDO, { APEX } from "../apex/index.ts"
import AppDO from "../app/index.ts"
import { APP_MAILER } from "../../lib/mail.ts"
import {
  type Json,
  type PersonId,
  type Plan,
  Refused,
  type Viewer,
  WorkspaceId,
} from "@openbelt/model"
import type {
  WorkspaceApiAnswerHandler,
  WorkspaceManagementHandler,
  WorkspacePorts,
} from "../../plugins/contracts/index.ts"
import { platformPlugins } from "../../plugins/kernel/index.ts"
import { personRate } from "../../lib/rate.ts"
import { openHosts, SIGNIN } from "../../auth/session.ts"
import { REACH } from "../../lib/upstream-egress.ts"
import { openAppCollections } from "./app-collections.ts"
import { openWorkspaceApps } from "./apps.ts"
import { initWorkspaceTrashSchema, openWorkspaceTrash } from "./trash.ts"
import { openWorkspaceAuthApi } from "./auth-api.ts"
import { openWorkspaceConnections } from "./connections-ops.ts"
import { createWorkspaceBase } from "./context.ts"
import { initWorkspaceEventsSchema, openWorkspaceEvents } from "./events.ts"
import { initOwnerScheduleGrantsSchema, openWorkspaceOwnerSchedules } from "./owner-schedules.ts"
import { openWorkspacePagesData } from "./pages-data.ts"
import { openRemixStarters } from "./remix-starters.ts"

class WorkspaceObject extends Runtime.DurableObject(
  "WorkspaceDO",
  Effect.gen(function* () {
    const state = yield* Runtime.DurableObjectState
    const appDOs = yield* AppDO
    const apex = (yield* ApexDO).getByName(APEX)

    const idleMs =
      (yield* Config.Number("OPENBELT_PREVIEW_TTL_SECONDS").pipe(
        Config.withDefault(7 * 86_400),
        Effect.orDie,
      )) * 1000

    const trashMs =
      (yield* Config.Number("OPENBELT_TRASH_TTL_SECONDS").pipe(
        Config.withDefault(30 * 86_400),
        Effect.orDie,
      )) * 1000

    const secretsKey = yield* Config.Redacted("OPENBELT_SECRETS_KEY").pipe(Effect.orDie)

    const reach = yield* REACH.pipe(Effect.orDie)

    const accessMs =
      (yield* Config.Number("OPENBELT_OAUTH_ACCESS_TTL_SECONDS").pipe(
        Config.withDefault(30 * 86_400),
        Effect.orDie,
      )) * 1000

    const signIn = yield* SIGNIN.pipe(Effect.orDie)
    const outside = openHosts(signIn)
    const localAdmin = signIn === "local" ? localViewer().email : null

    const openedModules = yield* Effect.forEach(platformPlugins.workspaceModules(), (mod) =>
      Effect.map(mod.open(), (initQuota) => ({
        id: mod.id,
        memberNames: mod.memberNames,
        initQuota,
      })),
    )

    const aiConfig = yield* AI_CONFIG.pipe(Effect.orDie)

    const appMailer = yield* APP_MAILER.pipe(Effect.orDie)

    return Effect.gen(function* () {
      let peopleEpoch = 0

      const bumpIfPeopleWrite = (query: string) => {
        const q = query.trimStart()

        if (/^(?:SELECT|PRAGMA)\b/i.test(q)) return

        if (/^UPDATE\s+(?:api_tokens\s+SET\s+used\b|people\s+SET\s+seen\b)/i.test(q)) return

        if (/\b(?:people|groups|group_members|api_tokens)\b/i.test(q)) peopleEpoch++
      }

      const rawStorage = state.storage

      const trackedSql: typeof rawStorage.sql = {
        exec: (query, ...bindings) => {
          bumpIfPeopleWrite(query)

          return rawStorage.sql.exec(query, ...bindings)
        },
        execBatch: (statements) => {
          for (const statement of statements) bumpIfPeopleWrite(statement.query)

          return rawStorage.sql.execBatch(statements)
        },
      }

      const trackedState = { ...state, storage: { ...rawStorage, sql: trackedSql } }
      const { sql } = trackedState.storage

      yield* sql.exec(`CREATE TABLE IF NOT EXISTS apps (
        name TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE, owner TEXT NOT NULL, created TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '')`)

      yield* sql.exec(`CREATE TABLE IF NOT EXISTS plugin_kv (
        plugin TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (plugin, key))`)

      const [ownerPerson] = yield* (yield* sql.exec<{ n: number }>(
        "SELECT COUNT(*) AS n FROM pragma_table_info('apps') WHERE name = 'owner_person'",
      )).toArray()

      if (ownerPerson?.n === 0) yield* sql.exec("ALTER TABLE apps ADD COLUMN owner_person TEXT")

      // The apps an app's pages may read across (/a/<app>/): those of the agent limited to some apps that deployed it last; null
      // (every app) when its last deploy came from an agent with every app.
      const [reachColumn] = yield* (yield* sql.exec<{ n: number }>(
        "SELECT COUNT(*) AS n FROM pragma_table_info('apps') WHERE name = 'reach'",
      )).toArray()

      if (reachColumn?.n === 0) yield* sql.exec("ALTER TABLE apps ADD COLUMN reach TEXT")

      // As model.ts AgentApps keeps it: "every" was once no value at all.
      yield* sql.exec(`UPDATE apps SET reach = '"every"' WHERE reach IS NULL`)

      // Who can view each app (StoredView): every member until its owner makes it private. It replaced "panel", which said only
      // who saw the app's panel while every member opened the app itself.
      const columns = new Set(
        (yield* (yield* sql.exec<{ name: string }>(
          "SELECT name FROM pragma_table_info('apps')",
        )).toArray()).map((c) => c.name),
      )

      if (!columns.has("view"))
        yield* sql.exec("ALTER TABLE apps ADD COLUMN view TEXT NOT NULL DEFAULT 'workspace'")

      if (columns.has("panel")) yield* sql.exec("ALTER TABLE apps DROP COLUMN panel")

      // Each app's stored files' bytes, and the room each upload under way holds until `until` (ms), so an upload checks the
      // workspace's total in one turn of this object.
      yield* sql.exec(`CREATE TABLE IF NOT EXISTS file_usage (
        app_id TEXT PRIMARY KEY, bytes INTEGER NOT NULL)`)

      yield* sql.exec(`CREATE TABLE IF NOT EXISTS file_holds (
        id TEXT PRIMARY KEY, app_id TEXT NOT NULL, bytes INTEGER NOT NULL, until INTEGER NOT NULL)`)

      yield* sql.exec(`CREATE TABLE IF NOT EXISTS data_usage (
        app_id TEXT PRIMARY KEY, bytes INTEGER NOT NULL)`)

      yield* sql.exec(`CREATE TABLE IF NOT EXISTS app_auto_update (
        email TEXT NOT NULL, app_id TEXT NOT NULL, enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
        changed TEXT NOT NULL, PRIMARY KEY (email, app_id))`)

      yield* sql.exec(`CREATE TABLE IF NOT EXISTS environments (
        name TEXT PRIMARY KEY, note TEXT NOT NULL, touched INTEGER NOT NULL, touched_by TEXT NOT NULL)`)
      yield* sql.exec(`CREATE TABLE IF NOT EXISTS environment_apps (
        env TEXT NOT NULL, app_id TEXT NOT NULL, PRIMARY KEY (env, app_id))`)

      const [previewReach] = yield* (yield* sql.exec<{ n: number }>(
        "SELECT COUNT(*) AS n FROM pragma_table_info('environment_apps') WHERE name = 'reach'",
      )).toArray()

      if (previewReach?.n === 0)
        yield* sql.exec("ALTER TABLE environment_apps ADD COLUMN reach TEXT")
      yield* initWorkspaceEventsSchema(sql)
      yield* initOwnerScheduleGrantsSchema(sql)
      yield* initWorkspaceTrashSchema(sql)

      let readSummary:
        | (() => Effect.Effect<
            { readonly plan: Plan; readonly people: number },
            never,
            Runtime.HoldingTurn
          >)
        | undefined

      let onPersonRemoved:
        | ((person: PersonId) => Effect.Effect<void, never, Runtime.HoldingTurn>)
        | undefined

      let onRegrouped:
        | ((email: string) => Effect.Effect<void, never, Runtime.HoldingTurn>)
        | undefined

      /**
       * The base host's index of who is in which workspace (apex.ts) hears of each person added here, as a job (at least once, booked in
       * the transaction that adds them); "*" sends everyone, once, for a workspace that had people before the index did; "" refreshes only
       * the cached plan and active member count (e.g. after a removal).
       */
      const sendListed = Effect.fn("WorkspaceDO.sendListed")(function* (payload: string) {
        const workspace = state.id.toString()

        if (payload === "*") {
          const everyone = yield* (yield* sql.exec<{ email: string }>(
            "SELECT email FROM people ORDER BY email",
          )).toArray()

          for (let at = 0; at < everyone.length; at += 500)
            yield* apex.listed(
              workspace,
              everyone.slice(at, at + 500).map((p) => p.email),
            )

          state.storage.kv.put("apex_listed", true)
        } else if (payload !== "") {
          yield* apex.listed(workspace, [payload])
        }

        if (readSummary !== undefined) {
          const summary = yield* readSummary()

          yield* apex.setWorkspaceSummary(workspace, summary.plan, summary.people)
        }
      })

      const listJob = yield* Runtime.makeCallback("apex_listed", sendListed)

      const listed = (email: string) =>
        listJob
          .schedule(email === "" ? "summary" : `email:${email}`, { after: 0, payload: email })
          .pipe(Effect.orDie)

      const base = yield* createWorkspaceBase(
        trackedState,
        appDOs,
        apex,
        {
          idleMs,
          secretsKey,
          reach,
          accessMs,
          outside,
          localAdmin,
          openedModules,
          aiConfig,
          appMailer,
        },
        listed,
        (person) => (onPersonRemoved === undefined ? Effect.void : onPersonRemoved(person)),
        (email) => (onRegrouped === undefined ? Effect.void : onRegrouped(email)),
        () => peopleEpoch,
      )

      const eventsOps = yield* openWorkspaceEvents(base)

      onPersonRemoved = eventsOps.revokePerson
      onRegrouped = eventsOps.regroupPerson

      readSummary = () =>
        Effect.gen(function* () {
          return {
            plan: yield* base.quota.planId(),
            people: yield* base.people.activeCount(),
          }
        })

      const {
        appDirectory,
        people,
        login,
        oauth,
        trial,
        ownerClaim,
        toolCalls,
        functionRuns,
        app,
        panelOf,
        describe,
        checkToken,
      } = base

      if (state.storage.kv.get("apex_listed") !== true)
        yield* listJob.schedule("all", { after: "1 second", payload: "*" }).pipe(Effect.orDie)

      const workspaceId = Schema.decodeUnknownSync(WorkspaceId)(state.id.toString())

      let loginViewerRef:
        | ((session: string) => Effect.Effect<Viewer | null, never, Runtime.HoldingTurn>)
        | undefined

      const ownerSchedules = openWorkspaceOwnerSchedules(base, {
        loginViewer: (session) =>
          loginViewerRef === undefined ? Effect.succeed(null) : loginViewerRef(session),
        sessionInfo: login.sessionInfo,
        onAppSealed: Effect.fnUntraced(function* (appName, appId, ownerEmail) {
          yield* eventsOps.revokePrivateApp(appName, appId)
          yield* Effect.ignore(
            appDOs.getByName(appId).disconnectExcept([ownerEmail], "app sealed for owner schedule"),
          )
        }),
      })

      const remixStarters = openRemixStarters(base)

      const collections = yield* openAppCollections(base)
      let automationModels: WorkspacePorts["automationModels"]
      let agent: WorkspacePorts["resolveAgent"]

      const ports: WorkspacePorts = {
        automationModels: (owner) =>
          automationModels?.(owner) ?? { rows: [], assign: (changes) => changes.length === 0 },
        resolveAgent: (email, origin, path) =>
          agent
            ? agent(email, origin, path)
            : Effect.succeed({
                ok: false as const,
                code: "needs_token" as const,
                message: "AI is disabled.",
                connectUrl: "",
              }),
        ensureCollection: collections.ensureCollection,
        workspaceId,
        usage: base.workspaceUsage,
        pageWhoAdmin: Effect.fnUntraced(function* (viewer: Viewer | null) {
          const who = yield* base.pageWho(viewer, null, null)

          if (who.kind !== "person" || who.person.role !== "admin")
            return { ok: false as const, admins: yield* base.people.admins() }

          return { ok: true as const }
        }),
        activePeopleCount: base.people.activeCount,
        setWorkspaceSummary: (plan, activePeople) =>
          apex.setWorkspaceSummary(workspaceId, plan, activePeople),
        outsideOf: base.outsideOf,
        standable: base.standable,
        checkScim: base.quota.checkScim,
        people: base.people.port,
        startSessionFor: base.login.startSessionFor,
        ownerSchedule: {
          checkGrant: (...args) => ownerSchedules.checkGrant(...args),
          verifyForCall: (...args) => ownerSchedules.verifyForCall(...args),
          consumeDailyAiBudget: (...args) => ownerSchedules.consumeDailyAiBudget(...args),
          listGrantsForApp: (...args) => ownerSchedules.listGrantsForApp(...args),
          revokeGrant: (...args) => ownerSchedules.revokeGrant(...args),
          grantFromBrowser: (...args) => ownerSchedules.grantFromBrowser(...args),
        },
        claimApp: remixStarters.claimApp,
        settleApp: remixStarters.settleApp,
        checkAppLimit: base.quota.checkAppLimit,
        publicApps: base.quota.publicApps,
        refreshDirectoryEntry: Effect.fnUntraced(function* (appId: string) {
          yield* appDirectory.put(appId, yield* appDOs.getByName(appId).entry())
        }),
      }

      const extraMembers: Array<Runtime.ObjectMembers> = []
      const managementHandlers: Array<WorkspaceManagementHandler> = []
      const apiAnswerHandlers: Array<WorkspaceApiAnswerHandler> = []

      const onAppDeleteHooks: Array<
        (appName: string, appId: string) => Effect.Effect<void, never, Runtime.HoldingTurn>
      > = []

      const onAppUpdatedHooks: Array<
        (appName: string, appId: string) => Effect.Effect<void, never, Runtime.HoldingTurn>
      > = []

      const pinnedEnvHooks: Array<
        () => Effect.Effect<ReadonlyArray<string>, never, Runtime.HoldingTurn>
      > = []

      const hiddenAppHooks: Array<
        () => Effect.Effect<ReadonlyArray<string>, never, Runtime.HoldingTurn>
      > = []

      const onPersonRemovedHooks: Array<
        (person: PersonId, by: string) => Effect.Effect<void, never, Runtime.HoldingTurn>
      > = []

      const onGrantRevokedHooks: Array<
        (grant: string) => Effect.Effect<void, never, Runtime.HoldingTurn>
      > = []

      for (const mod of base.modulePhase2s) {
        const built = mod.initMembers(ports)
        const expected = new Set(mod.memberNames)

        for (const name of Object.keys(built.members)) {
          if (!expected.has(name))
            throw new Error(
              `WorkspaceObjectModule "${mod.id}" returned undeclared member "${name}"`,
            )
        }

        if (built.automationModels) automationModels = built.automationModels

        if (built.resolveAgent) agent = built.resolveAgent
        extraMembers.push(built.members)

        if (built.management !== undefined) managementHandlers.push(built.management)

        if (built.apiAnswer !== undefined) apiAnswerHandlers.push(built.apiAnswer)

        if (built.onAppDelete !== undefined) onAppDeleteHooks.push(built.onAppDelete)

        if (built.onAppUpdated !== undefined) onAppUpdatedHooks.push(built.onAppUpdated)

        if (built.pinnedEnvironments !== undefined) pinnedEnvHooks.push(built.pinnedEnvironments)

        if (built.hiddenAppNames !== undefined) hiddenAppHooks.push(built.hiddenAppNames)

        if (built.onPersonRemoved !== undefined) onPersonRemovedHooks.push(built.onPersonRemoved)

        if (built.onGrantRevoked !== undefined) onGrantRevokedHooks.push(built.onGrantRevoked)
      }

      base.setModuleHooks({
        hiddenAppNames:
          hiddenAppHooks.length === 0
            ? undefined
            : Effect.fnUntraced(function* () {
                const out: Array<string> = []

                for (const hook of hiddenAppHooks) out.push(...(yield* hook()))

                return out
              }),
        onPersonRemoved:
          onPersonRemovedHooks.length === 0
            ? undefined
            : Effect.fnUntraced(function* (person, by) {
                for (const hook of onPersonRemovedHooks) yield* hook(person, by)
              }),
        onGrantRevoked:
          onGrantRevokedHooks.length === 0
            ? undefined
            : Effect.fnUntraced(function* (grant) {
                for (const hook of onGrantRevokedHooks) yield* hook(grant)
              }),
      })

      const appsOps = openWorkspaceApps(base, {
        scheduleFill: (waitMs) =>
          fillJob.schedule("next", { at: Date.now() + waitMs, payload: {} }).pipe(Effect.orDie),
        scheduleExpiry: (at) =>
          expiryJob.schedule("previews", { at, payload: {} }).pipe(Effect.orDie),
        onAppPrivate: eventsOps.revokePrivateApp,
        startersHere: remixStarters.startersHere,
        startersTaken: remixStarters.startersTaken,
        onAppUpdated:
          onAppUpdatedHooks.length === 0
            ? undefined
            : Effect.fnUntraced(function* (appName, appId) {
                for (const hook of onAppUpdatedHooks) yield* hook(appName, appId)
              }),
        pinnedEnvironments:
          pinnedEnvHooks.length === 0
            ? undefined
            : Effect.fnUntraced(function* () {
                const out: Array<string> = []

                for (const hook of pinnedEnvHooks) out.push(...(yield* hook()))

                return out
              }),
      })

      const trashOps = openWorkspaceTrash(base, {
        trashMs,
        scheduleSuspend: (payload) =>
          suspendJob.schedule(payload.id, { after: 0, payload }).pipe(Effect.orDie),
        cancelSuspend: (id) => suspendJob.cancel(id).pipe(Effect.orDie),
        scheduleDestroy: (payload, at) =>
          destroyJob
            .schedule(payload.id, at === undefined ? { after: 0, payload } : { at, payload })
            .pipe(Effect.orDie),
        cancelDestroy: (id) => destroyJob.cancel(id).pipe(Effect.orDie),
        scheduleResume: (payload) =>
          resumeJob.schedule(payload.id, { after: 0, payload }).pipe(Effect.orDie),
        list: appsOps.list,
        remixedOf: () => platformPlugins.remix().remixedOf(state.storage),
        onAppDelete:
          onAppDeleteHooks.length === 0
            ? undefined
            : Effect.fnUntraced(function* (appName, appId) {
                for (const hook of onAppDeleteHooks) yield* hook(appName, appId)
              }),
      })

      const fillNow = (): Effect.Effect<void, never, Runtime.HoldingTurn> => appsOps.fill()
      const fillJob = yield* Runtime.makeCallback("directory_fill", fillNow)

      if (
        (yield* appDirectory.unentered(1)).length > 0 ||
        (yield* appDirectory.unindexed(1)).length > 0 ||
        ((yield* appsOps.classifierEnabled()) && (yield* appDirectory.unclassified(1)).length > 0)
      )
        yield* fillJob.schedule("next", { at: Date.now() + 1000, payload: {} }).pipe(Effect.orDie)

      const expireNow = (): Effect.Effect<void, never, Runtime.HoldingTurn> => appsOps.expire()
      const expiryJob = yield* Runtime.makeCallback("preview_expiry", expireNow)

      const suspendJob = yield* Runtime.makeCallback("app_suspend", trashOps.suspendApp)
      const resumeJob = yield* Runtime.makeCallback("app_resume", trashOps.resumeApp)
      const destroyJob = yield* Runtime.makeCallback("app_destroy", trashOps.destroyApp)

      yield* appsOps.schedule()

      const connectionsOps = openWorkspaceConnections(base, {
        verifyOwnerScheduleCall: ownerSchedules.verifyForCall,
      })

      const authApi = openWorkspaceAuthApi(base, {
        setView: appsOps.setView,
        restoreApp: trashOps.restoreApp,
        purgeDeletedApp: trashOps.purgeDeletedApp,
        deletedApps: trashOps.deletedApps,
        collections,
        managementHandlers,
        apiAnswerHandlers,
      })

      loginViewerRef = authApi.loginViewer
      const pagesData = openWorkspacePagesData(base, { act: authApi.act })

      return Runtime.attachObjectMembers(
        {
          environment: appsOps.environment,
          pushKey: appsOps.pushKey,
          pushDevice: appsOps.pushDevice,
          notify: appsOps.notify,
          sendEmail: appsOps.sendEmail,
          pushApp: appsOps.pushApp,
          environments: appsOps.environments,
          join: appsOps.join,
          touch: Effect.fn("WorkspaceDO.touch")(appsOps.touch),
          publicApp: appsOps.publicApp,
          publicAppsAllowed: appsOps.publicAppsAllowed,
          panelOf,
          autoUpdate: appsOps.autoUpdate,
          setAutoUpdate: appsOps.setAutoUpdate,
          panelAbout: appsOps.panelAbout,
          deleteApp: trashOps.deleteApp,
          restoreApp: trashOps.restoreApp,
          purgeDeletedApp: trashOps.purgeDeletedApp,
          deletedApps: trashOps.deletedApps,
          route: appsOps.route,
          alarm: () => appsOps.expire(),
          admit: Effect.fn("WorkspaceDO.admit")(people.admit),
          admitWithLimit: Effect.fn("WorkspaceDO.admitWithLimit")(function* (
            viewer: Viewer | null,
            write: boolean,
          ) {
            const admission = yield* people.admit(viewer)

            const over =
              admission.kind === "member"
                ? personRate(trackedState.storage, admission.person.id, write)
                : null

            return { admission, over }
          }),
          requestLimit: Effect.fn("WorkspaceDO.requestLimit")(
            (personId: PersonId, write: boolean) =>
              Effect.sync(() => personRate(trackedState.storage, personId, write)),
          ),
          viewingAs: authApi.viewingAs,
          viewAsPeople: authApi.viewAsPeople,
          groupCandidates: authApi.groupCandidates,
          groupMembers: authApi.groupMembers,
          loginViewer: authApi.loginViewer,
          loginSessionInfo: Effect.fn("WorkspaceDO.loginSessionInfo")(login.sessionInfo),
          loginParent: Effect.fn("WorkspaceDO.loginParent")(login.parent),
          loginEndParent: authApi.loginEndParent,
          loginSignOut: authApi.loginSignOut,
          /** The apps that may frame this workspace's other apps (the gateway's frame-ancestors). */
          embedding: Effect.fn("WorkspaceDO.embedding")(() => Effect.sync(people.embedding)),
          loginLink: Effect.fn("WorkspaceDO.loginLink")(login.link),
          loginLinkFor: Effect.fn("WorkspaceDO.loginLinkFor")(login.linkFor),
          loginRedeemLink: Effect.fn("WorkspaceDO.loginRedeemLink")(login.redeemLink),
          loginHandoff: Effect.fn("WorkspaceDO.loginHandoff")(login.handoff),
          loginRedeemHandoff: Effect.fn("WorkspaceDO.loginRedeemHandoff")(login.redeemHandoff),
          loginCarry: Effect.fn("WorkspaceDO.loginCarry")(login.carry),
          loginRedeemCarry: Effect.fn("WorkspaceDO.loginRedeemCarry")(login.redeemCarry),
          checkToken: Effect.fn("WorkspaceDO.checkToken")(checkToken),
          checkMcpToken: Effect.fn("WorkspaceDO.checkMcpToken")((token: string, write: boolean) =>
            Effect.gen(function* () {
              const check = yield* checkToken(token)

              if (check.kind !== "valid" || !check.scopes.includes("mcp"))
                return { check, over: null }

              const over = personRate(trackedState.storage, check.person.id, write)

              return { check, over }
            }),
          ),
          oauthRegister: Effect.fn("WorkspaceDO.oauthRegister")(oauth.register),
          oauthAuthorize: authApi.oauthAuthorize,
          oauthDecide: authApi.oauthDecide,
          oauthToken: authApi.oauthToken,
          headlessTicketMake: authApi.headlessTicketMake,
          headlessTicketRedeemWs: authApi.headlessTicketRedeemWs,
          headlessStudioWsTrack: authApi.headlessStudioWsTrack,
          headlessTicketRedeemApp: authApi.headlessTicketRedeemApp,
          oauthRevoke: Effect.fn("WorkspaceDO.oauthRevoke")(oauth.revoke),
          oauthDeviceStart: Effect.fn("WorkspaceDO.oauthDeviceStart")(oauth.deviceStart),
          oauthDeviceFind: Effect.fn("WorkspaceDO.oauthDeviceFind")(oauth.deviceFind),
          oauthDeviceDone: Effect.fn("WorkspaceDO.oauthDeviceDone")(oauth.deviceDone),
          standing: authApi.standing,
          askToJoin: authApi.askToJoin,
          trialStart: Effect.fn("WorkspaceDO.trialStart")(trial.start),
          trialUnclaimed: Effect.fn("WorkspaceDO.trialUnclaimed")(trial.unclaimed),
          trialClaim: Effect.fn("WorkspaceDO.trialClaim")(trial.claim),
          ownerClaimMake: Effect.fn("WorkspaceDO.ownerClaimMake")(ownerClaim.make),
          ownerClaimUsable: Effect.fn("WorkspaceDO.ownerClaimUsable")(ownerClaim.usable),
          ownerClaimRedeem: Effect.fn("WorkspaceDO.ownerClaimRedeem")(ownerClaim.redeem),
          found: Effect.fn("WorkspaceDO.found")(people.found),
          oauthIssue: authApi.oauthIssue,
          tokenFor: Effect.fn("WorkspaceDO.tokenFor")(people.tokenFor),
          makeAdmin: Effect.fn("WorkspaceDO.makeAdmin")(people.makeAdmin),
          whoami: Effect.fn("WorkspaceDO.whoami")(people.whoami),
          api: authApi.api,
          management: authApi.management,
          toolOnlyReads: connectionsOps.toolOnlyReads,
          functionTool: connectionsOps.functionTool,
          previewLive: connectionsOps.previewLiveMethod,
          setPreviewLive: connectionsOps.setPreviewLive,
          catalogFor: connectionsOps.catalogFor,
          connectionCount: connectionsOps.connectionCount,
          findConnections: connectionsOps.findConnections,
          connections: connectionsOps.connectionsMethod,
          connectionSkills: connectionsOps.connectionSkills,
          connectionSkillRead: connectionsOps.connectionSkillRead,
          connectionCall: connectionsOps.connectionCall,
          connectionCallCancel: connectionsOps.connectionCallCancel,
          pageTools: connectionsOps.pageTools,
          account: pagesData.account,
          avatarImage: pagesData.avatarImage,
          avatarOf: Effect.fn("WorkspaceDO.avatarOf")(people.avatarOf),
          iconOf: Effect.fn("WorkspaceDO.iconOf")(people.iconOf),
          iconImage: pagesData.iconImage,
          adoptPicture: pagesData.adoptPicture,
          connectionIcon: connectionsOps.connectionIcon,
          clientDocumented: connectionsOps.clientDocumented,
          signInReturned: connectionsOps.signInReturned,
          accountAction: pagesData.accountAction,
          workspacePage: pagesData.workspacePage,
          eventsPage: pagesData.eventsPage,
          eventRunDetail: pagesData.eventRunDetail,
          recentUses: pagesData.recentUses,
          agentEvents: pagesData.agentEvents,
          personDetail: pagesData.personDetail,
          navCounts: pagesData.navCounts,
          requestPage: pagesData.requestPage,
          asksPage: pagesData.asksPage,
          toolWarnings: connectionsOps.toolWarnings,
          apps: appsOps.apps,
          appsSeenBy: appsOps.appsSeenBy,
          list: appsOps.list,
          gallery: appsOps.gallery,
          appCollections: collections.appCollections,
          changeCollection: collections.changeCollection,
          sidebar: appsOps.sidebar,
          deviceApps: appsOps.deviceApps,
          pinApp: appsOps.pinApp,
          classifyApp: appsOps.classifyApp,
          classifierEnabled: appsOps.classifierEnabled,
          palette: appsOps.palette,
          appOpened: appDirectory.opened,
          findApps: appsOps.findApps,
          appUsed: appDirectory.used,
          toolCalled: toolCalls.record,
          appRunsRecorded: functionRuns.recordBatch,
          recentToolCalls: (person: string, limit: number) =>
            toolCalls.list({
              person,
              credential: undefined,
              app: undefined,
              tool: undefined,
              outcome: undefined,
              limit,
            }),
          recentApps: appsOps.recentApps,
          ownApps: appDirectory.ownedBy,
          appsPage: appsOps.appsPage,
          skilledApps: appsOps.skilledApps,
          agentPicks: appsOps.agentPicks,
          agentAppCounts: appsOps.agentAppCountsMethod,
          outsideApps: appsOps.outsideApps,
          inUse: appsOps.inUse,
          tokens: appsOps.tokens,
          app,
          appStanding: appsOps.appStanding,
          describe,
          filesReserve: appsOps.filesReserve,
          dataReserve: appsOps.dataReserve,
          dataUsage: appsOps.dataUsage,
          filesRelease: appsOps.filesRelease,
          filesRenew: appsOps.filesRenew,
          filesSettle: appsOps.filesSettle,
          filesUnhold: appsOps.filesUnhold,
          filesUsage: appsOps.filesUsage,
          crossRead: appsOps.crossRead,
          previewReach: appsOps.previewReach,
          publishReach: appsOps.publishReach,
          claim: remixStarters.claimApp,
          settle: remixStarters.settleApp,
          addStarter: remixStarters.addStarter,
          startersAdded: remixStarters.startersHere,
          leaveEnv: appsOps.leaveEnv,
          eventSubscribe: eventsOps.subscribe,
          eventUnsubscribe: eventsOps.unsubscribe,
          eventDeliveryResult: eventsOps.deliveryResult,
          checkOwnerScheduleGrant: ownerSchedules.checkGrant,
          grantOwnerScheduleFromBrowser: ownerSchedules.grantFromBrowser,
          ownerScheduleGrantsForApp: ownerSchedules.listGrantsForApp,
          pluginKvGet: Effect.fn("workspace.pluginKvGet")(function* (plugin: string, key: string) {
            const rows = yield* (yield* sql.exec<{ value: string }>(
              "SELECT value FROM plugin_kv WHERE plugin = ? AND key = ?",
              plugin,
              key,
            )).toArray()

            const raw = rows[0]?.value

            if (raw === undefined) return null

            const decoded = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))(raw)

            return Option.isSome(decoded) ? decoded.value : null
          }),
          pluginKvSet: Effect.fn("workspace.pluginKvSet")(function* (
            plugin: string,
            key: string,
            value: Json,
          ) {
            const encoded = JSON.stringify(value)
            const bytes = new TextEncoder().encode(encoded).byteLength

            if (bytes > 256 * 1024) {
              yield* new Refused({
                message: `plugin_kv value for "${key}" is ${bytes} bytes, over the 262144-byte limit`,
              })
            }

            yield* sql.exec(
              "INSERT INTO plugin_kv (plugin, key, value) VALUES (?, ?, ?) ON CONFLICT(plugin, key) DO UPDATE SET value = excluded.value",
              plugin,
              key,
              encoded,
            )
          }),
          pluginKvDelete: Effect.fn("workspace.pluginKvDelete")(function* (
            plugin: string,
            key: string,
          ) {
            yield* sql.exec("DELETE FROM plugin_kv WHERE plugin = ? AND key = ?", plugin, key)
          }),
          pluginKvList: Effect.fn("workspace.pluginKvList")(function* (
            plugin: string,
            prefix?: string,
            limit?: number,
          ) {
            const capped = Math.max(1, Math.min(500, Math.floor(limit ?? 100)))
            const rawPrefix = prefix ?? ""

            const rows =
              rawPrefix.length === 0
                ? yield* (yield* sql.exec<{ key: string; value: string }>(
                    "SELECT key, value FROM plugin_kv WHERE plugin = ? ORDER BY key ASC LIMIT ?",
                    plugin,
                    capped,
                  )).toArray()
                : yield* (yield* sql.exec<{ key: string; value: string }>(
                    "SELECT key, value FROM plugin_kv WHERE plugin = ? AND key >= ? AND substr(key, 1, length(?)) = ? ORDER BY key ASC LIMIT ?",
                    plugin,
                    rawPrefix,
                    rawPrefix,
                    rawPrefix,
                    capped,
                  )).toArray()

            const out: Array<{ readonly key: string; readonly value: Json }> = []

            for (const row of rows) {
              const decoded = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))(
                row.value,
              )

              out.push({ key: row.key, value: Option.isSome(decoded) ? decoded.value : null })
            }

            return out
          }),
        },
        extraMembers,
      )
    })
  }),
) {}

/** WorkspaceDO, reached only by a workspace's id (WorkspaceId): a stub asked for by a name is a type error. */
export default Runtime.keyedBy<WorkspaceId>()(WorkspaceObject)
