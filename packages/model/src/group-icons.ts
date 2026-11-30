// Icons a group can have and the words in a group's name that pick one (generated from Lucide by `bun scripts/assets/brand/group-icons.ts`; ISC, brand/icons/LICENSE-lucide.txt).
import data from "./group-icons.json" with { type: "json" }

export type GroupIconName = keyof typeof data.icons

const isGroupIconName = (name: string): name is GroupIconName => Object.hasOwn(data.icons, name)

const [firstIcon, ...restIcons] = Object.keys(data.icons).filter(isGroupIconName)

if (firstIcon === undefined) throw new Error("group-icons.json: missing icons")

/** The icons a group can have; the first is a group's icon when no word in its name picks one. */
export const GROUP_ICON_NAMES: readonly [GroupIconName, ...Array<GroupIconName>] = [
  firstIcon,
  ...restIcons,
]

/** Each icon's SVG body, for a 24 by 24 viewBox. */
export const GROUP_ICONS: Readonly<Record<GroupIconName, string>> = data.icons

/** The icon a word in a group's name picks. */
export const GROUP_ICON_WORDS = new Map<string, GroupIconName>(
  Object.entries(data.words).map(([word, name]) => {
    if (!isGroupIconName(name)) throw new Error(`group-icons.json: unknown icon "${name}"`)

    return [word, name] as const
  }),
)
