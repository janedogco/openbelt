import AgentDO, { agentActorId, studioPreviewOf } from "../objects/studio/agent.ts"
import { cappedBody } from "../objects/app/index.ts"
import { colorOfName } from "../lib/colors.ts"
import { reaches } from "../auth/door.ts"
import { appOrigin } from "@openbelt/model/hosts"
import { json } from "../lib/http.ts"
import { AppName, appNameProblem, isSlug, type Workspace } from "@openbelt/model"
import type { GatewayContext } from "./context.ts"
import type { StudioAuth } from "./studio-auth.ts"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

const BuildBody = Schema.fromJsonString(
  Schema.Struct({
    prompt: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(8000)),
    app: Schema.optionalKey(AppName),
    form: Schema.optionalKey(Schema.String),
  }),
)

const STOP_WORDS = new Set([
  "a",
  "an",
  "the",
  "for",
  "my",
  "our",
  "to",
  "of",
  "and",
  "with",
  "that",
  "this",
  "site",
  "app",
  "web",
  "page",
  "build",
  "make",
  "create",
  "simple",
  "small",
  "new",
])

const slugFromPrompt = (prompt: string): string => {
  const words = prompt
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w))
    .slice(0, 3)

  const candidate = words.join("-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 28)

  if (candidate.length >= 2 && isSlug(candidate) && appNameProblem(candidate) === undefined)
    return candidate

  return `studio-${Math.random().toString(36).slice(2, 6)}`
}

export const openStudioSessions = (ctx: GatewayContext, studioAuth: StudioAuth) => {
  const { workspaces, apps } = ctx
  const { authMember, checkCsrf, checkLevel, ensureManageOrDraft } = studioAuth
  const agents = AgentDO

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

    const holder = workspaces.getByName(workspace.id)
    const agentNs = yield* agents
    const requestedApp = parsed.value.app

    let chosenApp = requestedApp ?? slugFromPrompt(parsed.value.prompt)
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

      const base = chosenApp.replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 28)

      const first =
        base.length >= 2 && isSlug(base) && appNameProblem(base) === undefined
          ? base
          : `studio-${Math.random().toString(36).slice(2, 6)}`

      const candidates: Array<{ readonly app: string; readonly preview: string }> = [
        { app: first, preview: studioPreviewOf(auth.person.id, first) },
      ]

      const stem = base.slice(0, 24).replace(/-+$/, "") || "studio"

      for (let n = 2; n <= 20; n += 1) {
        const name = `${stem}-${n}`

        candidates.push({ app: name, preview: studioPreviewOf(auth.person.id, name) })
      }

      for (let i = 0; i < 4; i += 1) {
        const name = `${stem.slice(0, 22).replace(/-+$/, "") || "studio"}-${Math.random().toString(36).slice(2, 6)}`

        candidates.push({ app: name, preview: studioPreviewOf(auth.person.id, name) })
      }

      const claimed = yield* holder.studioClaimSlug(auth.person.id, candidates)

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

    const stub = agentNs.getByName(agentActorId(workspace.id, auth.person.id, chosenApp))
    const requestId = `build-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

    const said = yield* stub
      .say(
        {
          workspace: { id: workspace.id, name: workspace.name },
          app: chosenApp,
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
      if (reservedNewSlug) yield* holder.studioClear(auth.person.id, chosenApp)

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

    yield* holder.studioTouch(auth.person.id, chosenApp, said.preview)

    return json({
      ok: true,
      app: chosenApp,
      color: colorOfName(chosenApp),
      preview: said.preview,
      url: `/a/${encodeURIComponent(chosenApp)}?edit=1`,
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

    const tracked = (yield* holder.studioSessions(auth.person.id)).filter((row) =>
      reaches(auth.person.apps, { id: auth.person.id, email: auth.person.email }, row.app, null),
    )

    if (tracked.length === 0) return json({ items: [], trace })

    const agentNs = yield* agents

    const inspected = yield* Effect.forEach(
      tracked,
      (row) =>
        Effect.gen(function* () {
          const stub = agentNs.getByName(agentActorId(workspace.id, auth.person.id, row.app))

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
          const draftVersion = previewVersion ?? agentView.draftVersion
          const hasLive = liveVersion !== null
          const hasDraft = draftVersion !== null && draftVersion !== liveVersion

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
            url: `/a/${encodeURIComponent(row.app)}?edit=1`,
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
