import { hasStudioDraft } from "./links.ts"
import { AppName, type Workspace } from "@openbelt/model"
import { appOrigin } from "@openbelt/model/hosts"
import { reaches } from "../../../../auth/door.ts"
import { colorOfName } from "../../../../lib/colors.ts"
import { json } from "../../../../lib/http.ts"
import { StudioSelection, agentActorId, slugCandidatesFor } from "../../../../lib/studio.ts"
import type AppDO from "../../../../objects/app/index.ts"
import { cappedBody } from "../../../../objects/app/index.ts"
import type AgentDO from "./agent/agent.ts"
import type { StudioAuth, StudioWorkspaces } from "./auth.ts"
import { studioWorkspaces } from "./workspace-module.ts"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

type AppNamespace = Effect.Success<typeof AppDO>

type AgentNamespace = Effect.Success<typeof AgentDO>

const BuildBody = Schema.fromJsonString(
  Schema.Struct({
    selection: Schema.optionalKey(StudioSelection),
    prompt: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(8000)),
    app: Schema.optionalKey(AppName),
    form: Schema.optionalKey(Schema.String),
  }),
)

export const openStudioSessions = (
  workspaces: StudioWorkspaces,
  apps: AppNamespace,
  agents: AgentNamespace,
  studioAuth: StudioAuth,
) => {
  const { authMember, checkCsrf, checkLevel, ensureManageOrDraft } = studioAuth

  const buildRoute = Effect.fnUntraced(function* (
    workspace: Workspace,
    workspaceOrigin: string,
    url: URL,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const auth = yield* authMember(workspace, url, trace)

    if (!auth.ok) return auth.response

    const levelErr = checkLevel(auth.person, "draft", trace)

    if (levelErr !== undefined) return levelErr

    const body = yield* cappedBody(request, 16_384)

    if (body.kind !== "read")
      return json({ error: "Prompt is too large.", code: "invalid", trace }, 400)

    const parsed = Schema.decodeUnknownOption(BuildBody)(new TextDecoder().decode(body.bytes))

    if (Option.isNone(parsed))
      return json({ error: 'Send {"prompt": "..."}.', code: "invalid", trace }, 400)

    const csrfErr = yield* checkCsrf(auth.person, url, parsed.value.form, trace)

    if (csrfErr !== undefined) return csrfErr

    const studioHolder = studioWorkspaces.getByName(workspace.id)
    const requestedApp = parsed.value.app

    let chosenApp = requestedApp ?? ""
    let reservedNewSlug = false

    if (requestedApp !== undefined) {
      const perm = yield* ensureManageOrDraft(workspace, requestedApp, auth.person, trace)

      if (!perm.ok) return perm.response
    } else {
      if (auth.person.apps !== "every" && auth.person.apps !== "yours") {
        return json(
          {
            error:
              'This API token is scoped to specific apps; pass an allowed "app" name to build.',
            code: "denied",
            trace,
          },
          403,
        )
      }

      const candidates = slugCandidatesFor(auth.person.id, parsed.value.prompt)
      const claimed = yield* studioHolder.studioClaimSlug(auth.person.id, candidates)

      if (claimed === null) {
        return json(
          {
            error: "Could not allocate a unique app name. Pass an explicit app name.",
            code: "conflict",
            trace,
          },
          409,
        )
      }

      chosenApp = claimed.app
      reservedNewSlug = true
    }

    const stub = agents.getByName(agentActorId(workspace.id, auth.person.id, chosenApp))
    const requestId = `build-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

    const said = yield* stub
      .say(
        {
          workspace: { id: workspace.id, name: workspace.name },
          app: chosenApp,
          selection: parsed.value.selection ?? null,
          searchApps: auth.person.apps,
          person: { id: auth.person.id, email: auth.person.email },
          origin: workspaceOrigin,
        },
        parsed.value.prompt,
        requestId,
        "queue",
      )
      .pipe(
        Effect.catchTag("Refused", (e) =>
          Effect.succeed({
            ok: false as const,
            code: "denied" as const,
            message: e.message,
            connectUrl: null,
            view: null,
          }),
        ),
      )

    if (!said.ok) {
      if (reservedNewSlug) yield* studioHolder.studioClear(auth.person.id, chosenApp)

      return json(
        {
          ok: false,
          code: said.code,
          message: said.message,
          connectUrl: said.connectUrl,
          app: chosenApp,
          trace,
        },
        said.code === "needs_token" ? 401 : 403,
      )
    }

    yield* studioHolder.studioTouch(auth.person.id, chosenApp, said.preview)

    return json({
      ok: true,
      app: chosenApp,
      color: colorOfName(chosenApp),
      preview: said.preview,
      url: `/d/${encodeURIComponent(chosenApp)}`,
      draftUrl: `${appOrigin(workspaceOrigin, chosenApp)}/_preview/${encodeURIComponent(said.preview)}/`,
      view: said.view,
      trace,
    })
  })

  const sessionsRoute = Effect.fnUntraced(function* (
    workspace: Workspace,
    url: URL,
    trace: string,
  ) {
    const auth = yield* authMember(workspace, url, trace)

    if (!auth.ok) return auth.response

    const holder = workspaces.getByName(workspace.id)
    const studioHolder = studioWorkspaces.getByName(workspace.id)

    const tracked = (yield* studioHolder.studioSessions(auth.person.id)).filter((row) =>
      reaches(auth.person.apps, { id: auth.person.id, email: auth.person.email }, row.app, null),
    )

    if (tracked.length === 0) return json({ items: [], trace })

    const inspected = yield* Effect.forEach(
      tracked,
      (row) =>
        Effect.gen(function* () {
          const stub = agents.getByName(agentActorId(workspace.id, auth.person.id, row.app))

          const [record, agentView] = yield* Effect.all(
            [holder.app(row.app), stub.view().pipe(Effect.orElseSucceed(() => null))],
            { concurrency: 2 },
          )

          if (agentView === null) return null

          let liveVersion: string | null = null
          let previewVersion: string | null = null
          let appColor = colorOfName(row.app)
          let appTitle = row.app

          if (record !== null) {
            const appStub = apps.getByName(record.id)

            const [panelInfo, prevVersion, cfg] = yield* Effect.all(
              [
                appStub.panel(false).pipe(Effect.orElseSucceed(() => null)),
                appStub.envVersion(row.preview).pipe(Effect.orElseSucceed(() => undefined)),
                appStub.config().pipe(Effect.orElseSucceed(() => null)),
              ],
              { concurrency: 3 },
            )

            liveVersion = panelInfo?.live?.version ?? null
            previewVersion = prevVersion ?? null

            if (cfg?.color !== undefined && /^#[0-9a-f]{6}$/i.test(cfg.color)) appColor = cfg.color

            if (cfg?.title !== undefined && cfg.title.trim() !== "") appTitle = cfg.title.trim()
          }

          const building = agentView.state === "working"

          const hasLive = liveVersion !== null

          const hasDraft = yield* hasStudioDraft(
            holder,
            record,
            row.preview,
            previewVersion,
            liveVersion,
            agentView.draftVersion,
          )

          if (!building && hasLive && !hasDraft) return null

          if (!building && !hasLive && !hasDraft && agentView.items.length === 0) return null

          return {
            app: row.app,
            title: appTitle,
            color: appColor,
            state: building ? ("working" as const) : ("draft" as const),
            step: building ? (agentView.step ?? "Building…") : null,
            startedAt: building ? agentView.startedAt : null,
            stopped: !building && agentView.ended !== null,
            unsaved: !hasLive,
            updatedAt: row.updatedAt,
            url: `/d/${encodeURIComponent(row.app)}`,
          }
        }),
      { concurrency: 6 },
    )

    const items = inspected
      .filter((x) => x !== null)
      .toSorted((a, b) => {
        if (a.state !== b.state) return a.state === "working" ? -1 : 1

        return b.updatedAt - a.updatedAt
      })

    return json({ items, trace })
  })

  return {
    buildRoute,
    sessionsRoute,
  }
}
