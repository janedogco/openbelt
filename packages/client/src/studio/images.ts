// Client-side image encoding, eager XHR upload with progress, and clipboard extraction for Studio.
import type { StudioImageMime } from "./types.ts"

export const MAX_STUDIO_IMAGES = 6

const MAX_STUDIO_IMAGE_BYTES = 1_500_000

const MAX_SIDE_PX = 1600

export type EncodedStudioImage = {
  readonly mimeType: StudioImageMime
  readonly data: string
  readonly width: number
  readonly height: number
}

const blobToBase64 = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()

    reader.addEventListener("load", () => {
      const out = typeof reader.result === "string" ? reader.result : ""
      const comma = out.indexOf(",")

      resolve(comma === -1 ? "" : out.slice(comma + 1))
    })
    reader.addEventListener("error", () => reject(new Error("Couldn't read image.")))
    reader.readAsDataURL(blob)
  })

const canvasToBlob = (
  canvas: HTMLCanvasElement,
  mime: string,
  quality: number,
): Promise<Blob | null> => new Promise((done) => canvas.toBlob(done, mime, quality))

const normalizeMime = (type: string): StudioImageMime => {
  if (
    type === "image/png" ||
    type === "image/jpeg" ||
    type === "image/webp" ||
    type === "image/gif"
  )
    return type

  return "image/jpeg"
}

export const imageFilesFromClipboard = (data: DataTransfer | null): Array<File> => {
  if (data === null) return []

  const files: Array<File> = []

  if (data.items !== undefined) {
    for (const item of Array.from(data.items)) {
      if (item.kind !== "file" || !item.type.startsWith("image/")) continue
      const file = item.getAsFile()

      if (file !== null) files.push(file)
    }
  }

  if (files.length === 0 && data.files !== undefined) {
    for (const file of Array.from(data.files)) {
      if (file.type.startsWith("image/")) files.push(file)
    }
  }

  return files
}

export const imageFilesFromDrop = (data: DataTransfer | null): Array<File> => {
  if (data === null) return []

  return Array.from(data.files).filter((file) => file.type.startsWith("image/"))
}

export const imageDisplayName = (file: File, index: number): string => {
  const rawName = file.name.trim()

  return rawName !== "" && rawName !== "image.png" ? rawName : `Screenshot ${index}`
}

export const encodeStudioImage = async (file: File): Promise<EncodedStudioImage> => {
  let out: Blob = file
  let mime: StudioImageMime = normalizeMime(file.type)
  let width = 0
  let height = 0

  if (mime === "image/gif" && file.size <= MAX_STUDIO_IMAGE_BYTES) {
    try {
      const bitmap = await createImageBitmap(file)

      width = bitmap.width
      height = bitmap.height
      bitmap.close?.()
    } catch {
      // keep dimensions 0 if browser cannot probe gif bitmap
    }
  } else {
    try {
      const bitmap = await createImageBitmap(file)
      const scale = Math.min(1, MAX_SIDE_PX / Math.max(bitmap.width, bitmap.height, 1))
      const w = Math.max(1, Math.round(bitmap.width * scale))
      const h = Math.max(1, Math.round(bitmap.height * scale))

      width = w
      height = h

      const keepOriginal =
        scale === 1 &&
        file.size <= MAX_STUDIO_IMAGE_BYTES &&
        (file.type === "image/png" || file.type === "image/webp" || file.type === "image/jpeg")

      if (!keepOriginal) {
        const canvas = document.createElement("canvas")

        canvas.width = w
        canvas.height = h
        canvas.getContext("2d")?.drawImage(bitmap, 0, 0, w, h)

        let encoded = await canvasToBlob(canvas, "image/webp", 0.86)

        if (encoded === null || encoded.type !== "image/webp") {
          encoded = await canvasToBlob(canvas, "image/jpeg", 0.86)
        }

        if (encoded !== null && encoded.size > MAX_STUDIO_IMAGE_BYTES) {
          encoded = await canvasToBlob(canvas, "image/jpeg", 0.68)
        }

        if (encoded !== null) {
          out = encoded
          mime = normalizeMime(encoded.type)
        }
      }

      bitmap.close?.()
    } catch {
      // fall back to raw file when createImageBitmap is unavailable
    }
  }

  if (out.size > MAX_STUDIO_IMAGE_BYTES) {
    throw new Error("Image is too large (max 1.5 MB).")
  }

  const data = await blobToBase64(out)

  if (data === "") {
    throw new Error("Couldn't read that image.")
  }

  return { mimeType: mime, data, width, height }
}

export const uploadStudioImage = (opts: {
  readonly app: string
  readonly form: string
  readonly mimeType: StudioImageMime
  readonly data: string
  readonly name: string
  readonly onProgress: (pct: number) => void
  readonly signal: AbortSignal
}): Promise<{ readonly id: string; readonly mimeType: string }> =>
  new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    const endpoint = `/_studio/${encodeURIComponent(opts.app)}/images`

    const onAbort = () => {
      xhr.abort()
      reject(new DOMException("Upload aborted", "AbortError"))
    }

    if (opts.signal.aborted) {
      onAbort()

      return
    }

    opts.signal.addEventListener("abort", onAbort, { once: true })

    xhr.upload.addEventListener("progress", (ev) => {
      if (!ev.lengthComputable || ev.total <= 0) return
      const ratio = Math.min(1, ev.loaded / ev.total)

      opts.onProgress(Math.round(20 + ratio * 75))
    })

    xhr.addEventListener("load", () => {
      opts.signal.removeEventListener("abort", onAbort)

      try {
        const parsed = JSON.parse(xhr.responseText) as {
          readonly ok?: boolean
          readonly id?: string
          readonly mimeType?: string
          readonly error?: string
        }

        if (
          xhr.status >= 200 &&
          xhr.status < 300 &&
          parsed.ok === true &&
          parsed.id !== undefined
        ) {
          opts.onProgress(100)
          resolve({ id: parsed.id, mimeType: parsed.mimeType ?? opts.mimeType })

          return
        }

        reject(new Error(parsed.error ?? "Couldn't upload image."))
      } catch {
        reject(new Error("Couldn't upload image."))
      }
    })

    xhr.addEventListener("error", () => {
      opts.signal.removeEventListener("abort", onAbort)
      reject(new Error("Network error uploading image."))
    })

    xhr.open("POST", endpoint)
    xhr.setRequestHeader("content-type", "application/json")
    xhr.send(
      JSON.stringify({
        mimeType: opts.mimeType,
        data: opts.data,
        name: opts.name,
        form: opts.form,
      }),
    )
  })

export const deleteStagedStudioImage = (app: string, form: string, uploadedId: string) => {
  void fetch(`/_studio/${encodeURIComponent(app)}/images/${encodeURIComponent(uploadedId)}`, {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ form }),
  }).catch(() => undefined)
}

export const studioImageUrl = (app: string, id: string): string => {
  const sep = id.lastIndexOf(":")
  const entryId = sep === -1 ? id : id.slice(0, sep)
  const index = sep === -1 ? "0" : id.slice(sep + 1)

  return `/_studio/${encodeURIComponent(app)}/images/${encodeURIComponent(entryId)}/${encodeURIComponent(index)}`
}
