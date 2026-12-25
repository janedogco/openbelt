import { Effect, Option, Schema } from "effect"
import { define } from "../../../kernel/host.ts"

const peer = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(320))

const type = Schema.Literals(["offer", "answer"])

const id = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_-]{1,64}$/))

const sdp = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64000))

const request = Schema.decodeUnknownOption(
  Schema.Union([
    Schema.Struct({ op: Schema.Literal("send"), peer, type, id, sdp }),
    Schema.Struct({ op: Schema.Literal("get"), peer, type, id }),
  ]),
)

const signal = Schema.Struct({ to: peer, id, sdp, expires: Schema.Number })

export const webrtcPlugin = define({
  id: "webrtc",
  effect: Effect.fn("plugin.webrtc")(function* (host) {
    yield* host.app.registerCapability({
      name: "rtcSignal",
      description: "Exchange a WebRTC offer or answer with a signed-in peer.",
      handle: Effect.fnUntraced(function* (input, ctx) {
        const me = ctx.caller?.email

        if (!me) return { error: "Sign in to exchange WebRTC descriptions." }
        const decoded = request(input)

        if (Option.isNone(decoded))
          return {
            error:
              "Supply op (send or get), peer email, type (offer or answer), session id and SDP for send.",
          }
        const msg = decoded.value
        const sender = msg.op === "send" ? me : msg.peer
        const key = JSON.stringify([ctx.app, ctx.env, sender, msg.type])
        const now = Date.now()

        if (msg.op === "send") {
          yield* ctx.storage.set(key, {
            to: msg.peer,
            id: msg.id,
            sdp: msg.sdp,
            expires: now + 60000,
          })

          return { sent: true }
        }

        const row = yield* ctx.storage.get(key)

        if (!Schema.is(signal)(row) || row.to !== me || row.id !== msg.id || row.expires <= now)
          return null

        return { type: msg.type, sdp: row.sdp }
      }),
    })
  }),
})
