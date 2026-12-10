import { builtinPlugins } from "../plugins/builtin/index.ts"
import type { ProfileDefinition } from "../plugins/kernel/host.ts"

export const profile: ProfileDefinition = {
  name: "self-hosted",
  plugins: builtinPlugins,
}
