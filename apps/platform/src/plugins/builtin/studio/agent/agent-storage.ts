// Pi Durable's portable SQLite interface (`SqliteDatabase`) on AgentDO's SQLite storage.
// Every statement and SAVEPOINT transaction runs inside `state.ownEvent("pi.db", ...)` so it holds
// a real Durable Object turn and commits durably before Pi Durable observes completion.
import type {
  SqliteDatabase,
  SqliteExecutor,
  SqliteValue,
} from "@earendil-works/pi-durable/storage/sqlite"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import type { Row } from "@openbelt/runtime/sql"
import type { ObjectState } from "@openbelt/runtime/state"
import type { HoldingTurn } from "@openbelt/runtime/storage"

const bind = (params: ReadonlyArray<SqliteValue>) =>
  params.map((value) => {
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- SqliteValue is the portable driver's closed union
    if (typeof value !== "bigint") return value

    if (value < BigInt(Number.MIN_SAFE_INTEGER) || value > BigInt(Number.MAX_SAFE_INTEGER))
      throw new RangeError(`SQLite cannot bind ${value} without losing precision`)

    return Number(value)
  })

const convertRows = <T extends object>(found: ReadonlyArray<Row>): Array<T> =>
  found.map((row) => {
    const converted = Object.fromEntries(
      Object.entries(row).map(([key, value]) => [
        key,
        value instanceof ArrayBuffer ? new Uint8Array(value) : value,
      ]),
    )

    // SAFETY: the portable SQL interface lets its caller name the columns selected by its query.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- required by SqliteExecutor's generic query result
    return converted as T
  })

export const agentDatabase = Effect.fn("Agent.database")(function* (state: ObjectState) {
  const { storage } = state
  const run = Effect.runPromiseWith(yield* Effect.context())

  let tail: Promise<unknown> = Promise.resolve()
  let savepoint = 0
  let closed = false

  const inTurn = <A>(
    operation: (
      exec: (
        sql: string,
        ...params: ReadonlyArray<SqliteValue>
      ) => Effect.Effect<
        {
          readonly toArray: () => Effect.Effect<Array<Row>>
          readonly rowsWritten: Effect.Effect<number>
        },
        never,
        HoldingTurn
      >,
    ) => Effect.Effect<A, unknown, HoldingTurn>,
  ): Promise<A> => {
    const done = tail.then(async () => {
      if (closed) throw new Error("SQLite database is closed")

      const result = Promise.withResolvers<A>()

      await run(
        state.ownEvent(
          "pi.db",
          Effect.gen(function* () {
            if (closed) {
              result.reject(new Error("SQLite database is closed"))

              return
            }

            const out = yield* Effect.exit(
              operation((sql, ...params) => storage.sql.exec(sql, ...bind(params))),
            )

            if (Exit.isSuccess(out)) result.resolve(out.value)
            else result.reject(out.cause)
          }),
        ),
      )

      return result.promise
    })

    tail = done.catch(() => undefined)

    return done
  }

  const makeExecutor = (
    runEffect: <A>(effect: Effect.Effect<A, unknown, HoldingTurn>) => Promise<A>,
    check: () => void,
  ): SqliteExecutor => {
    const query = (sql: string, params: ReadonlyArray<SqliteValue>) => {
      check()

      return runEffect(storage.sql.exec(sql, ...bind(params)))
    }

    const rows = async <T extends object>(sql: string, params: ReadonlyArray<SqliteValue>) => {
      const cursor = await query(sql, params)
      const found = await runEffect(cursor.toArray())

      return convertRows<T>(found)
    }

    return {
      exec: async (sql) => {
        await query(sql, [])
      },
      run: async (sql, ...params) => {
        await query(sql, params)
      },
      runCounted: async (sql, ...params) => {
        const cursor = await query(sql, params)

        return runEffect(cursor.rowsWritten)
      },
      get: async <T extends object>(sql: string, ...params: Array<SqliteValue>) =>
        (await rows<T>(sql, params))[0],
      all: <T extends object>(sql: string, ...params: Array<SqliteValue>) => rows<T>(sql, params),
    }
  }

  const database: SqliteDatabase = {
    exec: (sql) =>
      inTurn((exec) =>
        Effect.gen(function* () {
          yield* exec(sql)
        }),
      ),
    run: (sql, ...params) =>
      inTurn((exec) =>
        Effect.gen(function* () {
          yield* exec(sql, ...params)
        }),
      ),
    runCounted: (sql, ...params) =>
      inTurn((exec) =>
        Effect.gen(function* () {
          const cursor = yield* exec(sql, ...params)

          return yield* cursor.rowsWritten
        }),
      ),
    get: <T extends object>(sql: string, ...params: Array<SqliteValue>) =>
      inTurn((exec) =>
        Effect.gen(function* () {
          const cursor = yield* exec(sql, ...params)
          const found = yield* cursor.toArray()

          return convertRows<T>(found)[0]
        }),
      ),
    all: <T extends object>(sql: string, ...params: Array<SqliteValue>) =>
      inTurn((exec) =>
        Effect.gen(function* () {
          const cursor = yield* exec(sql, ...params)
          const found = yield* cursor.toArray()

          return convertRows<T>(found)
        }),
      ),
    transaction: <T>(callback: (transaction: SqliteExecutor) => Promise<T>) =>
      inTurn((exec) =>
        Effect.gen(function* () {
          const ctx = yield* Effect.context<HoldingTurn>()
          const runInTurn = Effect.runPromiseWith(ctx)
          const name = `agent_${++savepoint}`
          let active = true

          const transaction = makeExecutor(
            (effect) => runInTurn(effect),
            () => {
              if (!active) throw new Error("SQLite transaction handle is no longer active")
            },
          )

          yield* exec(`SAVEPOINT ${name}`)

          const outcome = yield* Effect.promise(async () => {
            try {
              return { ok: true as const, value: await callback(transaction) }
            } catch (error) {
              return { ok: false as const, error }
            }
          })

          active = false

          if (!outcome.ok) {
            yield* exec(`ROLLBACK TO ${name}`).pipe(Effect.ignore)
            yield* exec(`RELEASE ${name}`).pipe(Effect.ignore)

            return yield* Effect.fail(outcome.error)
          }

          yield* exec(`RELEASE ${name}`)

          return outcome.value
        }),
      ),
    close: async () => {
      closed = true
    },
  }

  return database
})
