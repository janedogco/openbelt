import * as Runtime from "@openbelt/runtime"
import { localViewer } from "@openbelt/runtime/admission"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import { AI_CONFIG } from "../../ai/index.ts"
import ApexDO, { APEX } from "../apex/index.ts"
import AppDO from "../app/index.ts"
import { BILLING_CONFIG, type Plan } from "../../billing/index.ts"
import { CLASSIFIER_CONFIG } from "../../ai/classifier.ts"
import { APP_MAILER } from "../../lib/mail.ts"
import type { PersonId, Viewer, WorkspaceId } from "@openbelt/model"
import { personRate } from "../../lib/rate.ts"
import { openHosts, SIGNIN } from "../../auth/session.ts"
import { REACH } from "../../connections/upstream.ts"
import { openWorkspaceApps } from "./apps.ts"
import { openWorkspaceAuthApi } from "./auth-api.ts"
import { openWorkspaceConnections } from "./connections-ops.ts"
import { createWorkspaceBase } from "./context.ts"
import { initWorkspaceEventsSchema, openWorkspaceEvents } from "./events.ts"
import { initOwnerScheduleGrantsSchema, openWorkspaceOwnerSchedules } from "./owner-schedules.ts"
import { openWorkspacePagesData } from "./pages-data.ts"
import { openRemixStarters } from "./remix-starters.ts"
import { initWorkspaceStudioSchema, openWorkspaceStudio, STUDIO_LEASE_PREFIX } from "./studio.ts"
import { openWorkspaceStudioRunner } from "./studio-runner.ts"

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

    const billingConfig = yield* BILLING_CONFIG.pipe(Effect.orDie)

    const aiConfig = yield* AI_CONFIG.pipe(Effect.orDie)

    const classifierConfig = yield* CLASSIFIER_CONFIG.pipe(Effect.orDie)

    const appMailer = yield* APP_MAILER.pipe(Effect.orDie)

    return Effect.gen(function* () {
      const { sql } = state.storage

      yield* sql.exec(`CREATE TABLE IF NOT EXISTS apps (
        name TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE, owner TEXT NOT NULL, created TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '')`)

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

      yield* sql.exec(`CREATE TABLE IF NOT EXISTS ai_credentials (
        person TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        client_id TEXT NOT NULL,
        host_id TEXT NOT NULL,
        email TEXT,
        scopes TEXT NOT NULL,
        access_token TEXT NOT NULL,
        refresh_token TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        updated TEXT NOT NULL)`)

      const aiCredCols = new Set(
        (yield* (yield* sql.exec<{ name: string }>(
          "SELECT name FROM pragma_table_info('ai_credentials')",
        )).toArray()).map((c) => c.name),
      )

      if (!aiCredCols.has("base_url"))
        yield* sql.exec("ALTER TABLE ai_credentials ADD COLUMN base_url TEXT")

      if (!aiCredCols.has("model"))
        yield* sql.exec("ALTER TABLE ai_credentials ADD COLUMN model TEXT")

      if (!aiCredCols.has("label"))
        yield* sql.exec("ALTER TABLE ai_credentials ADD COLUMN label TEXT")

      if (!aiCredCols.has("meta"))
        yield* sql.exec("ALTER TABLE ai_credentials ADD COLUMN meta TEXT")

      yield* sql.exec(`CREATE TABLE IF NOT EXISTS ai_pending (
        state TEXT PRIMARY KEY,
        person TEXT NOT NULL,
        verifier TEXT NOT NULL,
        nonce TEXT NOT NULL,
        redirect_uri TEXT NOT NULL,
        client_id TEXT,
        host_id TEXT NOT NULL,
        return_to TEXT NOT NULL,
        created INTEGER NOT NULL)`)

      const aiPendingCols = new Set(
        (yield* (yield* sql.exec<{ name: string }>(
          "SELECT name FROM pragma_table_info('ai_pending')",
        )).toArray()).map((c) => c.name),
      )

      if (!aiPendingCols.has("provider"))
        yield* sql.exec(
          "ALTER TABLE ai_pending ADD COLUMN provider TEXT NOT NULL DEFAULT 'chatgpt'",
        )

      if (!aiPendingCols.has("scope"))
        yield* sql.exec("ALTER TABLE ai_pending ADD COLUMN scope TEXT NOT NULL DEFAULT 'personal'")

      yield* sql.exec(`CREATE TABLE IF NOT EXISTS environments (
        name TEXT PRIMARY KEY, note TEXT NOT NULL, touched INTEGER NOT NULL, touched_by TEXT NOT NULL)`)
      yield* sql.exec(`CREATE TABLE IF NOT EXISTS environment_apps (
        env TEXT NOT NULL, app_id TEXT NOT NULL, PRIMARY KEY (env, app_id))`)

      yield* initWorkspaceStudioSchema(sql)
      yield* initWorkspaceEventsSchema(sql)
      yield* initOwnerScheduleGrantsSchema(sql)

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
        state,
        appDOs,
        apex,
        {
          idleMs,
          secretsKey,
          reach,
          accessMs,
          outside,
          localAdmin,
          billingConfig,
          aiConfig,
          classifierConfig,
          appMailer,
        },
        listed,
        (person) => (onPersonRemoved === undefined ? Effect.void : onPersonRemoved(person)),
        (email) => (onRegrouped === undefined ? Effect.void : onRegrouped(email)),
      )

      const eventsOps = yield* openWorkspaceEvents(base)

      onPersonRemoved = eventsOps.revokePerson
      onRegrouped = eventsOps.regroupPerson

      readSummary = () =>
        Effect.gen(function* () {
          return {
            plan: (yield* base.billing.limits()).id,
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
        app,
        panelOf,
        describe,
        checkToken,
      } = base

      if (state.storage.kv.get("apex_listed") !== true)
        yield* listJob.schedule("all", { after: "1 second", payload: "*" }).pipe(Effect.orDie)

      const remixStarters = openRemixStarters(base)

      const appsOps = openWorkspaceApps(base, {
        scheduleFill: (waitMs) =>
          fillJob.schedule("next", { at: Date.now() + waitMs, payload: {} }).pipe(Effect.orDie),
        scheduleExpiry: (at) =>
          expiryJob.schedule("previews", { at, payload: {} }).pipe(Effect.orDie),
        onAppPrivate: eventsOps.revokePrivateApp,
        remixedOf: remixStarters.remixedOf,
        startersHere: remixStarters.startersHere,
        startersTaken: remixStarters.startersTaken,
      })

      const fillNow = (): Effect.Effect<void, never, Runtime.HoldingTurn> => appsOps.fill()
      const fillJob = yield* Runtime.makeCallback("directory_fill", fillNow)

      if (
        (yield* appDirectory.unentered(1)).length > 0 ||
        (yield* appDirectory.unindexed(1)).length > 0 ||
        (appsOps.classifierEnabled() && (yield* appDirectory.unclassified(1)).length > 0)
      )
        yield* fillJob.schedule("next", { at: Date.now() + 1000, payload: {} }).pipe(Effect.orDie)

      const expireNow = (): Effect.Effect<void, never, Runtime.HoldingTurn> => appsOps.expire()
      const expiryJob = yield* Runtime.makeCallback("preview_expiry", expireNow)

      yield* appsOps.schedule()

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

      const connectionsOps = openWorkspaceConnections(base, {
        verifyOwnerScheduleCall: ownerSchedules.verifyForCall,
      })

      const authApi = openWorkspaceAuthApi(base, {
        setView: appsOps.setView,
        verifyOwnerScheduleCall: ownerSchedules.verifyForCall,
        consumeDailyAiBudget: ownerSchedules.consumeDailyAiBudget,
        listOwnerScheduleGrants: ownerSchedules.listGrantsForApp,
        revokeOwnerSchedule: ownerSchedules.revokeGrant,
      })

      loginViewerRef = authApi.loginViewer
      const pagesData = openWorkspacePagesData(base, { act: authApi.act })
      const studioOps = openWorkspaceStudio(base)
      const studioRunner = openWorkspaceStudioRunner(base)

      return {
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
        appDevices: appsOps.appDevices,
        setAppDevice: appsOps.setAppDevice,
        panelAbout: appsOps.panelAbout,
        deleteApp: appsOps.deleteApp,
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
              ? personRate(state.storage, admission.person.id, write)
              : null

          return { admission, over }
        }),
        requestLimit: Effect.fn("WorkspaceDO.requestLimit")((personId: PersonId, write: boolean) =>
          Effect.sync(() => personRate(state.storage, personId, write)),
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
        loginDesktopConnect: Effect.fn("WorkspaceDO.loginDesktopConnect")(login.desktopConnect),
        loginRedeemDesktopConnect: Effect.fn("WorkspaceDO.loginRedeemDesktopConnect")(
          login.redeemDesktopConnect,
        ),
        checkToken: Effect.fn("WorkspaceDO.checkToken")(function* (token: string) {
          if (token.startsWith(STUDIO_LEASE_PREFIX)) {
            return yield* studioOps.checkStudioMcpLease(token)
          }

          return yield* checkToken(token)
        }),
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
        scim: authApi.scim,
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
        billingPage: pagesData.billingPage,
        applyStripeEvent: authApi.applyStripeEvent,
        setBillingPlan: authApi.setBillingPlan,
        eventsPage: pagesData.eventsPage,
        recentUses: pagesData.recentUses,
        agentEvents: pagesData.agentEvents,
        personDetail: pagesData.personDetail,
        navCounts: pagesData.navCounts,
        requestPage: pagesData.requestPage,
        devicesPage: pagesData.devicesPage,
        desktopDevice: pagesData.desktopDevice,
        asksPage: pagesData.asksPage,
        toolWarnings: connectionsOps.toolWarnings,
        apps: appsOps.apps,
        appsSeenBy: appsOps.appsSeenBy,
        list: appsOps.list,
        gallery: appsOps.gallery,
        sidebar: appsOps.sidebar,
        pinApp: appsOps.pinApp,
        classifyApp: appsOps.classifyApp,
        classifierEnabled: Effect.fn("WorkspaceDO.classifierEnabled")(() =>
          Effect.succeed(appsOps.classifierEnabled()),
        ),
        palette: appsOps.palette,
        appOpened: appDirectory.opened,
        findApps: appsOps.findApps,
        appUsed: appDirectory.used,
        toolCalled: toolCalls.record,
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
        claim: remixStarters.claimApp,
        settle: remixStarters.settleApp,
        addStarter: remixStarters.addStarter,
        remixOffer: remixStarters.remixOffer,
        remixLook: remixStarters.remixLook,
        remixName: remixStarters.remixName,
        remix: remixStarters.remix,
        remixedFrom: remixStarters.remixedFrom,
        startersAdded: remixStarters.startersHere,
        aiStatusFor: authApi.aiStatusFor,
        aiResolveStep: authApi.aiResolveStep,
        aiResolveFunction: authApi.aiResolveFunction,
        aiResolveOwnerSchedule: authApi.aiResolveOwnerSchedule,
        aiResolveAgent: authApi.aiResolveAgent,
        aiConnectInfo: authApi.aiConnectInfo,
        aiOpenRouterFinish: authApi.aiOpenRouterFinish,
        aiKeySave: authApi.aiKeySave,
        aiSiwcStart: authApi.aiSiwcStart,
        aiSiwcFinish: authApi.aiSiwcFinish,
        studioTouch: studioOps.studioTouch,
        studioMcpLease: studioOps.studioMcpLease,
        studioClaimSlug: studioOps.studioClaimSlug,
        studioHasSession: studioOps.studioHasSession,
        studioClearArchived: studioOps.studioClearArchived,
        studioArchive: studioOps.studioArchive,
        studioRestore: studioOps.studioRestore,
        studioClear: studioOps.studioClear,
        leaveEnv: appsOps.leaveEnv,
        studioIsArchived: studioOps.studioIsArchived,
        studioSessions: studioOps.studioSessions,
        studioArchivedFor: studioOps.studioArchivedFor,
        studioRunnerTicketMake: studioRunner.studioRunnerTicketMake,
        studioRunnerTicketRedeem: studioRunner.studioRunnerTicketRedeem,
        studioRunnerStatus: studioRunner.studioRunnerStatus,
        studioRunnerConnectedForEmail: studioRunner.studioRunnerConnectedForEmail,
        studioRunnerDispatch: studioRunner.studioRunnerDispatch,
        studioRunnerStop: studioRunner.studioRunnerStop,
        fetch: studioRunner.fetch,
        webSocketMessage: studioRunner.webSocketMessage,
        webSocketClose: studioRunner.webSocketClose,
        eventSubscribe: eventsOps.subscribe,
        eventUnsubscribe: eventsOps.unsubscribe,
        eventDeliveryResult: eventsOps.deliveryResult,
        checkOwnerScheduleGrant: ownerSchedules.checkGrant,
        grantOwnerScheduleFromBrowser: ownerSchedules.grantFromBrowser,
        ownerScheduleGrantsForApp: ownerSchedules.listGrantsForApp,
      }
    })
  }),
) {}

/** WorkspaceDO, reached only by a workspace's id (WorkspaceId): a stub asked for by a name is a type error. */
export default Runtime.keyedBy<WorkspaceId>()(WorkspaceObject)
