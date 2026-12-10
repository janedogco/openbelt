// Starter apps offered to workspaces: reads from priority-ordered starter catalogs registered in platformPlugins.
import {
  STARTER_WRITER,
  type StarterInside as Inside,
  type StarterRecord as Starter,
} from "../../plugins/contracts/index.ts"
import { platformPlugins } from "../../plugins/kernel/index.ts"

export type { Inside, Starter }

export { STARTER_WRITER }

export const PICTURE = { light: "_picture.webp", dark: "_picture-dark.webp", of: "_picture.json" }

export const startersList = (): ReadonlyArray<Starter> => {
  const catalogs = platformPlugins.starterCatalogs()
  const [only] = catalogs

  if (catalogs.length === 1 && only !== undefined) return only.list()

  const merged: Array<Starter> = []
  const seen = new Set<string>()

  for (const catalog of catalogs) {
    for (const starter of catalog.list()) {
      if (seen.has(starter.name)) continue

      seen.add(starter.name)
      merged.push(starter)
    }
  }

  return merged
}

export const starterOf = (name: string): Starter | undefined =>
  startersList().find((starter) => starter.name === name)

export const starterInside = (name: string): Inside | undefined => {
  for (const catalog of platformPlugins.starterCatalogs()) {
    const inside = catalog.load(name)

    if (inside !== undefined) return inside
  }

  return undefined
}
