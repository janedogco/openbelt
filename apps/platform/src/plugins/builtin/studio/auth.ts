import type { AgentApps, AgentLevel, Workspace } from "@openbelt/model"
import { reaches } from "../../../auth/door.ts"
import { STUDIO_SCOPE } from "../../../auth/oauth.ts"
import { bearer, crossOrigin, htmlOf, json, WORKSPACE_PAGE } from "../../../lib/http.ts"
import { cappedBody } from "../../../objects/app/index.ts"
import type WorkspaceDO from "../../../objects/workspace/index.ts"
import { startersList } from "../../../objects/workspace/starters.ts"
import { sidebarDataOf, type Top } from "../../../web/home/index.ts"
import { studioDockSlot } from "./web/dock.ts"
import { buildPage } from "./web/page.ts"
import { studioWorkspaces } from "./workspace-module.ts"
import type { StudioGatewayDeps } from "../../contracts/studio.ts"
import { platformPlugins } from "../../kernel/index.ts"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

type WorkspaceNamespace = Effect.Success<typeof WorkspaceDO>

const FormBody = Schema.fromJsonString(
  Schema.Struct({
    form: Schema.optionalKey(Schema.String),
  }),
)

type AuthedPerson = {
  readonly id: string
  readonly email: string
  readonly role: string
  readonly level: AgentLevel
  readonly apps: AgentApps
  readonly credential: string | null
  readonly viaToken: boolean
}

const hasStudioAi = (
  aiInfo:
    | { readonly ok: false }
    | {
        readonly ok: true
        readonly connected: boolean
        readonly apiKeyConfigured: boolean
        readonly stub: boolean
      },
  keylessAiFallback: boolean,
): boolean =>
  aiInfo.ok && (aiInfo.connected || aiInfo.apiKeyConfigured || aiInfo.stub || keylessAiFallback)

/** Enforce Bearer token capability level: "draft" for draft actions, "live" for save/delete. */
const checkLevel = (person: AuthedPerson, minLevel: "draft" | "live", trace: string) => {
  if (!person.viaToken) return undefined

  const allowed =
    minLevel === "draft"
      ? person.level === "draft" || person.level === "live" || person.level === "all"
      : person.level === "live" || person.level === "all"

  if (allowed) return undefined

  return json(
    {
      error:
        minLevel === "live"
          ? `This API token has "${person.level}" access and cannot save or delete apps in Studio.`
          : `This API token has "${person.level}" access and cannot edit apps in Studio.`,
      code: "denied",
      trace,
    },
    403,
  )
}

export const openStudioAuth = (workspaces: WorkspaceNamespace, deps: StudioGatewayDeps) => {
  const { viewerOf, admit, formToken, workspacesForMenu, workspacePicker, keylessAiFallback } = deps

  /** Authenticate as a workspace member via Bearer token OR signed-in browser session. */
  const authMember = Effect.fn("studio.authMember")(function* (
    workspace: Workspace,
    url: URL,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const rawAuth = request.headers["authorization"]
    const tok = bearer(rawAuth)
    const holder = workspaces.getByName(workspace.id)

    if (rawAuth !== undefined && tok === undefined)
      return {
        ok: false as const,
        response: json(
          {
            error: "Invalid Authorization header. Send Authorization: Bearer <token>.",
            code: "denied",
            trace,
          },
          401,
        ),
      }

    if (tok !== undefined) {
      const checked = yield* holder.checkToken(tok)

      if (checked.kind !== "valid")
        return {
          ok: false as const,
          response: json({ error: "Invalid API token.", code: "denied", trace }, 401),
        }

      if (!checked.scopes.includes(STUDIO_SCOPE))
        return {
          ok: false as const,
          response: json(
            {
              error: `Using Studio requires a token granted the "${STUDIO_SCOPE}" scope.`,
              code: "denied",
              trace,
            },
            403,
          ),
        }

      return {
        ok: true as const,
        person: {
          id: checked.person.id,
          email: checked.person.email,
          role: checked.person.role,
          level: checked.level,
          apps: checked.apps,
          credential: checked.credential,
          viaToken: true,
        } satisfies AuthedPerson,
      }
    }

    const who = yield* viewerOf(false, url.host)
    const refusal = yield* admit(workspace, who, true, trace)

    if (refusal !== undefined) return { ok: false as const, response: refusal }

    if (who.viewer === null)
      return {
        ok: false as const,
        response: json(
          { error: "Sign in to use OpenBelt Studio.", code: "signed_out", trace },
          401,
        ),
      }

    const admission = yield* holder.admit(who.viewer)

    if (admission.kind !== "member")
      return {
        ok: false as const,
        response: json(
          { error: "Only workspace members can use Studio.", code: "denied", trace },
          403,
        ),
      }

    return {
      ok: true as const,
      person: {
        id: admission.person.id,
        email: admission.person.email,
        role: admission.person.role,
        level: "all",
        apps: "every",
        credential: null,
        viaToken: false,
      } satisfies AuthedPerson,
    }
  })

  const checkCsrf = Effect.fn("studio.checkCsrf")(function* (
    person: AuthedPerson,
    url: URL,
    form: string | undefined,
    trace: string,
  ) {
    if (person.viaToken) return undefined

    const request = yield* HttpServerRequest
    const crossed = crossOrigin(request.headers, url.origin)

    if (crossed !== undefined || request.headers["origin"] === undefined)
      return json({ error: "Cross-origin Studio write refused.", code: "denied", trace }, 403)

    const expected = yield* formToken(person.email, url.host)

    if (form !== expected)
      return json({ error: "Reload the page and try again.", code: "denied", trace }, 403)

    return undefined
  })

  const checkFormCsrf = Effect.fnUntraced(function* (
    person: AuthedPerson,
    url: URL,
    trace: string,
  ) {
    const request = yield* HttpServerRequest
    const body = yield* cappedBody(request, 2048)

    if (body.kind === "read" && body.bytes.length > 0) {
      const parsed = Schema.decodeUnknownOption(FormBody)(new TextDecoder().decode(body.bytes))

      return yield* checkCsrf(
        person,
        url,
        Option.isSome(parsed) ? parsed.value.form : undefined,
        trace,
      )
    }

    return yield* checkCsrf(person, url, undefined, trace)
  })

  const ensureManageOrDraft = Effect.fn("studio.ensureManageOrDraft")(function* (
    workspace: Workspace,
    appName: string,
    person: AuthedPerson,
    trace: string,
  ) {
    const holder = workspaces.getByName(workspace.id)
    const standing = yield* holder.appStanding(appName, person.id, person.apps)

    if (standing !== null) {
      if (!standing.reached) {
        return {
          ok: false as const,
          response: json(
            {
              error: `This API token does not have access to "${appName}".`,
              code: "denied",
              trace,
            },
            403,
          ),
        }
      }

      if (standing.standing !== "manage") {
        return {
          ok: false as const,
          response: json(
            {
              error: `Only the owner of "${appName}" or a workspace admin can edit it in Studio.`,
              code: "denied",
              trace,
            },
            403,
          ),
        }
      }
    } else if (!reaches(person.apps, { id: person.id, email: person.email }, appName, null)) {
      return {
        ok: false as const,
        response: json(
          { error: `This API token does not have access to "${appName}".`, code: "denied", trace },
          403,
        ),
      }
    }

    return { ok: true as const, record: standing?.record ?? null }
  })

  const buildPageRoute = Effect.fn("studio.buildPage")(function* (
    workspace: Workspace,
    workspaceOrigin: string,
    url: URL,
    trace: string,
  ) {
    const who = yield* viewerOf(false, url.host)
    const refusal = yield* admit(workspace, who, false, trace)

    if (refusal !== undefined) return refusal

    const viewer = who.checked ? null : who.viewer
    const holder = workspaces.getByName(workspace.id)

    const [aiInfo, runnerConnected] = yield* Effect.all(
      [
        platformPlugins.ai().connectInfo(workspace.id, viewer),
        viewer === null
          ? Effect.succeed(false)
          : studioWorkspaces.getByName(workspace.id).studioRunnerConnectedForEmail(viewer.email),
      ],
      { concurrency: 2 },
    )

    if (!hasStudioAi(aiInfo, keylessAiFallback) && !runnerConnected) {
      return HttpServerResponse.redirect(
        `${workspaceOrigin}/_ai/connect?return=${encodeURIComponent("/build")}`,
        { status: 302 },
      )
    }

    const [sb, counts, form, wsList] = yield* Effect.all(
      [
        holder.sidebar(viewer?.email ?? null),
        holder.navCounts(viewer, url.origin),
        viewer === null ? Effect.succeed("") : formToken(viewer.email, url.host),
        workspacesForMenu(workspace, url, viewer),
      ],
      { concurrency: 4 },
    )

    const top: Top = {
      switcher: workspacePicker(workspace, url),
      workspaces: wsList,
      viewer: viewer === null ? null : { ...viewer, avatar: sb.avatar },
      icon: sb.icon,
      signOut: who.session !== null,
      sidebar: sidebarDataOf(
        sb,
        viewer === null ? 0 : startersList().length,
        form === "" ? null : form,
        counts.needs,
        counts.requests,
      ),
      studioDock: viewer !== null ? studioDockSlot(form === "" ? null : form) : undefined,
    }

    return htmlOf(
      buildPage({
        top,
        workspace: workspace.name,
        admin: sb.admin,
        form,
      }),
      { headers: WORKSPACE_PAGE },
    )
  })

  return {
    checkLevel,
    authMember,
    checkCsrf,
    checkFormCsrf,
    ensureManageOrDraft,
    buildPageRoute,
  }
}

export type StudioAuth = ReturnType<typeof openStudioAuth>

export type StudioWorkspaces = WorkspaceNamespace
