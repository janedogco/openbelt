// Host-provided virtual modules for external OpenBelt platform plugins:
// registers static host Effect v4 modules + `@openbelt/plugin` via @openbelt/runtime/plugin-host
// so plugins load cleanly in both `bun` and compiled single-binary builds (`bun build --compile`).
import { registerBunPluginHost } from "@openbelt/runtime/plugin-host"
import * as EffectModule from "effect"
import * as Cause from "effect/Cause"
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Queue from "effect/Queue"
import * as Redacted from "effect/Redacted"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import * as Semaphore from "effect/Semaphore"
import * as OpenBeltPlugin from "@openbelt/plugin"

const HOST_PLUGIN_MODULES = {
  effect: EffectModule,
  "effect/Cause": Cause,
  "effect/Clock": Clock,
  "effect/Context": Context,
  "effect/Deferred": Deferred,
  "effect/Duration": Duration,
  "effect/Effect": Effect,
  "effect/Exit": Exit,
  "effect/Layer": Layer,
  "effect/Match": Match,
  "effect/Option": Option,
  "effect/Predicate": Predicate,
  "effect/Queue": Queue,
  "effect/Redacted": Redacted,
  "effect/Ref": Ref,
  "effect/Schema": Schema,
  "effect/Scope": Scope,
  "effect/Semaphore": Semaphore,
  "@openbelt/plugin": OpenBeltPlugin,
} as const

export const HOST_PLUGIN_SPECIFIERS = new Set<string>(Object.keys(HOST_PLUGIN_MODULES))

export const ensurePluginRuntime = () => {
  registerBunPluginHost(HOST_PLUGIN_MODULES)
}
