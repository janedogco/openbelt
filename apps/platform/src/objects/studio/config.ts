// Feature flag for OpenBelt's built-in Studio builder (`OPENBELT_STUDIO`).
// Default is "off": set "on" to enable for all workspaces, or a comma-separated list of workspace names
// (e.g. "acme" or "acme,globex") to enable only for those workspaces.
import * as Config from "effect/Config"

export type StudioConfig =
  | { readonly mode: "off" }
  | { readonly mode: "on" }
  | { readonly mode: "allowlist"; readonly workspaces: ReadonlySet<string> }

export const STUDIO_CONFIG: Config.Config<StudioConfig> = Config.String("OPENBELT_STUDIO").pipe(
  Config.withDefault("off"),
  Config.map((raw): StudioConfig => {
    const trimmed = raw.trim().toLowerCase()

    if (trimmed === "" || trimmed === "off" || trimmed === "false" || trimmed === "0")
      return { mode: "off" }

    if (trimmed === "on" || trimmed === "true" || trimmed === "1") return { mode: "on" }

    const workspaces = new Set(
      trimmed
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0),
    )

    return workspaces.size === 0 ? { mode: "off" } : { mode: "allowlist", workspaces }
  }),
)

/** Whether Studio is enabled for a given workspace name. */
export const studioEnabledFor = (config: StudioConfig, workspaceName: string): boolean => {
  if (config.mode === "on") return true

  if (config.mode === "off") return false

  return config.workspaces.has(workspaceName.toLowerCase())
}

/** Whether Studio is enabled for at least one workspace on this server. */
export const studioAnyEnabled = (config: StudioConfig): boolean => config.mode !== "off"
