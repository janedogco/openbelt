/** What check_app adds to a failed step so the agent can act on it, and the page code that finds it out. */

const STATEMENT = /^(const|let|var|if|for|while|do|switch|try|throw|class|function|return)\b/

/** An eval's script that is one expression ("document.title") returns it; any other script is left as it is. */
export const autoReturn = (script: string) => {
  const body = script.trim().replace(/;\s*$/, "")

  if (body === "" || /\breturn\b/.test(body) || STATEMENT.test(body) || /[;\n]/.test(body))
    return script

  return `return (\n${body}\n)`
}

/** In the page: every style rule, those inside @media and @supports too. */
const RULES = `
  const rulesOf = (list) => [...list].flatMap((rule) => rule.selectorText ? [rule] : rule.cssRules ? rulesOf(rule.cssRules) : [])
  // Only rules that show something (display, visibility, opacity) when an ancestor is hovered: li:hover .del, not a
  // button's own .del:hover { background }.
  const reveals = (rule) => rule.style.display !== "" || rule.style.visibility !== "" || rule.style.opacity !== ""
  const hoverRules = () => [...document.styleSheets].flatMap((sheet) => { try { return rulesOf(sheet.cssRules) } catch { return [] } })
    .filter((rule) => rule.selectorText.includes(":hover") && reveals(rule))
  const hoverHostOf = (el) => {
    for (const rule of hoverRules()) {
      for (const part of rule.selectorText.split(",")) {
        const at = part.lastIndexOf(":hover")
        if (at === -1 || part.slice(at + 6).trim() === "") continue
        try {
          const shown = [el, ...ancestors(el)].find((node) => node.matches(part.replace(/:hover/g, "").trim()))
          if (!shown) continue
          const before = part.slice(0, at).trim()
          const host = shown.closest(before.split(/\\s+|>|~|\\+/).filter(Boolean).pop())
          if (host && host !== el) return { host, rule: part.trim(), selector: before }
        } catch {}
      }
    }
    return null
  }
  const ancestors = (el) => { const all = []; for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) all.push(a); return all }
`

/** In the page (with find): why the first element of a chain isn't shown, as a hint; "" when there's none to give. */
export const hiddenWhy = (chain: string) => `
  ${RULES}
  const el = find(${chain})[0]
  if (!el) return ""
  const hover = hoverHostOf(el)
  if (hover) return "it shows on hover (CSS " + hover.rule + "): hover it first, { \\"action\\": \\"hover\\", \\"selector\\": " + JSON.stringify(hover.selector) + " }"
  const name = (a) => a.tagName.toLowerCase() + (a.id ? "#" + a.id : "") + (a.classList.length ? "." + [...a.classList].join(".") : "")
  for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
    if (a.tagName === "DIALOG" && !a.open) return "it's inside a closed <dialog> (" + name(a) + "): click what opens it first"
    if (getComputedStyle(a).display === "none") return "it's inside " + name(a) + ", which is display: none (a closed menu, tab or panel?): click what opens it first"
  }
  const s = getComputedStyle(el)
  if (s.display === "none" || s.visibility === "hidden" || s.opacity === "0") return "it's " + (s.display === "none" ? "display: none" : s.opacity === "0" ? "opacity: 0" : "visibility: hidden") + "; if something shows it (a hover, a toggle), do that first"
  return ""
`

/** In the page (with find): marks the element whose :hover shows the chain's first element, if a style rule says so. */
export const markHoverHost = (chain: string, mark: string) => `
  ${RULES}
  const el = find(${chain})[0]
  const hover = el ? hoverHostOf(el) : null
  if (!hover) return false
  hover.host.setAttribute(${JSON.stringify(mark)}, "")
  return true
`

/** Added to the first failed count or number expect in a preview: data stays between checks there. */
export const PREVIEW_HINT =
  " (a preview's data stays between checks: if an earlier check or seed added to it, preview_reset clears it; or expect relative to what's there)"
