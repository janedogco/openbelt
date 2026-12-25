import type { AgentApps } from "@openbelt/model"
import * as Effect from "effect/Effect"
import type { StudioWorkspaces } from "./auth.ts"

export const linksForSave = Effect.fn("studio.linksForSave")(function* (
  workspace: ReturnType<StudioWorkspaces["getByName"]>,
  id: string,
  env: string,
  person: string,
  scope: AgentApps,
) {
  const links = (yield* workspace.previewReach(id, env))?.apps ?? null

  if (links === null) return { apps: null }

  if (links === "every" || links === "yours") return { error: "Invalid Studio preview access." }

  for (const name of links) {
    const found = yield* workspace.appStanding(name, person, scope)

    if (!found?.reached || found.standing !== "manage")
      return { error: `Cannot save this connection to ${name}. Check your app access.` }
  }

  return { apps: links }
})

export const hasStudioDraft = Effect.fn("studio.hasDraft")(function* (
  workspace: ReturnType<StudioWorkspaces["getByName"]>,
  record: { readonly id: string } | null,
  env: string,
  previewVersion: string | null,
  liveVersion: string | null,
  agentVersion: string | null,
) {
  const version = previewVersion ?? agentVersion

  if (version === null) return false

  if (version !== liveVersion) return true

  if (!record || previewVersion === null) return false

  return (yield* workspace.previewReach(record.id, env))?.changed === true
})

export const isLinkedCopy = (apps: AgentApps | undefined, name: string) =>
  Array.isArray(apps) && apps.length === 1 && apps[0] === name

export const discardStudioPreview = Effect.fn("studio.discardPreview")(function* (
  workspace: ReturnType<StudioWorkspaces["getByName"]>,
  id: string,
  env: string,
  trace: string,
) {
  const links = (yield* workspace.previewReach(id, env))?.apps

  if (links && links !== "every" && links !== "yours") {
    for (const name of links) {
      const target = yield* workspace.app(name)

      if (!target || target.id === id) continue

      if (isLinkedCopy((yield* workspace.previewReach(target.id, env))?.apps, name))
        yield* workspace.leaveEnv(env, target.id, "discarded in Studio", trace)
    }
  }

  yield* workspace.leaveEnv(env, id, "discarded in Studio", trace)
})
