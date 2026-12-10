import { WorkspaceId } from "@openbelt/model"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { studioKeylessFallback } from "../lib/ai-shared.ts"
import { platformPlugins } from "../plugins/kernel/index.ts"
import { FRAME_SENT, type GatewayContext, refererEnv } from "./context.ts"

export const wirePluginStorageBridge = (ctx: GatewayContext) => {
  platformPlugins.setStorageBridge((pluginId, workspaceId) => {
    const validId = Option.getOrUndefined(Schema.decodeUnknownOption(WorkspaceId)(workspaceId))

    if (validId === undefined)
      return {
        get: () => Effect.succeed(null),
        set: () => Effect.void,
        remove: () => Effect.void,
        list: () => Effect.succeed([]),
      }

    return {
      get: (key) => ctx.workspaces.getByName(validId).pluginKvGet(pluginId, key).pipe(Effect.orDie),
      set: (key, value) =>
        ctx.workspaces.getByName(validId).pluginKvSet(pluginId, key, value).pipe(Effect.orDie),
      remove: (key) =>
        ctx.workspaces.getByName(validId).pluginKvDelete(pluginId, key).pipe(Effect.orDie),
      list: (prefix, limit) =>
        ctx.workspaces.getByName(validId).pluginKvList(pluginId, prefix, limit).pipe(Effect.orDie),
    }
  })
}

export const openGatewayPlugins = Effect.fn("gateway.openPlugins")(function* (ctx: GatewayContext) {
  const {
    signIn,
    studioEnabled,
    publicHost,
    session,
    baseOf,
    names,
    workspaceExists,
    viewerOf,
    admit,
    workspacePicker,
  } = ctx

  const aiGateway = yield* platformPlugins.ai().openGateway({
    viewerOf,
    formToken: (email, onHost) => session.formToken(email, onHost),
    runOperation: ctx.runOperation,
  })

  const connectionsRoutes = platformPlugins.connections().openGateway({
    viewerOf,
    refererEnv,
  })

  const desktopRoutes = yield* platformPlugins.desktopAuth().openGateway({
    signIn,
    formToken: (email, onHost) => session.formToken(email, onHost),
    sealPersonSession: (s) => session.seal({ kind: "person", ...s }),
    viewerOf,
    baseOf,
  })

  const headlessRoutes = yield* platformPlugins.headless().openGateway({
    signIn,
    studioEnabled,
    sealPersonSession: (s) => session.seal({ kind: "person", ...s }),
    viewerOf,
    workspacePicker,
    frameSentCookie: FRAME_SENT,
  })

  const ownerScheduleRoutes = yield* platformPlugins.ownerSchedules().openGateway({
    viewerOf,
    formToken: (subject, onHost) => session.formToken(subject, onHost),
    runOperation: ctx.runOperation,
  })

  const remixRoutes = platformPlugins.remix().openGateway({
    publicHost,
    workspaceNamed: names.named,
    workspaceExists,
    viewerOf,
    admit,
    formToken: (email, onHost) => session.formToken(email, onHost),
  })

  const studioRoutes = yield* platformPlugins.studio().openGateway({
    viewerOf,
    admit,
    formToken: (email, onHost) => session.formToken(email, onHost),
    workspacesForMenu: ctx.workspacesForMenu,
    workspacePicker,
    keylessAiFallback: studioKeylessFallback(ctx.aiConfig),
  })

  return {
    aiGateway,
    connectionsRoutes,
    desktopRoutes,
    headlessRoutes,
    ownerScheduleRoutes,
    remixRoutes,
    studioRoutes,
  }
})
