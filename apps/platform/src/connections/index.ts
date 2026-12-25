import * as Effect from "effect/Effect"
import type { ActivityHours } from "../activity/hours.ts"
import {
  type DurableObjectStorage,
  type HoldingTurn,
  sealing,
  type SqlValue,
} from "@openbelt/runtime"
import type { ToolCalls } from "../activity/tool-calls.ts"
import { takesMine, takesWorkspace } from "./access.ts"
import type { Refused } from "@openbelt/model"
import { openSignIns } from "./signins/index.ts"
import { upstreamClient, type Reach } from "./upstream.ts"
import { decodeCredential, viewerTools } from "./shared.ts"
import { createConnectionsBase } from "./context.ts"
import { openConnectionsRefreshView } from "./refresh-view.ts"
import { openConnectionsSignInsAsks } from "./signins-asks.ts"
import { openConnectionsCalls } from "./calls.ts"
import { openConnectionsQueriesConsents } from "./queries-consents.ts"
import { openConnectionsAct } from "./act.ts"

export {
  NOTE_MAX,
  type Called,
  type CallingApp,
  type Directory,
  type FunctionRunner,
  type Listing,
  type PageWho,
} from "./shared.ts"

export const openConnections = Effect.fn("Connections.open")(function* (
  workspaceId: string,
  storage: DurableObjectStorage,
  key: string,
  reach: Reach,
  outside: boolean,
  toolCalls: ToolCalls,
  hours: ActivityHours,
  /** The plan's say on group and person levels (billing.ts): Personal sets everyone's level only. */
  checkAccessControls: () => Effect.Effect<void, Refused, HoldingTurn>,
) {
  const { sql } = storage
  const sealer = yield* sealing(key)
  const upstream = upstreamClient()

  const rows = <T extends Record<string, SqlValue>>(
    query: string,
    ...bindings: Array<string | number | null>
  ) => Effect.flatMap(sql.exec<T>(query, ...bindings), (cursor) => cursor.toArray())

  const takes = Effect.fnUntraced(function* (connection: string, owner: string) {
    const [row] = yield* rows<{ credential: string }>(
      "SELECT credential FROM connections WHERE name = ?",
      connection,
    )

    if (row === undefined) return false

    const credential = decodeCredential(row.credential)

    return owner === "workspace" ? takesWorkspace(credential) : takesMine(credential)
  })

  const signins = yield* openSignIns(storage, sealer, reach, upstream.forget, outside, takes)

  yield* sql.exec(`CREATE TABLE IF NOT EXISTS connections (
    name TEXT PRIMARY KEY, url TEXT NOT NULL,
    credential TEXT NOT NULL CHECK (credential IN ('none', 'workspace', 'person', 'both')),
    everyone TEXT NOT NULL CHECK (everyone IN ('none', 'read', 'all')),
    created TEXT NOT NULL, created_by TEXT NOT NULL, refreshed TEXT, problem TEXT)`)

  for (const column of ["provider", "sign_in"]) {
    const [has] = yield* rows<{ n: number }>(
      "SELECT COUNT(*) AS n FROM pragma_table_info('connections') WHERE name = ?",
      column,
    )

    if (has?.n === 0) yield* sql.exec(`ALTER TABLE connections ADD COLUMN ${column} TEXT`)
  }

  const [apiColumn] = yield* rows<{ n: number }>(
    "SELECT COUNT(*) AS n FROM pragma_table_info('connections') WHERE name = 'api'",
  )

  if (apiColumn?.n === 0) yield* sql.exec("ALTER TABLE connections ADD COLUMN api TEXT")

  const [limitsColumn] = yield* rows<{ n: number }>(
    "SELECT COUNT(*) AS n FROM pragma_table_info('connections') WHERE name = 'limits'",
  )

  if (limitsColumn?.n === 0) yield* sql.exec("ALTER TABLE connections ADD COLUMN limits TEXT")

  yield* sql.exec(`CREATE TABLE IF NOT EXISTS connection_icons (
    connection TEXT PRIMARY KEY, type TEXT NOT NULL, body BLOB NOT NULL, hash TEXT NOT NULL,
    set_by TEXT NOT NULL, set_at TEXT NOT NULL)`)

  yield* sql.exec(`CREATE TABLE IF NOT EXISTS connection_tools (
    connection TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL, input TEXT NOT NULL,
    annotations TEXT NOT NULL, read_only INTEGER NOT NULL, PRIMARY KEY (connection, name))`)

  const [bindingColumn] = yield* rows<{ n: number }>(
    "SELECT COUNT(*) AS n FROM pragma_table_info('connection_tools') WHERE name = 'binding'",
  )

  if (bindingColumn?.n === 0)
    yield* sql.exec("ALTER TABLE connection_tools ADD COLUMN binding TEXT")

  yield* sql.exec(`CREATE TABLE IF NOT EXISTS connection_levels (
    connection TEXT NOT NULL, subject TEXT NOT NULL,
    level TEXT NOT NULL CHECK (level IN ('none', 'read', 'all')), PRIMARY KEY (connection, subject))`)
  yield* sql.exec(`CREATE TABLE IF NOT EXISTS connection_tool_marks (
    connection TEXT NOT NULL, tool TEXT NOT NULL,
    mark TEXT NOT NULL CHECK (mark IN ('disabled', 'read')), PRIMARY KEY (connection, tool, mark))`)
  yield* sql.exec(`CREATE TABLE IF NOT EXISTS connection_calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, trace TEXT NOT NULL,
    person TEXT NOT NULL, runs_as TEXT NOT NULL, connection TEXT NOT NULL, tool TEXT NOT NULL,
    outcome TEXT NOT NULL, ms INTEGER NOT NULL, why TEXT NOT NULL)`)

  const [appColumn] = yield* rows<{ n: number }>(
    "SELECT COUNT(*) AS n FROM pragma_table_info('connection_calls') WHERE name = 'app'",
  )

  if (appColumn?.n === 0)
    yield* sql.exec("ALTER TABLE connection_calls ADD COLUMN app TEXT NOT NULL DEFAULT ''")

  yield* sql.exec("CREATE INDEX IF NOT EXISTS connection_calls_at ON connection_calls (at)")
  yield* sql.exec(
    "CREATE INDEX IF NOT EXISTS connection_calls_connection ON connection_calls (connection, id DESC)",
  )
  yield* sql.exec(
    "CREATE INDEX IF NOT EXISTS connection_calls_person ON connection_calls (person, id DESC)",
  )
  yield* sql.exec(
    "CREATE INDEX IF NOT EXISTS connection_calls_app ON connection_calls (app, id DESC)",
  )

  yield* sql.exec(`CREATE TABLE IF NOT EXISTS app_consents (
    person TEXT NOT NULL, app TEXT NOT NULL, connection TEXT NOT NULL, tools TEXT NOT NULL,
    granted TEXT NOT NULL, PRIMARY KEY (person, app, connection))`)

  yield* sql.exec(`CREATE TABLE IF NOT EXISTS app_asks (
    person TEXT NOT NULL, app TEXT NOT NULL, connection TEXT NOT NULL, asked TEXT NOT NULL,
    PRIMARY KEY (person, app, connection))`)

  yield* sql.exec(`CREATE TABLE IF NOT EXISTS connection_own (
    person TEXT NOT NULL, connection TEXT NOT NULL, level TEXT CHECK (level IN ('read', 'none')),
    off TEXT NOT NULL, changed TEXT NOT NULL, PRIMARY KEY (person, connection))`)

  yield* sql.exec(`CREATE TABLE IF NOT EXISTS level_asks (
    person TEXT NOT NULL, connection TEXT NOT NULL, want TEXT NOT NULL CHECK (want IN ('read', 'all')),
    note TEXT NOT NULL, asked TEXT NOT NULL, PRIMARY KEY (person, connection))`)

  yield* sql.exec(`CREATE TABLE IF NOT EXISTS connection_skills (
    connection TEXT NOT NULL, uri TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL,
    entry TEXT NOT NULL, PRIMARY KEY (connection, uri))`)

  yield* sql.exec(`CREATE TABLE IF NOT EXISTS connection_skill_files (
    connection TEXT NOT NULL, uri TEXT NOT NULL, mime_type TEXT NOT NULL, body BLOB NOT NULL,
    is_text INTEGER NOT NULL, PRIMARY KEY (connection, uri))`)

  // Access's saved checks, gone with the page: Events lists the calls themselves (storage.json "dropped").
  yield* sql.exec("DROP TABLE IF EXISTS access_checks")

  const base = createConnectionsBase(
    workspaceId,
    storage,
    upstream,
    signins,
    reach,
    toolCalls,
    hours,
    checkAccessControls,
  )

  const rv = openConnectionsRefreshView(base)
  const sa = openConnectionsSignInsAsks(base, rv)
  const calls = openConnectionsCalls(base)
  const qc = openConnectionsQueriesConsents(base, rv)
  const act = openConnectionsAct(base, rv, sa, calls)

  return {
    act,
    uses: qc.uses,
    icons: qc.icons,
    icon: qc.icon,
    statuses: qc.statuses,
    appsAt: signins.appsAt,
    platformAt: signins.platformAt,
    documents: signins.documents,
    setOwnToken: sa.setOwnToken,
    setWorkspaceToken: sa.setWorkspaceToken,
    disconnect: sa.disconnect,
    startSignIn: sa.startSignIn,
    finishSignIn: sa.finishSignIn,
    setOwn: sa.setOwn,
    askMore: sa.askMore,
    unask: sa.unask,
    askCount: sa.askCount,
    askGroups: sa.askGroups,
    activity: base.activity,
    added: base.addedBy,
    find: qc.find,
    notAdded: qc.notAdded,
    count: qc.count,
    view: qc.view,
    skillsFor: qc.skillsFor,
    skillRead: qc.skillRead,
    call: calls.call,
    callForFunction: calls.callForFunction,
    callForApp: calls.callForApp,
    onlyReads: calls.onlyReads,
    listForApp: calls.listForApp,
    warnings: qc.warnings,
    consentOf: calls.consentOf,
    consents: qc.consents,
    grant: qc.grant,
    revokeConsent: qc.revokeConsent,
    asks: qc.asks,
    dismissAsk: qc.dismissAsk,
    viewerTools,
    levels: qc.levels,
    forgetGroup: qc.forgetGroup,
    forgetPerson: qc.forgetPerson,
  }
})
