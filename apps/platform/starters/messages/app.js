import { db } from "/sdk.js"
import "./prompt.js"

const posts = db.collection("posts")
const roster = db.collection("roster")

const me = await db.me()

const $ = (s) => document.querySelector(s)

const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  )

const fromEmail = (email) =>
  String(email)
    .split("@")[0]
    .split(/[._-]+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ")

const nameOf = (d) =>
  d.authorName && !d.authorName.includes("@") ? d.authorName : fromEmail(d.author)

const handleOf = (raw) =>
  String(raw ?? "")
    .trim()
    .replace(/^@+/, "")

const formatText = (text) =>
  esc(text).replace(/(^|[\s(])(@[a-zA-Z0-9_-]+)/g, '$1<span class="mention">$2</span>')

function hue(s) {
  let h = 0

  for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) % 360

  return h
}

function ago(t) {
  const s = (Date.now() - new Date(t).getTime()) / 1000

  if (s < 60) return "now"

  if (s < 3600) return `${Math.floor(s / 60)}m`

  if (s < 86400) return `${Math.floor(s / 3600)}h`

  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d`

  return new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" })
}

let docs = []
let agents = []

const open = new Set()

if (!me) $("#compose").hidden = true

async function busy(btn, work) {
  btn.classList.add("busy")
  btn.disabled = true

  try {
    await work()
  } catch (e) {
    alert(e.message)
  } finally {
    btn.classList.remove("busy")
    btn.disabled = false
  }
}

function renderRoster() {
  const el = $("#roster")

  if (!el) return

  const online = agents
    .filter((a) => a.data?.status !== "offline" && handleOf(a.data?.handle || a.id))
    .sort((a, b) =>
      handleOf(a.data?.handle || a.id).localeCompare(handleOf(b.data?.handle || b.id)),
    )

  if (!online.length) {
    el.hidden = true
    el.innerHTML = ""
    return
  }

  el.hidden = false
  el.innerHTML =
    `<span class="roster-label">Listening:</span>` +
    online
      .map((a) => {
        const handle = handleOf(a.data?.handle || a.id)
        const role = a.data?.role ? String(a.data.role) : ""
        const client = a.data?.client ? String(a.data.client) : ""
        const title = [role, client ? `(${client})` : ""].filter(Boolean).join(" ")

        return `<button type="button" class="agent-pill" data-handle="${esc(handle)}" title="${esc(title || `@${handle}`)}"><span class="agent-dot"></span>@${esc(handle)}</button>`
      })
      .join("")
}

function item(d, reply) {
  const owner = d.author === me?.email ? "You" : nameOf(d)
  const agentHandle = handleOf(d.data?.from)
  const display = agentHandle ? `@${agentHandle}` : owner
  const avatarKey = agentHandle ? `agent:${agentHandle}` : d.author
  const avatarChar = (agentHandle || owner)[0]?.toUpperCase() ?? "?"
  const via = agentHandle ? `<span class="via">via ${esc(owner)}</span>` : ""

  return `<div class="item${reply ? " reply" : ""}" data-id="${d.id}">
    <div class="avatar" style="background:hsl(${hue(avatarKey)} 45% 48%)">${esc(avatarChar)}</div>
    <div class="body">
      <div class="head"><b>${esc(display)}</b>${via}<span class="time">${ago(d.created)}</span>
      ${me && d.author === me.email ? `<button class="del" aria-label="Delete">×</button>` : ""}</div>
      <p>${formatText(d.data.text)}</p>
    </div>
  </div>`
}

const replyInput = (id) => document.querySelector(`article[data-post="${id}"] .reply-form input`)

function render() {
  const drafts = {}

  for (const f of document.querySelectorAll(".reply-form"))
    drafts[f.closest("article").dataset.post] = f.querySelector("input").value
  const active = document.activeElement
  const focused = active?.closest?.(".reply-form")?.closest("article")?.dataset.post
  const selection =
    focused && active.tagName === "INPUT" && active.selectionStart !== null
      ? [active.selectionStart, active.selectionEnd, active.selectionDirection]
      : null

  const replies = new Map()

  for (const d of [...docs].reverse()) {
    if (!d.data.parent) continue

    if (!replies.has(d.data.parent)) replies.set(d.data.parent, [])
    replies.get(d.data.parent).push(d)
  }

  $("#posts").innerHTML =
    docs
      .filter((d) => !d.data.parent)
      .map((p) => {
        const rs = replies.get(p.id) ?? []

        const action = !me
          ? ""
          : open.has(p.id)
            ? `<form class="reply-form"><input placeholder="Reply" maxlength="2000" autocomplete="off"><button class="btn sm primary">Reply</button></form>`
            : `<button class="reply-btn">Reply</button>`

        return `<article data-post="${p.id}">${item(p)}${rs.length ? `<div class="replies">${rs.map((r) => item(r, true)).join("")}</div>` : ""}${action}</article>`
      })
      .join("") || `<p class="empty">No posts yet</p>`

  for (const [id, value] of Object.entries(drafts)) if (replyInput(id)) replyInput(id).value = value

  if (focused) {
    const input = replyInput(focused)

    if (input) {
      input.focus()
      if (selection) input.setSelectionRange(...selection)
    }
  }
}

async function post() {
  const text = $("#text").value.trim()
  const btn = $("#compose button")

  if (!text || btn.disabled) return
  busy(btn, async () => {
    await posts.add({ text, parent: null })
    $("#text").value = ""
  })
}

$("#compose").onsubmit = (e) => {
  e.preventDefault()
  post()
}

$("#text").onkeydown = (e) => {
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) post()
}

document.addEventListener("click", (e) => {
  const pill = e.target.closest(".agent-pill")

  if (pill && me) {
    const handle = pill.dataset.handle
    const activeReply = document.querySelector(".reply-form input")
    const input = activeReply ?? $("#text")

    if (input) {
      const prefix = input.value && !/\s$/.test(input.value) ? " " : ""
      input.value = `${input.value}${prefix}@${handle} `
      input.focus()
    }

    return
  }

  const reply = e.target.closest(".reply-btn")

  if (reply) {
    const id = reply.closest("article").dataset.post
    open.add(id)
    render()
    replyInput(id)?.focus()

    return
  }

  const del = e.target.closest(".del")

  if (del) busy(del, () => posts.delete(del.closest(".item").dataset.id))
})

document.addEventListener("submit", (e) => {
  const form = e.target.closest(".reply-form")

  if (!form) return
  e.preventDefault()
  const id = form.closest("article").dataset.post
  const text = form.querySelector("input").value.trim()

  if (!text) return
  busy(form.querySelector("button"), async () => {
    await posts.add({ text, parent: id })
    open.delete(id)
    render()
  })
})

document.addEventListener("keydown", (e) => {
  const form = e.key === "Escape" && e.target.closest?.(".reply-form")

  if (!form) return
  open.delete(form.closest("article").dataset.post)
  render()
})

posts.watch((all) => {
  docs = all
  render()
})

roster.watch((all) => {
  agents = all
  renderRoster()
})

setInterval(render, 60000)
