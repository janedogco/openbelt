import {
  type AgentConnections,
  type AgentLevel,
  type ConnectionGrant,
  type ConnectionView,
  grantFor,
} from "@openbelt/model"

/**
 * What a person chooses for one of their agents on one connection (Settings, Agents, the agent, Connections): Off, Read only,
 * Read and edit, or Custom (the tools picked on its Tools page), and how each change becomes the sign-in's AgentConnections.
 * Tools an admin disabled for everyone count for none of them: they stay off whatever the agent's grant says.
 */

export type Choice = "off" | "read" | "all" | "custom"

/** A sign-in's own connections, by name: AgentConnections once it no longer follows its level. */
export type GrantMap = Exclude<AgentConnections, "level">

/** One of a connection's tools as the agent's pages need it: its name (without the connection's), and what it is. */
export type ToolInfo = { readonly name: string; readonly read: boolean; readonly disabled: boolean }

/** A connection's tools as its view lists them (connection_call's "<connection>.<tool>" names). */
export const toolInfoOf = (view: ConnectionView): ReadonlyArray<ToolInfo> =>
  view.tools.map((t) => ({
    name: t.tool.slice(view.connection.length + 1),
    read: t.readOnly,
    disabled: t.disabled,
  }))

/** The tools an agent could have on: the ones no admin disabled. */
const usableOf = (tools: ReadonlyArray<ToolInfo>) => tools.filter((t) => !t.disabled)

/** Which choice a grant shows as. */
export const choiceOf = (grant: ConnectionGrant | "off"): Choice =>
  grant === "off" || grant === "read" || grant === "all" ? grant : "custom"

/** The tools an agent with `grant` has on, among `tools`. */
export const toolsOn = (grant: ConnectionGrant | "off", tools: ReadonlyArray<ToolInfo>) => {
  const takes = (t: ToolInfo) => {
    if (grant === "all") return true

    if (grant === "read") return t.read

    return grant !== "off" && grant.includes(t.name)
  }

  return new Set(
    usableOf(tools)
      .filter(takes)
      .map((t) => t.name),
  )
}

/**
 * A sign-in's connections as a map, one entry per connection it may use: one whose connections follow its level gets every
 * connection named at what its level gives (all of them from Write up, none below), so changing one changes only that one.
 */
export const asMap = (
  connections: AgentConnections,
  level: AgentLevel,
  names: ReadonlyArray<string>,
): GrantMap => {
  if (connections !== "level") return connections

  return Object.fromEntries(
    names.flatMap((name) => {
      const grant = grantFor(connections, level, name)

      return grant === "off" ? [] : [[name, grant] as const]
    }),
  )
}

const withGrant = (map: GrantMap, name: string, grant: ConnectionGrant | "off"): GrantMap => {
  const { [name]: _, ...rest } = map

  return grant === "off" ? rest : { ...rest, [name]: grant }
}

/** The grant a set of tools on comes to: Read only when it's every tool that reads and none that edits, Read and edit when it's every one. */
const settled = (on: ReadonlySet<string>, tools: ReadonlyArray<ToolInfo>): ConnectionGrant => {
  const usable = usableOf(tools)
  const reads = usable.filter((t) => t.read)

  if (usable.length > 0 && usable.every((t) => on.has(t.name))) return "all"

  if (reads.length > 0 && usable.every((t) => on.has(t.name) === t.read)) return "read"

  return usable
    .map((t) => t.name)
    .filter((name) => on.has(name))
    .toSorted()
}

/** Picking a choice for connection `name`. Custom starts from the tools on now: it changes nothing until a tool is flipped. */
export const choose = (
  map: GrantMap,
  name: string,
  choice: Choice,
  tools: ReadonlyArray<ToolInfo>,
) =>
  withGrant(
    map,
    name,
    choice === "custom" ? [...toolsOn(map[name] ?? "off", tools)].toSorted() : choice,
  )

/** Turning one tool on or off; the grant settles to Read only or Read and edit when that's what the tools on are. */
export const flipTool = (
  map: GrantMap,
  name: string,
  tool: string,
  on: boolean,
  tools: ReadonlyArray<ToolInfo>,
) => {
  const now = new Set(toolsOn(map[name] ?? "off", tools))

  if (on && usableOf(tools).some((t) => t.name === tool)) now.add(tool)
  else now.delete(tool)

  return withGrant(map, name, settled(now, tools))
}

/** Turning every tool that reads (or every one that edits) on or off at once, as the Tools page's Turn all on does. */
export const flipGroup = (
  map: GrantMap,
  name: string,
  group: "read" | "edit",
  on: boolean,
  tools: ReadonlyArray<ToolInfo>,
) => {
  const now = new Set(toolsOn(map[name] ?? "off", tools))

  for (const t of usableOf(tools))
    if (t.read === (group === "read")) {
      if (on) now.add(t.name)
      else now.delete(t.name)
    }

  return withGrant(map, name, settled(now, tools))
}
