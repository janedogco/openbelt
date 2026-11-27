// A person's computers that run OpenBelt Desktop, and which of the workspace's apps each one should have, kept in the workspace's own
// SQLite. Settings › Devices says what a computer should have (want); the computer's host polls GET /_desktop/devices/<id>, installs or
// removes to match (its permission sheet still asks there), and reports what it did. Each device belongs to the person who registered it.
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { Refused } from "./model.ts"
import type { DurableObjectStorage } from "./runtime/index.ts"

/** A device counts as online while its host polled within this long (it polls every few seconds). */
export const DEVICE_ONLINE_MS = 20_000

export const DEVICE_ID = /^[A-Za-z0-9-]{1,40}$/

/** Where an install stands: the host is asked to approve ("waiting" until it shows the sheet), or it's on the computer. */
export type InstallState = "waiting" | "prompting" | "installed"

export type DeviceInstall = {
  readonly app: string
  readonly want: boolean
  readonly state: InstallState
}

export type Device = {
  readonly id: string
  readonly name: string
  readonly platform: string
  /** When its host last polled (ISO). */
  readonly seen: string
  readonly installs: ReadonlyArray<DeviceInstall>
}

/** One of a person's computers, as an app's panel lists it: whether it's online, and where that app stands on it. */
type AppDevice = {
  readonly id: string
  readonly name: string
  readonly platform: string
  readonly online: boolean
  readonly install: DeviceInstall | null
}

/** What a host says it did with an app: it shows the sheet, it's on the computer, or it's gone (removed, declined or failed). */
const Reported = Schema.Literals(["prompting", "installed", "gone"])

type Reported = typeof Reported.Type

/** A host's PUT (this computer, its name and platform) or POST (what it did with an app) to /_desktop/devices/<id>. */
export const DeviceCall = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("register"), name: Schema.String, platform: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("report"), app: Schema.String, did: Reported }),
])

export type DeviceCall = typeof DeviceCall.Type

type DeviceRow = { id: string; email: string; name: string; platform: string; seen: string }

type InstallRow = { device: string; app: string; want: number; state: InstallState }

export const openDevices = Effect.fn("Devices.open")(function* (storage: DurableObjectStorage) {
  const { sql } = storage

  yield* sql.exec(`CREATE TABLE IF NOT EXISTS devices (
    id TEXT PRIMARY KEY, email TEXT NOT NULL, name TEXT NOT NULL, platform TEXT NOT NULL, seen TEXT NOT NULL)`)

  yield* sql.exec(`CREATE TABLE IF NOT EXISTS device_installs (
    device TEXT NOT NULL, app TEXT NOT NULL, want INTEGER NOT NULL CHECK (want IN (0, 1)), state TEXT NOT NULL,
    PRIMARY KEY (device, app))`)

  const deviceOf = Effect.fnUntraced(function* (email: string, id: string) {
    const [row] = yield* (yield* sql.exec<DeviceRow>(
      "SELECT * FROM devices WHERE id = ?",
      id,
    )).toArray()

    if (row === undefined || row.email !== email)
      return yield* new Refused({ message: `there's no device "${id}" of yours` })

    return row
  })

  const installsOf = Effect.fnUntraced(function* (id: string) {
    const rows = yield* (yield* sql.exec<InstallRow>(
      "SELECT * FROM device_installs WHERE device = ? ORDER BY app",
      id,
    )).toArray()

    return rows.map((r): DeviceInstall => ({ app: r.app, want: r.want === 1, state: r.state }))
  })

  const of = Effect.fnUntraced(function* (email: string) {
    const rows = yield* (yield* sql.exec<DeviceRow>(
      "SELECT * FROM devices WHERE email = ? ORDER BY seen DESC",
      email,
    )).toArray()

    const out: Array<Device> = []

    for (const r of rows)
      out.push({
        id: r.id,
        name: r.name,
        platform: r.platform,
        seen: r.seen,
        installs: yield* installsOf(r.id),
      })

    return out
  })

  return {
    /** `email`'s host says it is device `id`: kept as theirs, its name and platform updated. Another person's id is refused. */
    register: Effect.fnUntraced(function* (
      email: string,
      id: string,
      name: string,
      platform: string,
    ) {
      const [had] = yield* (yield* sql.exec<DeviceRow>(
        "SELECT * FROM devices WHERE id = ?",
        id,
      )).toArray()

      if (had !== undefined && had.email !== email)
        yield* new Refused({ message: `device "${id}" belongs to someone else` })

      yield* sql.exec(
        `INSERT INTO devices (id, email, name, platform, seen) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET name = excluded.name, platform = excluded.platform, seen = excluded.seen`,
        id,
        email,
        name.slice(0, 60),
        platform.slice(0, 20),
        new Date().toISOString(),
      )
    }),

    /** `email`'s devices, newest seen first, each with its installs. */
    of,

    /** `email`'s devices, each with where `app` stands on it (null: not there): an app panel's Devices page. */
    forApp: Effect.fnUntraced(function* (email: string, app: string) {
      const now = Date.now()

      return (yield* of(email)).map((d): AppDevice => ({
        id: d.id,
        name: d.name,
        platform: d.platform,
        online: now - new Date(d.seen).getTime() < DEVICE_ONLINE_MS,
        install: d.installs.find((i) => i.app === app) ?? null,
      }))
    }),

    /** The host's poll: what device `id` should have; it counts as seen now. */
    poll: Effect.fnUntraced(function* (email: string, id: string) {
      yield* deviceOf(email, id)
      yield* sql.exec("UPDATE devices SET seen = ? WHERE id = ?", new Date().toISOString(), id)

      return yield* installsOf(id)
    }),

    /** From Settings: device `id` should have `app` (it waits for approval there) or not. Not wanting one it never got forgets it. */
    want: Effect.fnUntraced(function* (email: string, id: string, app: string, want: boolean) {
      yield* deviceOf(email, id)

      if (want) {
        yield* sql.exec(
          `INSERT INTO device_installs (device, app, want, state) VALUES (?, ?, 1, 'waiting')
           ON CONFLICT (device, app) DO UPDATE SET want = 1`,
          id,
          app,
        )

        return
      }

      yield* sql.exec(
        "DELETE FROM device_installs WHERE device = ? AND app = ? AND state = 'waiting'",
        id,
        app,
      )
      yield* sql.exec("UPDATE device_installs SET want = 0 WHERE device = ? AND app = ?", id, app)
    }),

    /** From the host: what it did with `app`. Installed by hand there counts as wanted; gone (removed, declined) forgets it. */
    report: Effect.fnUntraced(function* (email: string, id: string, app: string, did: Reported) {
      yield* deviceOf(email, id)

      if (did === "gone") {
        yield* sql.exec("DELETE FROM device_installs WHERE device = ? AND app = ?", id, app)

        return
      }

      yield* sql.exec(
        `INSERT INTO device_installs (device, app, want, state) VALUES (?, ?, 1, ?)
         ON CONFLICT (device, app) DO UPDATE SET state = excluded.state`,
        id,
        app,
        did,
      )
    }),

    /** From Settings: forget device `id` and what it should have. Its host registers it again the next time it runs. */
    forget: Effect.fnUntraced(function* (email: string, id: string) {
      yield* deviceOf(email, id)
      yield* sql.exec("DELETE FROM device_installs WHERE device = ?", id)
      yield* sql.exec("DELETE FROM devices WHERE id = ?", id)
    }),

    /** A person left the workspace: their devices go with them. */
    dropPerson: Effect.fnUntraced(function* (email: string) {
      yield* sql.exec(
        "DELETE FROM device_installs WHERE device IN (SELECT id FROM devices WHERE email = ?)",
        email,
      )
      yield* sql.exec("DELETE FROM devices WHERE email = ?", email)
    }),
  }
})
