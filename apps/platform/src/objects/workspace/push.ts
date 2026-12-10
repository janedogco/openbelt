// Notifications: the devices each person turned them on for, on the workspace host, and the push transport that reaches them.
// Subscription validation, key pair generation, and delivery delegate to platformPlugins.notificationTransport() (built-in Web Push).
import * as Runtime from "@openbelt/runtime"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { Refused } from "@openbelt/model"
import type { NotificationKeyPair, PushMessage } from "../../plugins/contracts/index.ts"
import { platformPlugins } from "../../plugins/kernel/index.ts"

type Sealer = Effect.Success<ReturnType<typeof Runtime.sealing>>

/** A browser's subscription as `PushSubscription.toJSON()` gives it. */
export const PushSubscription = Schema.Struct({
  endpoint: Schema.String,
  keys: Schema.Struct({ p256dh: Schema.String, auth: Schema.String }),
})

export type PushSubscription = typeof PushSubscription.Type

/** A person's answer to one app's notifications, from its frame: Allow or the switch on (true), Not now or the switch off (false). */
export const AppAnswer = Schema.Struct({ on: Schema.NullOr(Schema.Boolean) })

export type { PushMessage }

/** A person's devices: a new one past this drops their oldest. */
const MAX_DEVICES = 10

const KEY = "push:vapid"

/** What a send reached: the devices each push service took it for, the people with at least one, and why the rest failed. */
type Sent = {
  readonly devices: number
  readonly failed: number
  readonly reached: ReadonlyArray<string>
  readonly why: ReadonlyArray<string>
}

const NOTHING_SENT: Sent = { devices: 0, failed: 0, reached: [], why: [] }

/**
 * Where a person stands with one app's notifications: `on` (they allowed it), `off` (they said no, or turned it off), `asked` (the
 * app tried to notify them and they haven't answered: the app's page asks them), or `none` (the app never tried).
 */
const AppState = Schema.Literals(["on", "off", "asked"])

type AppNotifications = typeof AppState.Type | "none"

const appStateOf = Schema.decodeUnknownOption(AppState)

const StoredKey = Schema.Struct({ publicKey: Schema.String, privateKey: Schema.String })

export const openPush = Effect.fn("Push.open")(function* (
  storage: Runtime.DurableObjectStorage,
  sealer: Sealer,
) {
  const { sql, kv } = storage

  yield* sql.exec(`CREATE TABLE IF NOT EXISTS push_devices (
    endpoint TEXT PRIMARY KEY, email TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL,
    created TEXT NOT NULL)`)
  yield* sql.exec("CREATE INDEX IF NOT EXISTS push_devices_email ON push_devices (email)")
  yield* sql.exec(`CREATE TABLE IF NOT EXISTS push_apps (
    email TEXT NOT NULL, app_id TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('on', 'off', 'asked')),
    changed TEXT NOT NULL, PRIMARY KEY (email, app_id))`)

  const appState = Effect.fnUntraced(function* (email: string, appId: string) {
    const [row] = yield* (yield* sql.exec<{ state: string }>(
      "SELECT state FROM push_apps WHERE email = ? AND app_id = ?",
      email,
      appId,
    )).toArray()

    return Option.getOrElse(appStateOf(row?.state), (): AppNotifications => "none")
  })

  /** The workspace's VAPID key, made the first time a person turns notifications on. */
  const vapid = Effect.fnUntraced(function* (): Effect.fn.Return<NotificationKeyPair> {
    const stored = Schema.decodeUnknownOption(StoredKey)(kv.get(KEY))

    if (Option.isSome(stored)) {
      const privateKey = yield* sealer.open(stored.value.privateKey, KEY)

      if (privateKey === undefined)
        return yield* Effect.die("the workspace's push key can't be opened")

      return { publicKey: stored.value.publicKey, privateKey }
    }

    const made = yield* platformPlugins.notificationTransport().generateKeyPair()

    kv.put(KEY, {
      publicKey: made.publicKey,
      privateKey: yield* sealer.seal(made.privateKey, KEY),
    })

    return made
  })

  return {
    /** The public key a browser subscribes with (`applicationServerKey`). */
    key: Effect.fnUntraced(function* () {
      return (yield* vapid()).publicKey
    }),

    /** `email` takes notifications on this device from now on. The same device again replaces its keys. */
    subscribe: Effect.fnUntraced(function* (email: string, device: PushSubscription) {
      const problem = platformPlugins.notificationTransport().validateSubscription(device)

      if (problem !== undefined) return yield* new Refused({ message: problem })

      return yield* storage.transaction(
        Effect.gen(function* () {
          yield* sql.exec(
            `INSERT INTO push_devices (endpoint, email, p256dh, auth, created) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT (endpoint) DO UPDATE SET email = excluded.email, p256dh = excluded.p256dh, auth = excluded.auth`,
            device.endpoint,
            email,
            device.keys.p256dh,
            device.keys.auth,
            new Date().toISOString(),
          )
          yield* sql.exec(
            `DELETE FROM push_devices WHERE email = ? AND endpoint NOT IN (
               SELECT endpoint FROM push_devices WHERE email = ? ORDER BY created DESC LIMIT ?)`,
            email,
            email,
            MAX_DEVICES,
          )
        }),
      )
    }),

    /** This device of `email`'s takes no more notifications. */
    unsubscribe: Effect.fnUntraced(function* (email: string, endpoint: string) {
      yield* sql.exec("DELETE FROM push_devices WHERE email = ? AND endpoint = ?", email, endpoint)
    }),

    /** Whether this device of `email`'s takes notifications. */
    subscribed: Effect.fnUntraced(function* (email: string, endpoint: string) {
      return (
        (yield* (yield* sql.exec(
          "SELECT 1 AS n FROM push_devices WHERE email = ? AND endpoint = ?",
          email,
          endpoint,
        )).toArray()).length > 0
      )
    }),

    /** A person's devices and answers are gone with them. */
    forget: Effect.fnUntraced(function* (email: string) {
      yield* sql.exec("DELETE FROM push_devices WHERE email = ?", email)
      yield* sql.exec("DELETE FROM push_apps WHERE email = ?", email)
    }),

    appState,

    /** `email` allows app `appId`'s notifications, or doesn't (Not now, or the panel's switch turned off). */
    answer: Effect.fnUntraced(function* (email: string, appId: string, on: boolean) {
      yield* sql.exec(
        `INSERT INTO push_apps (email, app_id, state, changed) VALUES (?, ?, ?, ?)
         ON CONFLICT (email, app_id) DO UPDATE SET state = excluded.state, changed = excluded.changed`,
        email,
        appId,
        on ? "on" : "off",
        new Date().toISOString(),
      )
    }),

    /** Of `emails`, who allowed app `appId`'s notifications. Whoever was never asked is now: the app's page asks them next time. */
    allowed: Effect.fnUntraced(function* (appId: string, emails: ReadonlyArray<string>) {
      const on: Array<string> = []
      const not: Array<string> = []

      for (const email of emails) {
        const state = yield* appState(email, appId)

        if (state === "on") on.push(email)
        else not.push(email)

        if (state === "none")
          yield* sql.exec(
            "INSERT OR IGNORE INTO push_apps (email, app_id, state, changed) VALUES (?, ?, 'asked', ?)",
            email,
            appId,
            new Date().toISOString(),
          )
      }

      return { on, not }
    }),

    /**
     * `message` to every device of each of `emails`. A device its push service says is gone (404, 410) is dropped. What reached
     * each push service, by person: a push service takes a push for a device that is off, and delivers it when it is back.
     */
    send: Effect.fnUntraced(function* (
      emails: ReadonlyArray<string>,
      message: PushMessage,
      subject: string,
    ) {
      if (emails.length === 0) return NOTHING_SENT

      const devices = yield* (yield* sql.exec<{
        endpoint: string
        email: string
        p256dh: string
        auth: string
      }>(
        `SELECT endpoint, email, p256dh, auth FROM push_devices WHERE email IN (${emails.map(() => "?").join(", ")})`,
        ...emails,
      )).toArray()

      if (devices.length === 0) return NOTHING_SENT

      const keyPair = yield* vapid()
      const transport = platformPlugins.notificationTransport()

      // Every send in one away block (they touch nothing of the object); what the push services said is written in the turn after.
      const outcomes = yield* Runtime.away(
        Effect.forEach(
          devices,
          (device) =>
            Effect.map(
              transport.deliver({
                subscription: {
                  endpoint: device.endpoint,
                  keys: { p256dh: device.p256dh, auth: device.auth },
                },
                message,
                subject,
                keyPair,
              }),
              (outcome) => ({
                endpoint: device.endpoint,
                email: device.email,
                ...outcome,
              }),
            ),
          { concurrency: 8 },
        ),
      )

      for (const gone of outcomes.filter((o) => o.gone))
        yield* sql.exec("DELETE FROM push_devices WHERE endpoint = ?", gone.endpoint)

      return {
        devices: outcomes.filter((o) => o.ok).length,
        failed: outcomes.filter((o) => !o.ok).length,
        reached: [...new Set(outcomes.filter((o) => o.ok).map((o) => o.email))],
        why: [...new Set(outcomes.filter((o) => !o.ok).map((o) => o.why))],
      }
    }),
  }
})
