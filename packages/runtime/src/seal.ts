// Sealing the journal at rest (OPENBELT_JOURNAL_KEY: an X25519 public key, base64 of its 32 bytes). Each file the journal writes
// (a segment of an object's records, an undo segment, a bundle part) gets a key of its own: an ephemeral X25519 key pair is made,
// its public half goes in the file's header, and the AES-256-GCM key is HKDF(X25519(ephemeral, owner)). The ephemeral private half
// is dropped at once; the file key stays in this process's memory while the file is written. Reading it back needs the owner's
// private key, which never comes to the server: `bun run drive capture` downloads a bundle and unseals it on the owner's machine.
//
// A sealed chunk: 12-byte nonce (4 random bytes of the file, then a counter), the ciphertext, the 16-byte tag.
import * as Effect from "effect/Effect"
import {
  createCipheriv,
  createDecipheriv,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  type KeyObject,
} from "node:crypto"

const SPKI = Buffer.from("302a300506032b656e032100", "hex")

const PKCS8 = Buffer.from("302e020100300506032b656e04220420", "hex")

const INFO = Buffer.from("openbelt journal v1")

const publicKeyOf = (raw: Uint8Array): KeyObject =>
  createPublicKey({ key: Buffer.concat([SPKI, raw]), format: "der", type: "spki" })

const privateKeyOf = (raw: Uint8Array): KeyObject =>
  createPrivateKey({ key: Buffer.concat([PKCS8, raw]), format: "der", type: "pkcs8" })

const fileKey = (secret: Buffer, ephemeral: Uint8Array) =>
  Buffer.from(hkdfSync("sha256", secret, ephemeral, INFO, 32))

/** A key pair for the owner: the public half (base64) goes in OPENBELT_JOURNAL_KEY, the private half stays on their machine. */
const rawKey = (key: KeyObject, type: "spki" | "pkcs8") =>
  Buffer.from(key.export({ type, format: "der" }))
    .subarray(-32)
    .toString("base64")

export const newKeyPair = () => {
  const pair = generateKeyPairSync("x25519")

  return {
    publicKey: rawKey(pair.publicKey, "spki"),
    privateKey: rawKey(pair.privateKey, "pkcs8"),
  }
}

export type Sealer = {
  /** What a reader needs besides the private key: the ephemeral public key (32 bytes). */
  readonly header: Uint8Array
  readonly seal: (plain: Uint8Array) => Uint8Array
}

/** A sealer for one file, to the owner's public key (base64). */
export const sealerFor = (ownerPublicKey: string): Sealer => {
  const ephemeral = generateKeyPairSync("x25519")

  const header = Buffer.from(ephemeral.publicKey.export({ type: "spki", format: "der" })).subarray(
    -32,
  )

  const key = fileKey(
    diffieHellman({
      privateKey: ephemeral.privateKey,
      publicKey: publicKeyOf(Buffer.from(ownerPublicKey, "base64")),
    }),
    header,
  )

  const prefix = randomBytes(4)
  let counter = 0n

  return {
    header,
    seal: (plain) => {
      const nonce = Buffer.alloc(12)

      prefix.copy(nonce, 0)
      nonce.writeBigUInt64BE(counter++, 4)

      const cipher = createCipheriv("aes-256-gcm", key, nonce)

      return Buffer.concat([nonce, cipher.update(plain), cipher.final(), cipher.getAuthTag()])
    },
  }
}

/** An opener for one file, from its header and the owner's private key (base64). Throws on a chunk that isn't the file's. */
export const openerFor = (ownerPrivateKey: string, header: Uint8Array) => {
  const key = fileKey(
    diffieHellman({
      privateKey: privateKeyOf(Buffer.from(ownerPrivateKey, "base64")),
      publicKey: publicKeyOf(header),
    }),
    header,
  )

  return (sealed: Uint8Array): Uint8Array => {
    const decipher = createDecipheriv("aes-256-gcm", key, sealed.subarray(0, 12))

    decipher.setAuthTag(sealed.subarray(sealed.length - 16))

    return Buffer.concat([
      decipher.update(sealed.subarray(12, sealed.length - 16)),
      decipher.final(),
    ])
  }
}

export const sealing = Effect.fn("runtime.sealing")(function* (master: string) {
  const key = yield* Effect.promise(async () => {
    const material = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(master),
      "HKDF",
      false,
      ["deriveKey"],
    )

    return crypto.subtle.deriveKey(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: new TextEncoder().encode("openbelt-connections"),
        info: new TextEncoder().encode("v1"),
      },
      material,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    )
  })

  return {
    seal: Effect.fnUntraced(function* (plain: string, bound: string) {
      const iv = crypto.getRandomValues(new Uint8Array(12))

      const sealed = yield* Effect.promise(() =>
        crypto.subtle.encrypt(
          { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(bound) },
          key,
          new TextEncoder().encode(plain),
        ),
      )

      return `v1.${iv.toBase64()}.${new Uint8Array(sealed).toBase64()}`
    }),

    open: Effect.fnUntraced(function* (sealed: string, bound: string) {
      const [version, iv, data] = sealed.split(".")

      if (version !== "v1" || iv === undefined || data === undefined) return undefined

      return yield* Effect.tryPromise(() =>
        crypto.subtle.decrypt(
          {
            name: "AES-GCM",
            iv: Uint8Array.fromBase64(iv),
            additionalData: new TextEncoder().encode(bound),
          },
          key,
          Uint8Array.fromBase64(data),
        ),
      ).pipe(
        Effect.map((plain) => new TextDecoder().decode(plain)),
        Effect.orElseSucceed(() => undefined),
      )
    }),
  }
})
