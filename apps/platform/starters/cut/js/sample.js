// The sample project: four clips and a music bed that ship with the app (samples/), laid on a timeline with a title,
// so someone with no project yet has one to play with. It is made like any project: the files go into the person's
// own files, the project and its media into their documents.
import { commit, emit, resetHistory } from "./store.js"
import { makeClip, TEXT_STYLES } from "./model.js"
import { uid } from "./ui.js"

export const SAMPLE = {
  name: "A day outside",
  cover: "samples/cover.webp",
  width: 1280,
  height: 720,
  // Each clip plays 5.1 seconds of its 6: ten beats of the music (117 beats a minute), so every cut lands on a beat.
  clips: [
    { file: "coffee.mp4", in: 0.4, duration: 5.1 },
    { file: "trail.mp4", in: 0.4, duration: 5.1 },
    { file: "beach.mp4", in: 0.4, duration: 5.1 },
    { file: "sunset.mp4", in: 0.4, duration: 5.1 },
  ],
  music: "music.mp3",
}

/** How long the sample runs, for its card. */
export const sampleDuration = SAMPLE.clips.reduce((t, c) => t + c.duration, 0)

const TYPES = { mp4: "video/mp4", mp3: "audio/mpeg" }

/** The sample's files, fetched from the app's own folder, as the Files an import takes. */
export async function sampleFiles() {
  const names = [...SAMPLE.clips.map((c) => c.file), SAMPLE.music]
  return Promise.all(
    names.map(async (name) => {
      const response = await fetch(`samples/${name}`)
      if (!response.ok) throw new Error(`${name} (${response.status})`)
      return new File([await response.blob()], name, { type: TYPES[name.split(".").pop()] })
    }),
  )
}

/** Lay the imported sample files on the open (empty) project's timeline: a title over the clips, the music under them. */
export function layOutSample(media) {
  const named = (name) => media.find((m) => m.name === name)
  commit((p) => {
    const video = p.layers[0]
    const title = { id: uid("l"), name: "Title" }
    const music = { id: uid("l"), name: "Music" }
    video.name = "Video"
    p.layers = [title, video, music]

    let end = 0
    const placed = []
    for (const s of SAMPLE.clips) {
      const m = named(s.file)
      if (!m) continue
      const c = makeClip(p, "video", {
        media: m,
        layerId: video.id,
        start: end,
        duration: s.duration,
      })
      c.in = s.in
      c.props.fit = "cover"
      placed.push(c)
      end += s.duration
    }
    // It opens on a picture, not on black (the project's own picture is taken there too), and ends on a fade.
    if (placed.length) placed.at(-1).tout = { type: "fade", dur: 1 }
    p.clips.push(...placed)

    const text = makeClip(p, "text", {
      layerId: title.id,
      start: 0.6,
      duration: 3.4,
      text: { ...TEXT_STYLES.find((s) => s.id === "title").text, size: 88, content: SAMPLE.name },
    })
    text.name = SAMPLE.name
    text.tin = { type: "rise", dur: 0.6 }
    text.tout = { type: "fade", dur: 0.5 }
    p.clips.push(text)

    const m = named(SAMPLE.music)
    if (m && end > 0) {
      const c = makeClip(p, "audio", {
        media: m,
        layerId: music.id,
        start: 0,
        duration: Math.min(end, m.duration || end),
      })
      c.fadeOut = 1.5
      c.props.volume = 0.8
      p.clips.push(c)
    }
  })
  // The sample opens as it is: Undo starts from here, not from an empty timeline.
  resetHistory()
  emit("project")
  emit("fit")
}
