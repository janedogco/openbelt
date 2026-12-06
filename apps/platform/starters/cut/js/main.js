// Routing between the projects screen and the editor (?p=<project id>).
import { db, files } from "/sdk.js"
import { state, projects, mediaCol, saveNow, emit } from "./store.js"
import { loadMedia, importFiles, kindOf } from "./media.js"
import { openEditor } from "./editor.js"
import { newProject, SIZES } from "./model.js"
import * as A from "./actions.js"
import {
  h,
  icon,
  iconBtn,
  btn,
  menu,
  modal,
  toast,
  ago,
  fmtDur,
  uid,
  confirmDialog,
  busy,
  ratioBox,
} from "./ui.js"
import { projectDuration } from "./model.js"
import { dropzone, picker } from "../kit/kit.js"
import { SAMPLE, sampleDuration, sampleFiles, layOutSample } from "./sample.js"

const root = document.getElementById("app")
let closeEditor = null
let stopHomeDrop = null
const loading = () => h("div", { class: "loader-page" }, h("div", { class: "loader" }))

function route() {
  const id = new URLSearchParams(location.search).get("p")
  if (id) showEditor(id)
  else showHome()
}
addEventListener("popstate", route)

function go(id) {
  const url = new URL(location.href)
  if (id) url.searchParams.set("p", id)
  else url.searchParams.delete("p")
  history.pushState(null, "", url)
  // The prompt this app was built from (the starter page's "Built from" reads the same <pre>).
  function showPrompt() {
    const dlg = document.getElementById("prompt-dlg")
    const copy = dlg.querySelector(".copy")
    dlg.querySelector(".close").onclick = () => dlg.close()
    dlg.onclick = (e) => e.target === dlg && dlg.close()
    copy.onclick = async () => {
      await navigator.clipboard.writeText(dlg.querySelector("pre").textContent.trim())
      copy.textContent = "Copied"
      setTimeout(() => (copy.textContent = "Copy"), 1500)
    }
    dlg.showModal()
  }

  route()
}

async function leaveEditor() {
  stopHomeDrop?.()
  stopHomeDrop = null
  if (state.project) await saveNow().catch(() => {})
  closeEditor?.()
}

async function showEditor(id, then) {
  await leaveEditor()
  closeEditor = null
  root.replaceChildren(loading())
  try {
    const doc = await projects.get(id)
    if (!doc) {
      toast("That project doesn't exist any more", "error")
      return go(null)
    }
    state.id = id
    state.project = migrate(doc.data)
    state.sel.clear()
    state.time = 0
    state.playing = false
    state.save = "saved"
    await loadMedia(id)
    document.title = state.project.name + " · Cut"
    closeEditor = openEditor(root, { onHome: () => go(null) })
    then?.()
  } catch (e) {
    console.error(e)
    root.replaceChildren(
      h(
        "div",
        { class: "loader-page" },
        h("p", {}, "Couldn't open this project: " + e.message),
        btn("All projects", () => go(null)),
      ),
    )
  }
}

function migrate(p) {
  p.markers ||= []
  for (const c of p.clips) {
    c.kf ||= {}
    c.fx ||= {}
    c.tin ||= { type: "none", dur: 0.5 }
    c.tout ||= { type: "none", dur: 0.5 }
  }
  return p
}

async function createProject(name, w, h_, files) {
  const id = uid("p")
  const p = newProject(name, w, h_)
  p.sceneSet = !files?.length
  await projects.set(id, p)
  history.pushState(null, "", "?p=" + id)
  await showEditor(id, async () => {
    if (files?.length) {
      const list = await importFiles(files, id)
      if (list.length) A.addSequence(list)
    }
  })
}

// The sample project, made as the person's own: its files imported, then laid on the timeline.
async function createSample() {
  stopHomeDrop?.()
  stopHomeDrop = null
  root.replaceChildren(loading())
  let list
  try {
    list = await sampleFiles()
  } catch (e) {
    toast("Couldn't load the sample: " + e.message, "error")
    return showHome()
  }
  const id = uid("p")
  const p = newProject(SAMPLE.name, SAMPLE.width, SAMPLE.height)
  p.sceneSet = true
  await projects.set(id, p)
  history.pushState(null, "", "?p=" + id)
  await showEditor(id, async () => {
    try {
      layOutSample(await importFiles(list, id))
    } catch (e) {
      toast("Couldn't set up the sample: " + e.message, "error")
    }
  })
}

async function showHome() {
  await leaveEditor()
  closeEditor = null
  state.id = null
  state.project = null
  document.title = "Cut"
  const grid = h("div", { class: "gal projects" })
  const newBtn = h(
    "button",
    { class: "btn btn-primary", type: "button", onclick: () => newDialog() },
    icon("plus"),
    h("span", {}, "New project"),
  )
  const promptBtn = h(
    "button",
    { class: "btn btn-secondary", type: "button", id: "prompt-btn", onclick: () => showPrompt() },
    "Prompt",
  )
  const hero = h(
    "label",
    { class: "pick pick-big" },
    h("input", {
      type: "file",
      multiple: true,
      accept: "video/*,audio/*,image/*,.mov,.mkv",
      class: "visually-hidden",
    }),
    icon("upload", 28),
    h("b", {}, "Drop a video to start editing"),
    h("span", {}, "or click to choose files. Everything stays in your workspace."),
  )
  picker(hero, (_, list) => startWith(list))
  const page = h(
    "main",
    { class: "home" },
    hero,
    h(
      "div",
      { class: "tool-grid rows size-row", style: { "--cols": 4 } },
      SIZES.slice(0, 4).map((s) => sizeCard(s)),
    ),
    h(
      "div",
      { class: "home-head" },
      h("h2", {}, "Projects"),
      h("span", { class: "sp" }),
      promptBtn,
      newBtn,
    ),
    grid,
  )
  root.replaceChildren(page)
  stopHomeDrop?.()
  stopHomeDrop = dropzone((list) => startWith(list), { text: "Drop to start editing" })

  function sizeCard(s) {
    return h(
      "button",
      {
        class: "size-card",
        type: "button",
        onclick: (e) => busy(e.currentTarget, () => createProject("Untitled", s.w, s.h)),
      },
      h("span", { class: "art ratio-wrap" }, ratioBox(s.w, s.h)),
      h("b", {}, s.label),
      h("small", {}, s.sub),
    )
  }

  function startWith(list) {
    const media = list.filter(kindOf)
    if (!media.length) return toast("Drop a video, audio or image file", "error")
    const name = media[0].name.replace(/\.[^.]+$/, "")
    createProject(name, 1920, 1080, media)
  }

  grid.replaceChildren(h("div", { class: "loader" }))
  let docs = []
  try {
    let cursor = null
    do {
      const pg = await projects.list({ limit: 200, cursor })
      docs.push(...pg.docs)
      cursor = pg.cursor
    } while (cursor && docs.length < 1000)
  } catch (e) {
    grid.replaceChildren(
      h(
        "div",
        { class: "status err" },
        icon("x"),
        h("span", {}, "Couldn't load projects: " + e.message),
      ),
    )
    return
  }
  docs.sort((a, b) => (b.data.updated || 0) - (a.data.updated || 0))
  if (!docs.length) {
    // Nothing made yet: a sample to open and play with, where the projects will be.
    grid.replaceChildren(
      h(
        "div",
        {
          class: "gal-item",
          tabindex: 0,
          role: "link",
          "aria-label": `${SAMPLE.name}, a sample project`,
          onclick: createSample,
          onkeydown: (e) => e.key === "Enter" && createSample(),
        },
        h(
          "div",
          { class: "gal-thumb" },
          h("img", { src: SAMPLE.cover, alt: "" }),
          h("span", { class: "gal-badge" }, fmtDur(sampleDuration)),
        ),
        h(
          "div",
          { class: "gal-meta" },
          h("span", {}, h("b", {}, SAMPLE.name), h("small", {}, "Sample")),
        ),
      ),
    )
    return
  }
  grid.replaceChildren(
    ...docs.map((d) => {
      const p = d.data
      const card = h(
        "div",
        {
          class: "gal-item",
          tabindex: 0,
          role: "link",
          "aria-label": p.name,
          onclick: () => go(d.id),
          onkeydown: (e) => e.target === e.currentTarget && e.key === "Enter" && go(d.id),
        },
        h(
          "div",
          { class: "gal-thumb fit" },
          p.thumb ? h("img", { src: p.thumb, alt: "" }) : icon("film", 24),
          h("span", { class: "gal-badge" }, fmtDur(projectDuration(p))),
        ),
        h(
          "div",
          { class: "gal-meta" },
          h(
            "span",
            {},
            h("b", {}, p.name),
            h("small", {}, `${p.scene.width}×${p.scene.height} · ${ago(p.updated || d.updated)}`),
          ),
          iconBtn("more", "Project options", (e) => {
            e.stopPropagation()
            menu(e.currentTarget, null, [
              { label: "Open", icon: "folder", onClick: () => go(d.id) },
              { label: "Rename", icon: "text", onClick: () => rename(d) },
              { label: "Duplicate", icon: "copy", onClick: () => duplicate(d) },
              "-",
              { label: "Delete", icon: "trash", danger: true, onClick: () => remove(d) },
            ])
          }),
        ),
      )
      return card
    }),
  )

  async function rename(d) {
    let save
    const input = h("input", { class: "input", value: d.data.name, "aria-label": "Name" })
    const m = modal(
      "Rename project",
      h(
        "form",
        {
          class: "rename",
          onsubmit: async (e) => {
            e.preventDefault()
            await busy(e.submitter || save, () =>
              projects.update(d.id, { name: input.value.trim() || "Untitled" }),
            )
            m.close()
            showHome()
          },
        },
        input,
        h(
          "div",
          { class: "sheet-foot" },
          (save = h("button", { class: "btn btn-primary", type: "submit" }, "Save")),
        ),
      ),
    )
    input.focus()
    input.select()
  }

  async function duplicate(d) {
    const id = uid("p")
    const media = await allMedia()
    const mine = media.filter((m) => m.data.project === d.id)
    const map = new Map()
    for (const m of mine) {
      const nid = uid("m")
      map.set(m.id, nid)
      await mediaCol.set(nid, { ...m.data, project: id })
    }
    const p = structuredClone(d.data)
    p.name = p.name + " copy"
    p.updated = Date.now()
    for (const c of p.clips) if (c.mediaId) c.mediaId = map.get(c.mediaId) || c.mediaId
    await projects.set(id, p)
    toast("Project duplicated")
    showHome()
  }

  async function remove(d) {
    if (
      !(await confirmDialog(
        "Delete project?",
        `${d.data.name} and its media will be deleted for good.`,
      ))
    )
      return
    const media = await allMedia()
    const mine = media.filter((m) => m.data.project === d.id)
    const others = new Set(media.filter((m) => m.data.project !== d.id).map((m) => m.data.file?.id))
    for (const m of mine) {
      await mediaCol.delete(m.id).catch(() => {})
      if (m.data.file?.id && !others.has(m.data.file.id))
        await files.delete(m.data.file.id).catch(() => {})
    }
    await projects.delete(d.id)
    toast("Project deleted")
    showHome()
  }
}

async function allMedia() {
  const out = []
  let cursor = null
  do {
    const pg = await mediaCol.list({ limit: 1000, cursor })
    out.push(...pg.docs)
    cursor = pg.cursor
  } while (cursor)
  return out
}

function newDialog() {
  const m = modal(
    "New project",
    h(
      "div",
      { class: "tool-grid rows new-grid", style: { "--cols": 3 } },
      SIZES.map((s) =>
        h(
          "button",
          {
            class: "size-card",
            type: "button",
            onclick: (e) =>
              busy(e.currentTarget, async () => {
                await createProject("Untitled", s.w, s.h)
                m.close()
              }),
          },
          h("span", { class: "art ratio-wrap" }, ratioBox(s.w, s.h)),
          h("b", {}, s.label),
          h("small", {}, s.sub),
        ),
      ),
    ),
    { wide: true },
  )
}

route()
void db
void saveNow
void emit
