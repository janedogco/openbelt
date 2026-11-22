/** Lucide icons for the question, by what the app asks for. */
const ICONS = {
  location:
    '<path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/>',
  camera:
    '<path d="M13.997 4a2 2 0 0 1 1.76 1.05l.486.9A2 2 0 0 0 18.003 7H20a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h1.997a2 2 0 0 0 1.759-1.048l.489-.904A2 2 0 0 1 10.004 4z"/><circle cx="12" cy="13" r="3"/>',
  microphone:
    '<path d="M12 19v3"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><rect x="9" y="2" width="6" height="13" rx="3"/>',
}

/**
 * The app frame's device features: location, camera and microphone, share and keeping the screen on (docs/sdk.md, "Device").
 * The frame grants the app none of them: a browser keeps a grant for the address bar's host, which is the workspace's, so one
 * app's grant would be every app's. So the app's SDK asks this page by message, only the app's own origin in this frame is heard,
 * and this page asks the person for that app (an Allow kept for the app on this device, a Not now until the page leaves; while
 * it asks, the page's other toasts wait: DEVICE_CSS), then calls the browser itself and sends the answer back. A camera's tracks go over by postMessage where the browser can
 * transfer them (Safari), else over a peer connection inside this device (Chrome, Firefox). A new page in the frame, or leaving
 * this one, stops the camera and lets the screen sleep.
 */
/** One toast at a time: while the frame's page asks for a device feature, its other toasts (notifications, install) wait. */
export const DEVICE_CSS = `body:has(> .device-ask) > .toast:not(.device-ask) { display: none; }`

export const DEVICE_SCRIPT = `(() => {
  const frame = document.querySelector("iframe");
  const origin = new URL(frame.dataset.src).origin;
  const key = "openbelt-device:" + (location.pathname.split("/")[2] || "");
  const icons = ${JSON.stringify(ICONS)};
  const asks = { location: "location", camera: "camera", microphone: "microphone", "camera and microphone": "camera and microphone" };
  const kept = () => { try { return JSON.parse(localStorage.getItem(key) || "{}"); } catch { return {}; } };
  const declined = new Set();
  let asking = Promise.resolve();
  const ask = (feature) => {
    if (kept()[feature] === true) return Promise.resolve(true);
    if (declined.has(feature)) return Promise.resolve(false);
    asking = asking.then(() => new Promise((resolve) => {
      if (kept()[feature] === true) return resolve(true);
      if (declined.has(feature)) return resolve(false);
      const box = document.createElement("aside");
      box.className = "toast device-ask"; box.setAttribute("role", "dialog"); box.setAttribute("aria-labelledby", "device-ask-title");
      box.innerHTML = '<svg class="toast-icon" viewBox="0 0 24 24" aria-hidden="true">' + icons[feature.startsWith("camera") ? "camera" : feature] + '</svg><h2 class="toast-title" id="device-ask-title"></h2><div class="toast-actions"><button type="button" class="btn btn-primary allow">Allow</button><button type="button" class="btn btn-ghost later">Not now</button></div>';
      box.querySelector(".toast-title").textContent = "Let " + frame.title + " use your " + asks[feature] + "?";
      const pick = (on) => {
        box.remove();
        if (on) localStorage.setItem(key, JSON.stringify({ ...kept(), [feature]: true }));
        else declined.add(feature);
        resolve(on);
      };
      box.querySelector(".allow").addEventListener("click", () => pick(true));
      box.querySelector(".later").addEventListener("click", () => pick(false));
      document.body.append(box);
    }));
    return asking;
  };
  const streams = new Map();
  const links = new Map();
  const locks = new Map();
  const send = (id, body, transfer) => frame.contentWindow.postMessage({ openbelt: "device", id, ...body }, origin, transfer || []);
  const fail = (id, name, message) => send(id, { ok: false, error: { name, message } });
  const stop = (media) => {
    for (const track of (streams.get(media) || { getTracks: () => [] }).getTracks()) track.stop();
    streams.delete(media);
    if (links.has(media)) links.get(media).close();
    links.delete(media);
  };
  const reset = () => {
    for (const media of [...streams.keys()]) stop(media);
    for (const lock of locks.values()) lock.release().catch(() => {});
    locks.clear();
  };
  frame.addEventListener("load", reset);
  addEventListener("pagehide", reset);
  // The browser lets go of a screen lock when the page is hidden (another app, the phone locked): take it again on return.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    for (const [id, lock] of locks)
      if (lock.released) navigator.wakeLock.request("screen").then((again) => { if (locks.has(id)) locks.set(id, again); else again.release(); }).catch(() => {});
  });
  const gathered = (pc) => new Promise((resolve) => {
    if (pc.iceGatheringState === "complete") return resolve();
    pc.addEventListener("icegatheringstatechange", () => { if (pc.iceGatheringState === "complete") resolve(); });
    setTimeout(resolve, 3000);
  });
  const handlers = {
    async location(id, m) {
      if (!(await ask("location"))) return fail(id, "NotAllowedError", frame.title + " isn't allowed your location");
      const position = await new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(resolve, (e) => reject(Object.assign(new Error(e.message), { name: ["", "NotAllowedError", "NotFoundError", "TimeoutError"][e.code] || "Error" })), m.options || {}));
      const c = position.coords;
      send(id, { ok: true, value: { latitude: c.latitude, longitude: c.longitude, accuracy: c.accuracy, altitude: c.altitude, altitudeAccuracy: c.altitudeAccuracy, heading: c.heading, speed: c.speed, timestamp: position.timestamp } });
    },
    async media(id, m) {
      const constraints = { video: (m.constraints && m.constraints.video) || false, audio: (m.constraints && m.constraints.audio) || false };
      if (!constraints.video && !constraints.audio) return fail(id, "TypeError", "ask for video, audio or both");
      const feature = constraints.video && constraints.audio ? "camera and microphone" : constraints.video ? "camera" : "microphone";
      if (!(await ask(feature))) return fail(id, "NotAllowedError", frame.title + " isn't allowed your " + feature);
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      const tracks = stream.getTracks();
      streams.set(id, stream);
      try {
        send(id, { ok: true, value: { tracks } }, tracks);
        return;
      } catch {}
      const pc = new RTCPeerConnection();
      links.set(id, pc);
      for (const track of tracks) pc.addTrack(track, stream);
      await pc.setLocalDescription(await pc.createOffer());
      await gathered(pc);
      send(id, { ok: true, value: { offer: { type: pc.localDescription.type, sdp: pc.localDescription.sdp }, kinds: tracks.length } });
    },
    async answer(id, m) {
      if (links.has(m.media)) await links.get(m.media).setRemoteDescription(m.answer);
      send(id, { ok: true, value: null });
    },
    async mediaStop(id, m) {
      stop(m.media);
      send(id, { ok: true, value: null });
    },
    async share(id, m) {
      await navigator.share(m.data);
      send(id, { ok: true, value: null });
    },
    async wakeLock(id) {
      locks.set(id, await navigator.wakeLock.request("screen"));
      send(id, { ok: true, value: null });
    },
    async wakeLockRelease(id, m) {
      const lock = locks.get(m.lock);
      locks.delete(m.lock);
      if (lock) await lock.release();
      send(id, { ok: true, value: null });
    },
  };
  addEventListener("message", (e) => {
    if (e.source !== frame.contentWindow || e.origin !== origin) return;
    const m = e.data;
    if (!m || m.openbelt !== "device" || typeof m.id !== "number" || !Object.hasOwn(handlers, m.op)) return;
    send(m.id, { heard: true });
    handlers[m.op](m.id, m).catch((error) => fail(m.id, (error && error.name) || "Error", String((error && error.message) || error)));
  });
})()`
