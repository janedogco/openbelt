import { brokered, workspaceOrigin } from "./env.js"

/** @type {Map<number, (m: { heard?: boolean; ok?: boolean; value?: unknown; error?: { message: string; name: string } }) => void>} */
const deviceWaiting = new Map()

let deviceCalls = 0

addEventListener("message", (e) => {
  if (e.source === parent && e.origin === workspaceOrigin && e.data && e.data.openbelt === "device")
    deviceWaiting.get(e.data.id)?.(e.data)
})

/**
 * @param {string} op
 * @param {Record<string, unknown>} [fields]
 * @returns {Promise<{ id: number; value: unknown }>}
 */
const broker = (op, fields = {}) =>
  new Promise((resolve, reject) => {
    const id = ++deviceCalls

    const unheard = setTimeout(() => {
      deviceWaiting.delete(id)
      reject(
        Object.assign(
          new Error(
            "device." +
              op +
              ": this page is in a frame OpenBelt doesn't run; open the app in OpenBelt or in Fullscreen",
          ),
          { name: "NotSupportedError" },
        ),
      )
    }, 3000)

    deviceWaiting.set(id, (m) => {
      clearTimeout(unheard)

      if (m.heard) return

      deviceWaiting.delete(id)

      if (m.ok) resolve({ id, value: m.value })
      else
        reject(
          Object.assign(new Error(m.error?.message ?? "device error"), {
            name: m.error?.name ?? "Error",
          }),
        )
    })
    parent.postMessage({ openbelt: "device", id, op, ...fields }, workspaceOrigin)
  })

/** @param {GeolocationPosition} p */
const positionOf = (p) => ({
  latitude: p.coords.latitude,
  longitude: p.coords.longitude,
  accuracy: p.coords.accuracy,
  altitude: p.coords.altitude,
  altitudeAccuracy: p.coords.altitudeAccuracy,
  heading: p.coords.heading,
  speed: p.coords.speed,
  timestamp: p.timestamp,
})

// A brokered stream's tracks: stopping the last one stops the camera in the frame's page too.
/**
 * @param {MediaStream} stream
 * @param {number} media
 * @param {RTCPeerConnection | null} link
 */
const stopsTogether = (stream, media, link) => {
  let live = stream.getTracks().length

  for (const track of stream.getTracks()) {
    const stop = track.stop.bind(track)
    let stopped = false

    track.stop = () => {
      stop()

      if (stopped) return

      stopped = true

      if (--live > 0) return

      link?.close()
      broker("mediaStop", { media }).catch(() => {})
    }
  }

  return stream
}

export const device = {
  /**
   * Where the device is: { latitude, longitude, accuracy, altitude, altitudeAccuracy, heading, speed, timestamp }.
   * @param {PositionOptions} [options]
   */
  async location(options = {}) {
    if (brokered) return (await broker("location", { options })).value

    const pos = await /** @type {Promise<GeolocationPosition>} */ (
      new Promise((resolve, reject) =>
        navigator.geolocation.getCurrentPosition(
          resolve,
          (e) =>
            reject(
              Object.assign(new Error(e.message), {
                name: ["", "NotAllowedError", "NotFoundError", "TimeoutError"][e.code] || "Error",
              }),
            ),
          options,
        ),
      )
    )

    return positionOf(pos)
  },
  /**
   * The camera, the microphone or both, as getUserMedia's constraints ask: a MediaStream. Stop its tracks when done.
   * @param {MediaStreamConstraints} [constraints]
   */
  async media(constraints = { video: true }) {
    if (!brokered) return await navigator.mediaDevices.getUserMedia(constraints)

    const { id, value: rawValue } = await broker("media", {
      constraints: { video: constraints.video ?? false, audio: constraints.audio ?? false },
    })

    const value =
      /** @type {{ tracks?: MediaStreamTrack[]; kinds: number; offer: RTCSessionDescriptionInit }} */ (
        rawValue
      )

    if (value.tracks) return stopsTogether(new MediaStream(value.tracks), id, null)

    const pc = new RTCPeerConnection()
    /** @type {MediaStreamTrack[]} */
    const tracks = []

    const arrived = new Promise((resolve) => {
      pc.ontrack = (e) => {
        tracks.push(e.track)

        if (tracks.length === value.kinds) resolve(undefined)
      }
    })

    await pc.setRemoteDescription(value.offer)
    await pc.setLocalDescription(await pc.createAnswer())
    await new Promise((resolve) => {
      if (pc.iceGatheringState === "complete") {
        resolve(undefined)

        return
      }

      pc.addEventListener("icegatheringstatechange", () => {
        if (pc.iceGatheringState === "complete") resolve(undefined)
      })
      setTimeout(() => resolve(undefined), 3000)
    })
    const desc = pc.localDescription

    await broker("answer", {
      media: id,
      answer: { type: desc?.type, sdp: desc?.sdp },
    })
    await arrived

    return stopsTogether(new MediaStream(tracks), id, pc)
  },
  /**
   * The device's share sheet, from a tap: { title, text, url, files } as navigator.share takes them.
   * @param {ShareData} data
   */
  async share(data) {
    if (brokered) await broker("share", { data })
    else await navigator.share(data)
  },
  /** Keeps the screen on while the page is shown: { release() }. */
  async wakeLock() {
    if (!brokered) {
      const lock = await navigator.wakeLock.request("screen")

      return { release: () => lock.release() }
    }

    const { id } = await broker("wakeLock")

    return { release: () => broker("wakeLockRelease", { lock: id }).then(() => undefined) }
  },
}
