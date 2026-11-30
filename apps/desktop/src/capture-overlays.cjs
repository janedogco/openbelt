/**
 * @param {string} bgDataUrl
 * @param {number} width
 * @param {number} height
 * @returns {string}
 */
function buildRegionOverlayHtml(bgDataUrl, width, height) {
  const safeBg = JSON.stringify(bgDataUrl)

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>OpenBelt Capture Region</title>
<style>
  * { box-sizing: border-box; user-select: none; -webkit-user-select: none; }
  html, body {
    margin: 0; padding: 0; width: 100vw; height: 100vh; overflow: hidden;
    background: #000; cursor: crosshair;
    font: 500 12px/1.3 -apple-system, BlinkMacSystemFont, "Inter", system-ui, sans-serif;
  }
  #stage {
    position: fixed; inset: 0; width: 100%; height: 100%; display: block;
  }
  .hint {
    position: fixed; top: 18px; left: 50%; transform: translateX(-50%);
    display: inline-flex; align-items: center; gap: 10px;
    padding: 7px 14px; border-radius: 999px;
    background: rgba(18, 18, 20, 0.86); color: #f4f3ef;
    border: 1px solid rgba(255, 255, 255, 0.16);
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45);
    backdrop-filter: blur(16px); -webkit-backdrop-filter: blur(16px);
    pointer-events: none; letter-spacing: -0.01em;
  }
  .hint kbd {
    font: 600 11px/1 ui-monospace, "SF Mono", Menlo, monospace;
    padding: 2px 6px; border-radius: 5px;
    background: rgba(255, 255, 255, 0.12); border: 1px solid rgba(255, 255, 255, 0.18);
  }
  .badge {
    position: fixed; display: none; pointer-events: none;
    padding: 3px 8px; border-radius: 6px;
    background: rgba(16, 16, 18, 0.9); color: #fff;
    border: 1px solid rgba(255, 255, 255, 0.18);
    font: 600 11px/1.2 ui-monospace, "SF Mono", Menlo, monospace;
    box-shadow: 0 6px 18px rgba(0, 0, 0, 0.4);
  }
</style></head>
<body>
<canvas id="stage" width="${width}" height="${height}"></canvas>
<div class="hint" id="hint">
  <span>Drag to capture region</span>
  <span><kbd>Space</kbd> Full screen</span>
  <span><kbd>Esc</kbd> Cancel</span>
</div>
<div class="badge" id="badge"></div>
<script>
  const canvas = document.getElementById("stage");
  const ctx = canvas.getContext("2d");
  const badge = document.getElementById("badge");
  const hint = document.getElementById("hint");
  const dpr = window.devicePixelRatio || 1;
  const W = window.innerWidth;
  const H = window.innerHeight;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  ctx.scale(dpr, dpr);

  const img = new Image();
  let ready = false;
  let dragging = false;
  let sx = 0, sy = 0, cx = W / 2, cy = H / 2;

  function draw() {
    ctx.clearRect(0, 0, W, H);
    if (ready) ctx.drawImage(img, 0, 0, W, H);
    ctx.fillStyle = "rgba(0, 0, 0, 0.42)";
    ctx.fillRect(0, 0, W, H);

    if (dragging) {
      const x = Math.min(sx, cx);
      const y = Math.min(sy, cy);
      const w = Math.abs(cx - sx);
      const h = Math.abs(cy - sy);
      if (w > 1 && h > 1) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(x, y, w, h);
        ctx.clip();
        if (ready) ctx.drawImage(img, 0, 0, W, H);
        ctx.restore();

        ctx.strokeStyle = "rgba(255, 255, 255, 0.96)";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(x + 0.75, y + 0.75, Math.max(0, w - 1.5), Math.max(0, h - 1.5));

        badge.style.display = "block";
        badge.textContent = Math.round(w) + " × " + Math.round(h);
        badge.style.left = Math.min(W - 110, Math.max(8, x)) + "px";
        badge.style.top = (y > 32 ? y - 28 : y + h + 8) + "px";
      }
    } else {
      ctx.strokeStyle = "rgba(255, 255, 255, 0.35)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx + 0.5, 0); ctx.lineTo(cx + 0.5, H);
      ctx.moveTo(0, cy + 0.5); ctx.lineTo(W, cy + 0.5);
      ctx.stroke();
      badge.style.display = "block";
      badge.textContent = Math.round(cx) + ", " + Math.round(cy);
      badge.style.left = Math.min(W - 100, cx + 14) + "px";
      badge.style.top = Math.min(H - 30, cy + 14) + "px";
    }
  }

  img.onload = () => { ready = true; draw(); };
  img.src = ${safeBg};

  addEventListener("pointerdown", (e) => {
    if (e.button !== 0) { window.openbeltCapture.cancel(); return; }
    dragging = true;
    sx = cx = e.clientX;
    sy = cy = e.clientY;
    hint.style.opacity = "0";
    draw();
  });

  addEventListener("pointermove", (e) => {
    cx = e.clientX;
    cy = e.clientY;
    draw();
  });

  addEventListener("pointerup", (e) => {
    if (!dragging) return;
    dragging = false;
    cx = e.clientX;
    cy = e.clientY;
    const x = Math.min(sx, cx);
    const y = Math.min(sy, cy);
    const w = Math.abs(cx - sx);
    const h = Math.abs(cy - sy);
    if (w < 6 || h < 6) {
      window.openbeltCapture.cancel();
    } else {
      window.openbeltCapture.finish({ x, y, width: w, height: h });
    }
  });

  addEventListener("contextmenu", (e) => {
    e.preventDefault();
    window.openbeltCapture.cancel();
  });

  addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      window.openbeltCapture.cancel();
    } else if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      window.openbeltCapture.finish({ x: 0, y: 0, width: W, height: H });
    }
  });
</script>
</body></html>`
}

/**
 * @param {number} width
 * @param {number} height
 * @param {string} confirmLabel
 * @returns {string}
 */
function buildLiveRegionPickerHtml(width, height, confirmLabel) {
  const safeConfirm = JSON.stringify(confirmLabel)

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>OpenBelt Pick Region</title>
<style>
  * { box-sizing: border-box; user-select: none; -webkit-user-select: none; }
  html, body {
    margin: 0; padding: 0; width: 100vw; height: 100vh; overflow: hidden;
    background: transparent; cursor: crosshair;
    font: 500 12px/1.3 -apple-system, BlinkMacSystemFont, "Inter", system-ui, sans-serif;
  }
  #stage { position: fixed; inset: 0; width: 100%; height: 100%; display: block; }
  .chip {
    position: fixed; top: 18px; left: 50%; transform: translateX(-50%);
    display: inline-flex; align-items: center; gap: 9px;
    padding: 8px 14px; border-radius: 999px;
    background: rgba(18, 18, 22, 0.84); color: #f4f4f6;
    border: 1px solid rgba(255, 255, 255, 0.18);
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45);
    backdrop-filter: blur(18px); -webkit-backdrop-filter: blur(18px);
    pointer-events: none; white-space: nowrap;
  }
  .chip .dot { width: 8px; height: 8px; border-radius: 50%; corner-shape: round; background: #ef4444; box-shadow: 0 0 8px rgba(239,68,68,.75); }
  .chip .sub { color: rgba(255,255,255,0.68); }
  .chip kbd {
    font: 600 10px/1 ui-monospace, "SF Mono", Menlo, monospace;
    padding: 2px 6px; border-radius: 5px; color: rgba(255,255,255,0.84);
    background: rgba(255,255,255,0.14); border: 1px solid rgba(255,255,255,0.16);
  }
  .hud {
    position: fixed; display: none; flex-direction: column; align-items: center; gap: 6px;
    z-index: 10; cursor: default;
  }
  .pill {
    display: inline-flex; align-items: center; gap: 6px; padding: 5px;
    border-radius: 999px; background: rgba(18, 18, 22, 0.86);
    border: 1px solid rgba(255,255,255,0.18);
    box-shadow: 0 10px 28px rgba(0,0,0,0.48);
    backdrop-filter: blur(18px); -webkit-backdrop-filter: blur(18px);
    white-space: nowrap;
  }
  .ratio-btn {
    border: 0; background: transparent; color: rgba(255,255,255,0.74);
    font: 500 11px/1 -apple-system, BlinkMacSystemFont, sans-serif;
    padding: 5px 8px; border-radius: 999px; cursor: pointer; white-space: nowrap;
  }
  .ratio-btn:hover { background: rgba(255,255,255,0.14); color: #fff; }
  .ratio-btn.active { background: #3b82f6; color: #fff; font-weight: 600; }
  .confirm-btn {
    display: inline-flex; align-items: center; gap: 6px;
    border: 0; background: #e53935; color: #fff; cursor: pointer;
    font: 600 12px/1 -apple-system, BlinkMacSystemFont, sans-serif;
    padding: 6px 12px; border-radius: 999px; white-space: nowrap;
  }
  .confirm-btn:hover { background: #ef4444; }
  .confirm-btn .key {
    font: 600 10px/1 ui-monospace, Menlo, monospace; padding: 2px 4px;
    border-radius: 4px; background: rgba(255,255,255,0.2);
  }
  .cancel-btn {
    width: 26px; height: 26px; border-radius: 50%; corner-shape: round; border: 0; cursor: pointer;
    background: rgba(255,255,255,0.1); color: rgba(255,255,255,0.8);
    display: grid; place-items: center; font-size: 13px; line-height: 1;
  }
  .cancel-btn:hover { background: rgba(255,255,255,0.2); color: #fff; }
</style></head>
<body>
<canvas id="stage" width="${width}" height="${height}"></canvas>
<div class="chip" id="chip">
  <span class="dot"></span>
  <strong>Region Capture</strong>
  <span class="sub">Drag to select</span>
  <kbd>Esc</kbd>
</div>
<div class="hud" id="hud">
  <div class="pill" id="ratios"></div>
  <div class="pill">
    <button class="confirm-btn" id="confirmBtn" type="button">● <span id="confirmLabel"></span> <span class="key">⏎</span></button>
    <button class="cancel-btn" id="cancelBtn" type="button" title="Cancel (Esc)">✕</button>
  </div>
</div>
<script>
  const canvas = document.getElementById("stage");
  const ctx = canvas.getContext("2d");
  const chip = document.getElementById("chip");
  const hud = document.getElementById("hud");
  const ratiosEl = document.getElementById("ratios");
  const confirmBtn = document.getElementById("confirmBtn");
  const cancelBtn = document.getElementById("cancelBtn");
  document.getElementById("confirmLabel").textContent = ${safeConfirm};

  const dpr = window.devicePixelRatio || 1;
  const W = window.innerWidth;
  const H = window.innerHeight;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  ctx.scale(dpr, dpr);

  const PRESETS = [
    { id: "free", label: "Free", ratio: null },
    { id: "4:5", label: "4:5", ratio: 4 / 5 },
    { id: "16:9", label: "16:9", ratio: 16 / 9 },
    { id: "1:1", label: "1:1", ratio: 1 },
    { id: "9:16", label: "9:16", ratio: 9 / 16 },
    { id: "4:3", label: "4:3", ratio: 4 / 3 },
  ];
  const MIN_SIZE = 48;
  const HANDLE_R = 5;
  let state = "idle"; // idle | drawing | adjusting | moving | resizing
  let rect = null;
  let activePreset = "free";
  let dragOrigin = null;
  let moveOffset = null;
  let resizeHandle = null;
  let resizeStartRect = null;

  function activeRatio() {
    const p = PRESETS.find((x) => x.id === activePreset);
    return p ? p.ratio : null;
  }

  function renderPresetButtons() {
    ratiosEl.innerHTML = "";
    for (const p of PRESETS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ratio-btn" + (p.id === activePreset ? " active" : "");
      btn.textContent = p.label;
      btn.addEventListener("pointerdown", (e) => e.stopPropagation());
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        activePreset = p.id;
        if (rect && p.ratio) rect = reshapeRect(rect, p.ratio);
        renderPresetButtons();
        draw();
        positionHud();
      });
      ratiosEl.appendChild(btn);
    }
  }
  renderPresetButtons();

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  function reshapeRect(r, ratio) {
    const area = Math.max(r.width * r.height, MIN_SIZE * MIN_SIZE);
    let nw = Math.sqrt(area * ratio);
    let nh = nw / ratio;
    const minW = Math.max(MIN_SIZE, MIN_SIZE * ratio);
    const minH = minW / ratio;
    if (nw < minW) { nw = minW; nh = minH; }
    if (nw > W) { nw = W; nh = nw / ratio; }
    if (nh > H) { nh = H; nw = nh * ratio; }
    const cx = r.x + r.width / 2;
    const cy = r.y + r.height / 2;
    return {
      x: clamp(cx - nw / 2, 0, Math.max(0, W - nw)),
      y: clamp(cy - nh / 2, 0, Math.max(0, H - nh)),
      width: nw,
      height: nh,
    };
  }

  function handlePositions(r) {
    const mx = r.x + r.width / 2;
    const my = r.y + r.height / 2;
    return {
      nw: { x: r.x, y: r.y, cursor: "nwse-resize" },
      n: { x: mx, y: r.y, cursor: "ns-resize" },
      ne: { x: r.x + r.width, y: r.y, cursor: "nesw-resize" },
      e: { x: r.x + r.width, y: my, cursor: "ew-resize" },
      se: { x: r.x + r.width, y: r.y + r.height, cursor: "nwse-resize" },
      s: { x: mx, y: r.y + r.height, cursor: "ns-resize" },
      sw: { x: r.x, y: r.y + r.height, cursor: "nesw-resize" },
      w: { x: r.x, y: my, cursor: "ew-resize" },
    };
  }

  function hitHandle(px, py) {
    if (!rect) return null;
    const hs = handlePositions(rect);
    for (const k of ["nw", "ne", "sw", "se", "n", "s", "e", "w"]) {
      const h = hs[k];
      if (Math.hypot(px - h.x, py - h.y) <= 12) return k;
    }
    return null;
  }

  function inRect(px, py, r) {
    return r && px >= r.x && px <= r.x + r.width && py >= r.y && py <= r.y + r.height;
  }

  function resizeWithHandle(start, handle, px, py) {
    const ratio = activeRatio();
    px = clamp(px, 0, W);
    py = clamp(py, 0, H);
    let x1 = start.x, y1 = start.y, x2 = start.x + start.width, y2 = start.y + start.height;
    if (!ratio) {
      if (handle.includes("w")) x1 = Math.min(px, x2 - MIN_SIZE);
      if (handle.includes("e")) x2 = Math.max(px, x1 + MIN_SIZE);
      if (handle.includes("n")) y1 = Math.min(py, y2 - MIN_SIZE);
      if (handle.includes("s")) y2 = Math.max(py, y1 + MIN_SIZE);
      return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
    }
    let ax = start.x + start.width / 2, ay = start.y + start.height / 2;
    let dx = 0, dy = 0, nw = start.width, nh = start.height;
    if (handle === "nw" || handle === "ne" || handle === "sw" || handle === "se") {
      ax = handle.includes("w") ? x2 : x1;
      ay = handle.includes("n") ? y2 : y1;
      const dirX = handle.includes("w") ? -1 : 1;
      const dirY = handle.includes("n") ? -1 : 1;
      const maxW = dirX > 0 ? W - ax : ax;
      const maxH = dirY > 0 ? H - ay : ay;
      const maxAllowedW = Math.max(MIN_SIZE, Math.min(maxW, maxH * ratio));
      const minW = Math.max(MIN_SIZE, MIN_SIZE * ratio);
      const rawW = Math.max((px - ax) * dirX, (py - ay) * dirY * ratio);
      nw = clamp(rawW, Math.min(minW, maxAllowedW), maxAllowedW);
      nh = nw / ratio;
      return { x: dirX > 0 ? ax : ax - nw, y: dirY > 0 ? ay : ay - nh, width: nw, height: nh };
    }
    if (handle === "e" || handle === "w") {
      const dirX = handle === "e" ? 1 : -1;
      ax = handle === "e" ? x1 : x2;
      const maxW = dirX > 0 ? W - ax : ax;
      const maxH = Math.min(ay, H - ay) * 2;
      const maxAllowedW = Math.max(MIN_SIZE, Math.min(maxW, maxH * ratio));
      const minW = Math.max(MIN_SIZE, MIN_SIZE * ratio);
      nw = clamp((px - ax) * dirX, Math.min(minW, maxAllowedW), maxAllowedW);
      nh = nw / ratio;
      return { x: dirX > 0 ? ax : ax - nw, y: clamp(ay - nh / 2, 0, Math.max(0, H - nh)), width: nw, height: nh };
    }
    const dirY = handle === "s" ? 1 : -1;
    ay = handle === "s" ? y1 : y2;
    const maxH = dirY > 0 ? H - ay : ay;
    const maxW = Math.min(ax, W - ax) * 2;
    const maxAllowedH = Math.max(MIN_SIZE, Math.min(maxH, maxW / ratio));
    const minH = Math.max(MIN_SIZE, MIN_SIZE / ratio);
    nh = clamp((py - ay) * dirY, Math.min(minH, maxAllowedH), maxAllowedH);
    nw = nh * ratio;
    return { x: clamp(ax - nw / 2, 0, Math.max(0, W - nw)), y: dirY > 0 ? ay : ay - nh, width: nw, height: nh };
  }

  function positionHud() {
    if (!rect || state !== "adjusting") {
      hud.style.display = "none";
      return;
    }
    hud.style.display = "flex";
    const hw = hud.offsetWidth || 280;
    const hh = hud.offsetHeight || 76;
    const left = clamp(rect.x + rect.width / 2 - hw / 2, 12, Math.max(12, W - hw - 12));
    let top = rect.y + rect.height + 12;
    if (top + hh > H - 12) top = rect.y - hh - 12;
    if (top < 12) top = Math.max(12, rect.y + rect.height - hh - 12);
    hud.style.left = Math.round(left) + "px";
    hud.style.top = Math.round(top) + "px";
  }

  function draw() {
    ctx.clearRect(0, 0, W, H);
    if (!rect) return;
    ctx.fillStyle = "rgba(0, 0, 0, 0.45)";
    ctx.fillRect(0, 0, W, H);
    ctx.clearRect(rect.x, rect.y, rect.width, rect.height);

    ctx.save();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.96)";
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(rect.x + 0.75, rect.y + 0.75, Math.max(0, rect.width - 1.5), Math.max(0, rect.height - 1.5));
    ctx.restore();

    if (state === "adjusting") {
      const hs = handlePositions(rect);
      for (const k of Object.keys(hs)) {
        const h = hs[k];
        ctx.beginPath();
        ctx.arc(h.x, h.y, HANDLE_R, 0, Math.PI * 2);
        ctx.fillStyle = "#ffffff";
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = "rgba(0, 0, 0, 0.45)";
        ctx.stroke();
      }
    }
  }

  function confirmSelection() {
    if (!rect || rect.width < MIN_SIZE || rect.height < MIN_SIZE) return;
    window.openbeltCapture.finish({
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    });
  }

  confirmBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
  confirmBtn.addEventListener("click", (e) => { e.stopPropagation(); confirmSelection(); });
  cancelBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
  cancelBtn.addEventListener("click", (e) => { e.stopPropagation(); window.openbeltCapture.cancel(); });

  addEventListener("pointerdown", (e) => {
    if (e.button !== 0) { window.openbeltCapture.cancel(); return; }
    if (hud.contains(e.target)) return;
    const px = e.clientX, py = e.clientY;
    if (state === "adjusting") {
      const h = hitHandle(px, py);
      if (h) {
        state = "resizing";
        resizeHandle = h;
        resizeStartRect = { ...rect };
        positionHud();
        draw();
        return;
      }
      if (inRect(px, py, rect)) {
        state = "moving";
        moveOffset = { x: px - rect.x, y: py - rect.y };
        positionHud();
        draw();
        return;
      }
    }
    activePreset = "free";
    renderPresetButtons();
    chip.style.display = "none";
    state = "drawing";
    dragOrigin = { x: px, y: py };
    rect = { x: px, y: py, width: 0, height: 0 };
    positionHud();
    draw();
  });

  addEventListener("pointermove", (e) => {
    const px = e.clientX, py = e.clientY;
    if (state === "drawing" && dragOrigin) {
      rect = {
        x: Math.min(dragOrigin.x, px),
        y: Math.min(dragOrigin.y, py),
        width: Math.abs(px - dragOrigin.x),
        height: Math.abs(py - dragOrigin.y),
      };
      draw();
      return;
    }
    if (state === "moving" && moveOffset && rect) {
      rect.x = clamp(px - moveOffset.x, 0, Math.max(0, W - rect.width));
      rect.y = clamp(py - moveOffset.y, 0, Math.max(0, H - rect.height));
      draw();
      return;
    }
    if (state === "resizing" && resizeHandle && resizeStartRect) {
      rect = resizeWithHandle(resizeStartRect, resizeHandle, px, py);
      draw();
      return;
    }
    if (state === "adjusting") {
      const h = hitHandle(px, py);
      if (h) document.body.style.cursor = handlePositions(rect)[h].cursor;
      else if (inRect(px, py, rect)) document.body.style.cursor = "move";
      else document.body.style.cursor = "crosshair";
    }
  });

  addEventListener("pointerup", () => {
    if (state === "drawing") {
      if (rect && rect.width >= MIN_SIZE && rect.height >= MIN_SIZE) {
        state = "adjusting";
      } else {
        rect = null;
        state = "idle";
        chip.style.display = "inline-flex";
      }
      draw();
      positionHud();
    } else if (state === "moving" || state === "resizing") {
      state = "adjusting";
      draw();
      positionHud();
    }
  });

  addEventListener("dblclick", (e) => {
    if (state === "adjusting" && inRect(e.clientX, e.clientY, rect)) confirmSelection();
  });

  addEventListener("contextmenu", (e) => {
    e.preventDefault();
    window.openbeltCapture.cancel();
  });

  addEventListener("keydown", (e) => {
    if (e.key === "Escape") window.openbeltCapture.cancel();
    else if (e.key === "Enter" && state === "adjusting") {
      e.preventDefault();
      confirmSelection();
    }
  });
</script>
</body></html>`
}

/**
 * @param {import("electron").Rectangle} initialBounds
 * @param {string} initialElapsed
 * @returns {string}
 */
function buildRecordingFrameHtml(initialBounds, initialElapsed) {
  const safeBounds = JSON.stringify(initialBounds)
  const safeElapsed = JSON.stringify(initialElapsed)

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>OpenBelt Recording Frame</title>
<style>
  * { box-sizing: border-box; user-select: none; -webkit-user-select: none; }
  html, body {
    margin: 0; padding: 0; width: 100vw; height: 100vh; overflow: hidden;
    background: transparent;
    font: 500 12px/1 -apple-system, BlinkMacSystemFont, "Inter", system-ui, sans-serif;
  }
  #frame {
    position: fixed; pointer-events: none;
    border: 2px dashed rgba(255, 255, 255, 0.92);
    box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.55);
    border-radius: 3px;
  }
  #bar {
    position: fixed; display: inline-flex; align-items: center; gap: 8px;
    padding: 5px 7px 5px 11px; border-radius: 999px;
    background: rgba(18, 18, 22, 0.88); color: #f4f4f6;
    border: 1px solid rgba(255, 255, 255, 0.18);
    box-shadow: 0 10px 26px rgba(0, 0, 0, 0.45);
    backdrop-filter: blur(18px); -webkit-backdrop-filter: blur(18px);
    white-space: nowrap;
  }
  .dot {
    width: 8px; height: 8px; border-radius: 50%; corner-shape: round; background: #ef4444;
    animation: pulse 1.2s ease-in-out infinite;
  }
  @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
  #time { font-variant-numeric: tabular-nums; font-weight: 600; min-width: 38px; }
  .stop-btn {
    border: 0; background: #e53935; color: #fff; cursor: pointer;
    font: 600 11.5px/1 -apple-system, BlinkMacSystemFont, sans-serif;
    padding: 6px 11px; border-radius: 999px;
  }
  .stop-btn:hover { background: #ef4444; }
  .cancel-btn {
    width: 24px; height: 24px; border-radius: 50%; corner-shape: round; border: 0; cursor: pointer;
    background: rgba(255,255,255,0.1); color: rgba(255,255,255,0.8);
    display: grid; place-items: center; font-size: 12px;
  }
  .cancel-btn:hover { background: rgba(255,255,255,0.2); color: #fff; }
</style></head>
<body>
<div id="frame"></div>
<div id="bar">
  <span class="dot"></span>
  <span id="time"></span>
  <button class="stop-btn" id="stopBtn" type="button">Stop</button>
  <button class="cancel-btn" id="cancelBtn" type="button" title="Cancel">✕</button>
</div>
<script>
  const frameEl = document.getElementById("frame");
  const barEl = document.getElementById("bar");
  const timeEl = document.getElementById("time");
  const W = window.innerWidth;
  const H = window.innerHeight;

  function applyState(bounds, elapsedText) {
    if (bounds) {
      const pad = 3;
      const fx = Math.max(0, bounds.x - pad);
      const fy = Math.max(0, bounds.y - pad);
      const fw = Math.min(W - fx, bounds.width + pad * 2);
      const fh = Math.min(H - fy, bounds.height + pad * 2);
      frameEl.style.left = fx + "px";
      frameEl.style.top = fy + "px";
      frameEl.style.width = fw + "px";
      frameEl.style.height = fh + "px";
      frameEl.style.display = bounds.width > 0 && bounds.height > 0 ? "block" : "none";

      const bw = barEl.offsetWidth || 156;
      const bh = barEl.offsetHeight || 36;
      const bx = Math.max(12, Math.min(W - bw - 12, bounds.x + bounds.width / 2 - bw / 2));
      let by = bounds.y + bounds.height + 12;
      if (by + bh > H - 12) by = bounds.y - bh - 12;
      if (by < 12) by = 18;
      barEl.style.left = Math.round(bx) + "px";
      barEl.style.top = Math.round(by) + "px";
    }
    if (typeof elapsedText === "string") timeEl.textContent = elapsedText;
  }

  barEl.addEventListener("pointerenter", () => window.openbeltCapture.setRecordingFrameIgnoreMouse(false));
  barEl.addEventListener("pointerleave", () => window.openbeltCapture.setRecordingFrameIgnoreMouse(true));
  document.getElementById("stopBtn").addEventListener("click", () => window.openbeltCapture.recordingFrameAction("stop"));
  document.getElementById("cancelBtn").addEventListener("click", () => window.openbeltCapture.recordingFrameAction("cancel"));

  applyState(${safeBounds}, ${safeElapsed});
  window.openbeltCapture.onRecordingFrameUpdate((payload) => {
    applyState(payload?.bounds, payload?.elapsedText);
  });
</script>
</body></html>`
}

module.exports = {
  buildRegionOverlayHtml,
  buildLiveRegionPickerHtml,
  buildRecordingFrameHtml,
}
