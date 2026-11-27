const sw = /** @type {OpenBeltServiceWorkerScope} */ (/** @type {unknown} */ (self))

sw.addEventListener("install", () => {
  sw.skipWaiting().catch(() => {})
})

sw.addEventListener("activate", (event) => {
  event.waitUntil(sw.clients.claim())
})

// oxfmt-ignore
sw.addEventListener('push', (event) => {
  /** @type {{ notification?: { title?: string; body?: string; navigate?: string } }} */
  let sent = {}

  try {
    sent = event.data ? event.data.json() : {}
  } catch {}

  const shown = sent.notification || {}

  const navigate =
    typeof shown.navigate === "string" &&
    new URL(shown.navigate, location.origin).origin === location.origin
      ? shown.navigate
      : "/"

  event.waitUntil(
    sw.registration.showNotification(shown.title || "OpenBelt", {
      body: shown.body || "",
      icon: "/_pwa/icon-192.png",
      data: { navigate },
    }),
  )
})

sw.addEventListener("notificationclick", (event) => {
  event.notification.close()
  const url = new URL(event.notification.data?.navigate || "/", location.origin).href

  event.waitUntil(
    (async () => {
      const open = await sw.clients.matchAll({ type: "window", includeUncontrolled: true })
      const page = open.find((client) => new URL(client.url).origin === location.origin)

      if (page) {
        await page.focus()

        if (page.url !== url) await page.navigate(url).catch(() => sw.clients.openWindow(url))

        return
      }

      await sw.clients.openWindow(url)
    })(),
  )
})
