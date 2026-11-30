import frameDeviceSource from "@openbelt/client/frame-device.browser.js" with { type: "text" }
import { renderClient } from "@openbelt/client/inline"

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
 * it asks, the page's other toasts wait in components.css), then calls the browser itself and sends the answer back. A camera's tracks go over by postMessage where the browser can
 * transfer them (Safari), else over a peer connection inside this device (Chrome, Firefox). A new page in the frame, or leaving
 * this one, stops the camera and lets the screen sleep.
 */
export const DEVICE_SCRIPT = renderClient(frameDeviceSource, {
  __DEVICE_ICONS__: JSON.stringify(ICONS),
})
