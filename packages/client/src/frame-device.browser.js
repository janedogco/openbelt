{
  const init = () => {
    const host = document.querySelector("dialog.launcher") ?? document.body

    const frame = host.querySelector("iframe")

    if (!frame) return

    const origin = new URL(frame.dataset.src ?? "", location.href).origin
    const key = "openbelt-device:" + (location.pathname.split("/")[2] || "")
    const icons = __DEVICE_ICONS__

    /** @type {Record<string, string>} */
    const asks = {
      location: "location",
      camera: "camera",
      microphone: "microphone",
      "camera and microphone": "camera and microphone",
    }

    /** @returns {Record<string, boolean>} */
    const kept = () => {
      try {
        return JSON.parse(localStorage.getItem(key) || "{}")
      } catch {
        return {}
      }
    }

    /** @type {Set<string>} */
    const declined = new Set()

    /** @type {Promise<boolean | undefined>} */
    let asking = Promise.resolve(undefined)

    /** @param {string} feature */
    const ask = (feature) => {
      if (kept()[feature] === true) return Promise.resolve(true)

      if (declined.has(feature)) return Promise.resolve(false)

      asking = asking.then(
        () =>
          new Promise((resolve) => {
            if (kept()[feature] === true) {
              resolve(true)

              return
            }

            if (declined.has(feature)) {
              resolve(false)

              return
            }

            const box = document.createElement("div")

            box.className = "toast device-ask"
            box.setAttribute("role", "dialog")
            box.setAttribute("aria-labelledby", "device-ask-title")
            box.setAttribute("aria-describedby", "device-ask-what")
            box.innerHTML =
              '<h2 class="toast-title" id="device-ask-title"></h2><p class="toast-detail device-ask-what" id="device-ask-what"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true">' +
              (icons[feature.startsWith("camera") ? "camera" : feature] ?? "") +
              '</svg><span></span></p><div class="toast-actions"><button type="button" class="btn btn-primary allow">Allow</button><button type="button" class="btn btn-ghost later">Not now</button></div>'

            // The app's name on a line of its own, under its tile from the header, and what it asks under it.
            const tile = document.querySelector(".launch-overview header .app-tile")

            if (tile instanceof HTMLElement) {
              const badge = /** @type {HTMLElement} */ (tile.cloneNode(true))

              badge.style.removeProperty("--size")
              box.prepend(badge)
            }

            const title = box.querySelector(".toast-title")
            const what = box.querySelector(".device-ask-what span")

            if (title) title.textContent = frame.title

            if (what) what.textContent = "Wants to use your " + (asks[feature] ?? feature)

            /** @param {boolean} allowed */
            const pick = (allowed) => {
              box.remove()

              if (allowed) localStorage.setItem(key, JSON.stringify({ ...kept(), [feature]: true }))
              else declined.add(feature)

              resolve(allowed)
            }

            box.querySelector(".allow")?.addEventListener("click", () => pick(true))
            box.querySelector(".later")?.addEventListener("click", () => pick(false))
            host.append(box)
          }),
      )

      return asking
    }

    /** @type {Map<number, MediaStream>} */
    const streams = new Map()

    /** @type {Map<number, RTCPeerConnection>} */
    const links = new Map()

    /** @type {Map<number, WakeLockSentinel>} */
    const locks = new Map()

    /**
     * @param {number} id
     * @param {Record<string, unknown>} body
     * @param {Array<Transferable>} [transfer]
     */
    const send = (id, body, transfer) =>
      frame.contentWindow?.postMessage({ openbelt: "device", id, ...body }, origin, transfer || [])

    /**
     * @param {number} id
     * @param {string} name
     * @param {string} message
     */
    const fail = (id, name, message) => send(id, { ok: false, error: { name, message } })

    /** @param {number} media */
    const stop = (media) => {
      for (const track of (streams.get(media) || { getTracks: () => [] }).getTracks()) track.stop()

      streams.delete(media)
      links.get(media)?.close()
      links.delete(media)
    }

    const reset = () => {
      for (const media of Array.from(streams.keys())) stop(media)

      for (const lock of locks.values()) lock.release().catch(() => {})

      locks.clear()
    }

    const signal = window.openbeltFrame?.signal
    const sig = signal ? { signal } : undefined

    frame.addEventListener("load", reset, sig)
    addEventListener("pagehide", reset, sig)
    signal?.addEventListener("abort", reset)

    // The browser lets go of a screen lock when the page is hidden (another app, the phone locked): take it again on return.
    document.addEventListener(
      "visibilitychange",
      () => {
        if (document.visibilityState !== "visible") return

        for (const [id, lock] of locks) {
          if (lock.released) {
            navigator.wakeLock
              .request("screen")
              .then((again) => {
                if (locks.has(id)) locks.set(id, again)
                else again.release().catch(() => {})

                return undefined
              })
              .catch(() => {})
          }
        }
      },
      sig,
    )

    /** @param {RTCPeerConnection} pc */
    const gathered = (pc) =>
      new Promise((resolve) => {
        if (pc.iceGatheringState === "complete") {
          resolve(undefined)

          return
        }

        pc.addEventListener("icegatheringstatechange", () => {
          if (pc.iceGatheringState === "complete") resolve(undefined)
        })
        setTimeout(() => resolve(undefined), 3000)
      })

    /** @type {Record<string, (id: number, m: any) => Promise<void>>} */
    const handlers = {
      async location(id, m) {
        if (!(await ask("location"))) {
          fail(id, "NotAllowedError", frame.title + " isn't allowed your location")

          return
        }

        /** @type {GeolocationPosition} */
        const position = await new Promise((resolve, reject) => {
          navigator.geolocation.getCurrentPosition(
            resolve,
            (e) =>
              reject(
                Object.assign(new Error(e.message), {
                  name: ["", "NotAllowedError", "NotFoundError", "TimeoutError"][e.code] || "Error",
                }),
              ),
            m.options || {},
          )
        })

        const c = position.coords

        send(id, {
          ok: true,
          value: {
            latitude: c.latitude,
            longitude: c.longitude,
            accuracy: c.accuracy,
            altitude: c.altitude,
            altitudeAccuracy: c.altitudeAccuracy,
            heading: c.heading,
            speed: c.speed,
            timestamp: position.timestamp,
          },
        })
      },
      async media(id, m) {
        const constraints = {
          video: (m.constraints && m.constraints.video) || false,
          audio: (m.constraints && m.constraints.audio) || false,
        }

        if (!constraints.video && !constraints.audio) {
          fail(id, "TypeError", "ask for video, audio or both")

          return
        }

        const feature =
          constraints.video && constraints.audio
            ? "camera and microphone"
            : constraints.video
              ? "camera"
              : "microphone"

        if (!(await ask(feature))) {
          fail(id, "NotAllowedError", frame.title + " isn't allowed your " + feature)

          return
        }

        const stream = await navigator.mediaDevices.getUserMedia(constraints)
        const tracks = stream.getTracks()

        streams.set(id, stream)

        try {
          send(
            id,
            { ok: true, value: { tracks } },
            /** @type {Array<Transferable>} */ (/** @type {unknown} */ tracks),
          )

          return
        } catch {}

        const pc = new RTCPeerConnection()

        links.set(id, pc)

        for (const track of tracks) pc.addTrack(track, stream)

        await pc.setLocalDescription(await pc.createOffer())
        await gathered(pc)

        if (pc.localDescription) {
          send(id, {
            ok: true,
            value: {
              offer: { type: pc.localDescription.type, sdp: pc.localDescription.sdp },
              kinds: tracks.length,
            },
          })
        }
      },
      async answer(id, m) {
        await links.get(m.media)?.setRemoteDescription(m.answer)
        send(id, { ok: true, value: null })
      },
      async mediaStop(id, m) {
        stop(m.media)
        send(id, { ok: true, value: null })
      },
      async share(id, m) {
        await navigator.share(m.data)
        send(id, { ok: true, value: null })
      },
      async wakeLock(id) {
        locks.set(id, await navigator.wakeLock.request("screen"))
        send(id, { ok: true, value: null })
      },
      async wakeLockRelease(id, m) {
        const lock = locks.get(m.lock)

        locks.delete(m.lock)

        if (lock) await lock.release()

        send(id, { ok: true, value: null })
      },
    }

    addEventListener(
      "message",
      (e) => {
        if (e.source !== frame.contentWindow || e.origin !== origin) return

        const m = e.data

        if (
          !m ||
          m.openbelt !== "device" ||
          typeof m.id !== "number" ||
          !Object.hasOwn(handlers, m.op)
        ) {
          return
        }

        const handler = handlers[m.op]

        if (!handler) return

        send(m.id, { heard: true })
        handler(m.id, m).catch((error) =>
          fail(m.id, (error && error.name) || "Error", String((error && error.message) || error)),
        )
      },
      sig,
    )
  }

  init()
}
