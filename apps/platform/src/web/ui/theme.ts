import focusSource from "@openbelt/client/focus.browser.js" with { type: "text" }
import themeSource from "@openbelt/client/theme.browser.js" with { type: "text" }

export const THEME_DATA = "/*openbelt-person-theme*/null"

export const THEME_SCRIPT =
  focusSource + "\n" + themeSource.replace("__OPENBELT_THEME_DATA__", () => THEME_DATA)
