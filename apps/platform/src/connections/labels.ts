import { CATALOG, providerById } from "./providers.ts"

export const CONNECTION_LABELS = new Map([
  ...CATALOG.map((p) => [p.id, p.name] as const),
  ["gitlab", "GitLab"],
  ["pagerduty", "PagerDuty"],
  ["hubspot", "HubSpot"],
  ["quickbooks", "QuickBooks"],
  ["gdrive", "Google Drive"],
  ["gcal", "Google Calendar"],
])

export const connectionLabel = (name: string) => {
  const live = providerById(name)?.name

  if (live !== undefined) return live

  const known = CONNECTION_LABELS.get(name)

  if (known !== undefined) return known

  const parts = name.split("-")

  for (let size = parts.length - 1; size >= 1; size--) {
    for (let at = 0; at + size <= parts.length; at++) {
      const label = CONNECTION_LABELS.get(parts.slice(at, at + size).join("-"))

      if (label !== undefined) {
        const words = [...parts.slice(0, at), label, ...parts.slice(at + size)].join(" ")

        return words.charAt(0).toUpperCase() + words.slice(1)
      }
    }
  }

  return name.charAt(0).toUpperCase() + name.slice(1)
}

export const toolLabel = (tool: string) => {
  const words = (tool.split(".").at(-1) ?? tool)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[\s_-]+/)
    .filter((w) => w !== "")
    .join(" ")
    .toLowerCase()

  return words.charAt(0).toUpperCase() + words.slice(1)
}
