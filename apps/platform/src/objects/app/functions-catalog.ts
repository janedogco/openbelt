import * as Effect from "effect/Effect"
import {
  functionsCalledIn,
  functionsRunIn,
  howToSet,
  tooShort,
  unopenable,
  unsignable,
  widened,
} from "./capabilities.ts"
import { signature } from "@openbelt/model/contracts"
import { functionPath, type Grants } from "./functions.ts"
import {
  type AppConfig,
  contractOf,
  type FunctionContract,
  type FunctionDetail,
  type FunctionSummary,
  type RunAuthority,
  secretsOf as declaredSecrets,
} from "@openbelt/model"
import { settingsOf } from "./versions.ts"
import type { AppBase, AppDataAccess } from "./context.ts"
import { lists, notCallable, notListed, onsOf, schemaJson } from "./shared.ts"

export const openFunctionsCatalog = (base: AppBase, access: () => AppDataAccess) => {
  const { name, workspaceOf, runs, sealed, seenOf } = base

  const functionsOf = Effect.fnUntraced(function* (version: string | undefined) {
    const { versions } = access()
    const config = settingsOf(yield* versions.config(version))

    return Object.keys(config.functions ?? {}).flatMap((fn): Array<FunctionSummary> => {
      const contract = contractOf(config, fn)

      if (contract === undefined) return []

      return [
        {
          name: fn,
          about: contract.about,
          kind: contract.kind,
          signature: signature(fn, contract, seenOf(fn)),
          call:
            notCallable(config, name(), fn) === undefined
              ? `call_function({ app: "${name()}", function: "${fn}", input })`
              : null,
        },
      ]
    })
  })

  const schemasOf = (fn: string, contract: FunctionContract | undefined) => {
    const seen = seenOf(fn)

    return {
      typed: contract?.input !== undefined,
      input: schemaJson(contract?.input ?? seen.input?.schema ?? null),
      output: schemaJson(contract?.output ?? seen.output?.schema ?? null),
    }
  }

  const functionDetails = Effect.fnUntraced(function* () {
    const { versions } = access()
    const config = settingsOf(yield* versions.config())
    const listed = yield* functionsOf(undefined)
    const last = yield* runs.lastOf(listed.map((f) => f.name))

    return listed.map((f): FunctionDetail => {
      const trigger = config.triggers?.[f.name]?.on
      const ons = trigger === undefined ? [] : onsOf(trigger)

      return {
        ...f,
        ...schemasOf(f.name, contractOf(config, f.name)),
        triggers: [
          ...(config.schedules?.[f.name] === undefined ? [] : ["schedule"]),
          ...(config.webhooks?.[f.name] === undefined ? [] : ["webhook"]),
          ...ons.map((on) => `data:${on}`),
        ],
        last: last.get(f.name) ?? null,
      }
    })
  })

  const bundleOfVersion = Effect.fnUntraced(function* (version: string) {
    const { versions } = access()
    const config = settingsOf(yield* versions.config(version))
    const files = (yield* versions.get(version))?.files ?? new Map<string, { hash: string }>()

    const hashes = Object.keys(config.functions ?? {})
      .toSorted()
      .flatMap((fn) => {
        const entry = files.get(functionPath(fn))

        return entry === undefined ? [] : [[fn, entry.hash] as const]
      })

    const code = Effect.forEach(hashes, ([fn, hash]) =>
      Effect.map(
        versions.body(hash),
        (bytes) => [fn, bytes === undefined ? "" : new TextDecoder().decode(bytes)] as const,
      ),
    )

    return { hashes, code }
  })

  const functionCode = Effect.fnUntraced(function* (version: string, fn: string) {
    const { versions } = access()
    const config = settingsOf(yield* versions.config(version))
    const contract = contractOf(config, fn)

    if (contract === undefined) return undefined

    const entry = (yield* versions.get(version))?.files.get(functionPath(fn))
    const bytes = entry === undefined ? undefined : yield* versions.body(entry.hash)

    if (entry === undefined || bytes === undefined) return undefined

    return { hash: entry.hash, code: new TextDecoder().decode(bytes), contract, config }
  })

  /** Its live functions, each with its declared input schema (null when it declares none). */
  const functionsWithInput = Effect.fn("AppDO.functionsWithInput")(function* () {
    const { versions } = access()
    const config = settingsOf(yield* versions.config())

    return (yield* functionsOf(undefined)).map((f) => ({
      ...f,
      input: contractOf(config, f.name)?.input ?? null,
    }))
  })

  const resolveGrants = Effect.fnUntraced(function* (
    config: AppConfig,
    authority: RunAuthority,
    nonce: string,
  ) {
    const declared = declaredSecrets(config)

    const withheld = new Map(
      authority.kind !== "public"
        ? []
        : [...declared.keys()].flatMap((secret) =>
            authority.secrets.includes(secret)
              ? []
              : [
                  [
                    secret,
                    `${name()}'s secret ${secret} isn't available: ${notListed(authority.fn, "secrets", "it")}`,
                  ] as const,
                ],
          ),
    )

    const set = [...(yield* sealed.status()).keys()]

    const kept = new Map(
      [...(yield* sealed.values(set))].filter(([secret]) => !withheld.has(secret)),
    )

    const held = new Map([...kept].filter(([secret]) => declared.has(secret)))
    const values = new Map([...kept].map(([secret, h]) => [secret, h.value]))
    const { origin } = workspaceOf()

    const problems = new Map([
      ...withheld,
      ...set.flatMap((secret) =>
        declared.has(secret) && !withheld.has(secret) && !kept.has(secret)
          ? [[secret, unopenable(name(), secret, origin)] as const]
          : [],
      ),
      ...[...held].flatMap(([secret, h]) => {
        const problem =
          tooShort(name(), secret, h, origin) ??
          widened(name(), secret, h, declared.get(secret)?.hosts ?? config.network ?? [], origin)

        return problem === undefined ? [] : [[secret, problem] as const]
      }),
    ])

    const unsigned = new Map(
      [...held].flatMap(([secret, h]) => {
        const problem = problems.get(secret) ?? unsignable(name(), secret, h, config.network ?? [])

        return problem === undefined ? [] : [[secret, problem] as const]
      }),
    )

    const grants: Grants = {
      app: name(),
      nonce,
      uses: Object.keys(config.uses ?? {}),
      secrets: Object.fromEntries(
        [...declared.keys()].map((secret) => [
          secret,
          withheld.has(secret)
            ? { problem: withheld.get(secret) ?? "" }
            : values.has(secret)
              ? Object.fromEntries(
                  problems.has(secret) ? [["problem", problems.get(secret) ?? ""]] : [],
                )
              : {
                  problem:
                    problems.get(secret) ??
                    `${name()}'s secret ${secret} isn't set yet: ${howToSet(name(), secret, origin)}`,
                },
        ]),
      ),
    }

    return { values, problems, unsigned, grants }
  })

  const exposedFunctions = Effect.fn("AppDO.exposedFunctions")(function* (version: string) {
    const { versions } = access()
    const config = settingsOf(yield* versions.config(version))
    const files = (yield* versions.get(version))?.files ?? new Map<string, never>()
    const listed = new Set(Object.keys(config.functions ?? {}).map(functionPath))
    const runBy = new Map<string, { by: string; as: "schedule" | "later" }>()

    for (const fn of Object.keys(config.schedules ?? {}))
      runBy.set(fn, { by: `openbelt.json "schedules"`, as: "schedule" })

    for (const fn of Object.keys(config.functions ?? {})) {
      const code = (yield* functionCode(version, fn))?.code ?? ""

      for (const [target, how] of functionsRunIn(code))
        if (!runBy.has(target))
          runBy.set(target, { by: `${functionPath(fn)}'s ${how}`, as: "later" })
    }

    const open = [...runBy].filter(
      ([fn]) => lists(config, fn) && notCallable(config, name(), fn) === undefined,
    )

    if (open.length === 0) return []

    const paged = new Set<string>()

    for (const [path, entry] of files) {
      if (listed.has(path) || !/\.(?:html?|m?js)$/.test(path)) continue

      const bytes = yield* versions.body(entry.hash)

      if (bytes !== undefined)
        for (const fn of functionsCalledIn(new TextDecoder().decode(bytes))) paged.add(fn)
    }

    return open.flatMap(([fn, { by, as }]) =>
      paged.has(fn)
        ? []
        : [
            `${by} runs "${fn}" and no page calls it, but anyone signed in can call "${fn}" directly (a page's db.fn, call_function, its tool ${name()}__${fn}). Mark it "internal": true in openbelt.json ("functions": {"${fn}": {"description": "...", "internal": true}}) if only your code should; you can still test it then: call_function({ app: "${name()}", function: "${fn}", as: "${as}" }) runs it as ${by} would`,
          ],
    )
  })

  return {
    functionsOf,
    functionDetails,
    bundleOfVersion,
    functionCode,
    functionsWithInput,
    resolveGrants,
    exposedFunctions,
  }
}

export type FunctionsCatalog = ReturnType<typeof openFunctionsCatalog>
