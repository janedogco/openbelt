// Typed, snapshot-backed lifecycle hooks for OpenBelt platform plugins:
// - *.before hooks fail closed (deny) on error or timeout
// - triggerAway runs inside Runtime.away when hooks are registered (zero turn churn when empty)
// - fire runs *.after / observer hooks in the background via Runtime.tell with a bounded timeout
import {
  HOOK_NAMES,
  type AppPublishBeforeEvent,
  type ConnectionCallBeforeEvent,
  type DeployBeforeEvent,
  type HookEntry,
  type HookEvents,
  type HookName,
  type McpToolBeforeEvent,
  type SignInBeforeEvent,
  type WorkspaceCreateBeforeEvent,
} from "@openbelt/plugin"
import * as Runtime from "@openbelt/runtime"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"

export { HOOK_NAMES, type HookEntry, type HookEvents, type HookName }

export type HookSnapshot = {
  readonly [K in HookName]: ReadonlyArray<HookEntry<K>>
}

export type MutableHookBuckets = {
  readonly [K in HookName]: Array<HookEntry<K>>
}

export const emptyMutableHookBuckets = (): MutableHookBuckets => ({
  "mail.send": [],
  "signin.before": [],
  "signin.after": [],
  "invite.created": [],
  "workspace.create.before": [],
  "deploy.before": [],
  "deploy.after": [],
  "function.failed": [],
  "mcp.tool.before": [],
  "mcp.tool.after": [],
  "connection.call.before": [],
  "connection.call.after": [],
  "app.publish.before": [],
  "app.publish.after": [],
})

export const emptyHookSnapshot = (): HookSnapshot => emptyMutableHookBuckets()

const BEFORE_HOOK_TIMEOUT = "10 seconds"

const OBSERVER_HOOK_TIMEOUT = "15 seconds"

const isBeforeHook = (name: HookName) =>
  name === "signin.before" ||
  name === "workspace.create.before" ||
  name === "deploy.before" ||
  name === "mcp.tool.before" ||
  name === "connection.call.before" ||
  name === "app.publish.before"

const isDenyableEvent = (
  name: HookName,
  event: HookEvents[HookName],
): event is
  | SignInBeforeEvent
  | WorkspaceCreateBeforeEvent
  | DeployBeforeEvent
  | McpToolBeforeEvent
  | ConnectionCallBeforeEvent
  | AppPublishBeforeEvent => isBeforeHook(name) && Predicate.isObject(event)

const failClosed = <K extends HookName>(name: K, event: HookEvents[K], reason: string) => {
  if (!isDenyableEvent(name, event)) return

  if (event.denyReason === undefined) event.denyReason = reason
}

export type HookRegistry = {
  readonly trigger: <K extends HookName>(
    name: K,
    event: HookEvents[K],
  ) => Effect.Effect<HookEvents[K]>
  readonly triggerAway: <K extends HookName>(
    name: K,
    event: HookEvents[K],
  ) => Effect.Effect<HookEvents[K]>
  readonly fire: <K extends HookName>(name: K, event: HookEvents[K]) => Effect.Effect<void>
  readonly count: (name?: HookName) => number
}

export const openHookRunner = (getSnapshot: () => HookSnapshot): HookRegistry => {
  const trigger = <K extends HookName>(
    name: K,
    event: HookEvents[K],
  ): Effect.Effect<HookEvents[K]> =>
    Effect.fnUntraced(function* () {
      const entries = getSnapshot()[name]

      if (entries.length === 0) return event

      const timeout =
        isBeforeHook(name) || name === "mail.send" ? BEFORE_HOOK_TIMEOUT : OBSERVER_HOOK_TIMEOUT

      for (const entry of entries) {
        const outcome = yield* Effect.suspend(() => entry.callback(event)).pipe(
          Runtime.holdingTimeout(timeout),
          Effect.map((opt) => (Option.isSome(opt) ? ("ok" as const) : ("timeout" as const))),
          Effect.catchCause((cause) =>
            Effect.sync(() => {
              Runtime.say(
                "warn",
                `plugin hook ${entry.pluginId} (${name}) failed: ${Cause.pretty(cause)}`,
                { plugin: entry.pluginId, hook: name },
              )
            }).pipe(Effect.as("error" as const)),
          ),
        )

        if (outcome === "timeout") {
          Runtime.say(
            "warn",
            `plugin hook ${entry.pluginId} (${name}) timed out after ${timeout}`,
            {
              plugin: entry.pluginId,
              hook: name,
            },
          )
          failClosed(name, event, `Policy hook ${entry.pluginId} (${name}) timed out.`)
        } else if (outcome === "error") {
          failClosed(name, event, `Policy hook ${entry.pluginId} (${name}) failed.`)
        }
      }

      return event
    })()

  const triggerAway = <K extends HookName>(
    name: K,
    event: HookEvents[K],
  ): Effect.Effect<HookEvents[K]> =>
    Effect.suspend(() =>
      getSnapshot()[name].length === 0 ? Effect.succeed(event) : Runtime.away(trigger(name, event)),
    )

  const fire = <K extends HookName>(name: K, event: HookEvents[K]): Effect.Effect<void> =>
    Effect.suspend(() =>
      getSnapshot()[name].length === 0 ? Effect.void : Runtime.tell(trigger(name, event)),
    )

  const count = (name?: HookName) => {
    const snap = getSnapshot()

    if (name !== undefined) return snap[name].length

    return (
      snap["mail.send"].length +
      snap["signin.before"].length +
      snap["signin.after"].length +
      snap["invite.created"].length +
      snap["workspace.create.before"].length +
      snap["deploy.before"].length +
      snap["deploy.after"].length +
      snap["function.failed"].length +
      snap["mcp.tool.before"].length +
      snap["mcp.tool.after"].length +
      snap["connection.call.before"].length +
      snap["connection.call.after"].length +
      snap["app.publish.before"].length +
      snap["app.publish.after"].length
    )
  }

  return { trigger, triggerAway, fire, count }
}
