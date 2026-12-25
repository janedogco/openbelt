import * as Runtime from "@openbelt/runtime"

const CONTEXT = 3

const terminated = (text: string) => (text === "" || text.endsWith("\n") ? text : `${text}\n`)

export const unifiedDiff = (
  labels: { readonly before: string; readonly after: string },
  before: string,
  after: string,
  max: number,
) => {
  const patch = Runtime.diffPatch(terminated(before), terminated(after), CONTEXT)

  if (patch === "") return ""

  const body = patch.endsWith("\n") ? patch.slice(0, -1) : patch
  const text = `--- ${labels.before}\n+++ ${labels.after}\n${body}`

  return text.length <= max
    ? text
    : `${text.slice(0, max)}\n... (${text.length - max} more characters of diff left out)`
}
