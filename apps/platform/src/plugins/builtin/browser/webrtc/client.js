import { db } from "../../../../../../../packages/client/src/sdk/db.js"

/**
 * @param {RTCPeerConnection} pc
 * @param {string} peer
 * @param {string} id
 * @param {string} [fn]
 */
async function send(pc, peer, id, fn = "signal") {
  await pc.setLocalDescription()
  const until = Date.now() + 10000

  while (pc.iceGatheringState !== "complete") {
    if (pc.signalingState === "closed" || Date.now() >= until)
      throw new Error("ICE gathering stopped. Reconnect and check your ICE servers.")
    await new Promise((resolve) => setTimeout(resolve, 50))
  }

  const local = pc.localDescription

  if (!local) throw new Error("Missing local description. Start a new connection.")
  const reply = await db.fn(fn, { op: "send", peer, id, type: local.type, sdp: local.sdp })

  if (!reply?.sent) throw new Error(reply?.error ?? "Could not send WebRTC description.")
}

/**
 * @param {RTCPeerConnection} pc
 * @param {string} peer
 * @param {string} id
 * @param {string} [fn]
 */
async function receive(pc, peer, id, fn = "signal") {
  const type = pc.signalingState === "have-local-offer" ? "answer" : "offer"
  const reply = await db.fn(fn, { op: "get", peer, id, type })

  if (reply === null) return false

  if (reply.error) throw new Error(reply.error)
  await pc.setRemoteDescription(reply)

  return true
}

export const rtc = { send, receive }
