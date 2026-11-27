{
  addEventListener("click", (e) => {
    const a = e.target instanceof Element ? e.target.closest("a[href]") : null
    const href = a === null ? null : a.getAttribute("href")

    if (
      !(a instanceof HTMLAnchorElement) ||
      href === null ||
      !href.startsWith("#") ||
      e.defaultPrevented ||
      e.button !== 0 ||
      e.metaKey ||
      e.ctrlKey ||
      e.shiftKey ||
      e.altKey ||
      (a.target !== "" && a.target !== "_self")
    )
      return

    e.preventDefault()
    location.hash = href
  })
}
