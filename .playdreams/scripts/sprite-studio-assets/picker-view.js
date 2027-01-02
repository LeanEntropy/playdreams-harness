// Pure markup for the picker workspace: data in, HTML string out. Images carry data-src, never src,
// and markup uses class names only — every visual rule lives in sprite-studio-dark.css.
import { renderClipViewer } from "./clip-viewer.js";
import { DEFAULT_FPS, FPS_MAX, FPS_MIN, MIN_FRAMES } from "./picker-state.js";
import { seamBand } from "./seam-core.js";
import { esc } from "./ss-common.js";

const TAKE_KEY = /^([a-z][a-z0-9-]{0,62})\/([a-z][a-z0-9-]{0,62})\/(t-\d{3,6})$/;
export const count = (n) => String(Number(n) || 0);

export const takeKey = (t) => `${t.characterId}/${t.actionId}/${t.takeId}`;

// The clean frames' pixel size as a chip, or "" when unknown. Server-supplied numbers only.
export const sizeLabel = (s) => (s && s.width ? `${count(s.width)}×${count(s.height)} px` : "");

export function parseTakeKey(s) {
  const m = TAKE_KEY.exec(String(s ?? ""));
  return m ? { characterId: m[1], actionId: m[2], takeId: m[3] } : null;
}

export function renderAnimColumn() {
  return `<div class="stage tall checker"><span class="stage-tag">animation</span><img id="live-img" alt="animation preview" hidden><p class="empty" id="live-empty">Pick at least ${MIN_FRAMES} frames to see them play.</p></div>
<div class="readout"><span>frame <b id="live-pos">0</b> / <b id="live-len">0</b></span><span class="grow"></span><span id="pb-sum"></span></div>
<div class="readout" id="seam-read">${renderSeamReadout(null)}</div>
<details class="fold" open><summary>Playback</summary><div class="fold-body">
<div class="rng-row"><label for="rng-fps">Speed</label><input class="rng" id="rng-fps" type="range" data-action="art_save_selection" min="${FPS_MIN}" max="${FPS_MAX}" value="${DEFAULT_FPS}"><span class="v" id="v-fps">${DEFAULT_FPS} FPS</span></div>
<div class="row"><label class="check"><input type="checkbox" id="pingpong" data-action="art_save_selection"> ping-pong</label><span class="grow"></span><button class="btn ghost" type="button" id="play" data-local="play">Pause</button></div>
</div></details>
<div class="readout"><button class="btn primary" type="button" id="save" data-action="art_save_selection" disabled>Save selection</button><span id="save-state"></span></div>
<div id="stage-actions"></div>`;
}

// The wrap seam of the current play order, as an advisory percentage in its band (spec §6.8): under
// 5% good, 5–12% visible, over 12% bad. A null score (no loop yet, or pixels that would not load) reads
// as "—" — never a fabricated 0. The band name doubles as the colour class the CSS keys off.
export function renderSeamReadout(score) {
  const band = seamBand(score);
  if (band === null) return '<span class="seam">seam &mdash;</span>';
  return `<span class="seam ${band}">seam ${(score * 100).toFixed(1)}% <b>${band}</b></span>`;
}

export function renderSaveState({ dirty = false, canSave = true, savedAt = null, notice = null }) {
  const parts = [];
  if (dirty) parts.push('<span class="amber" id="unsaved">unsaved</span>');
  else if (savedAt) parts.push(`<span>saved ${esc(String(savedAt).slice(11, 19))}</span>`);
  if (dirty && !canSave) parts.push(`<span>a selection needs at least ${MIN_FRAMES} frames</span>`);
  return `${parts.join(" ")}${notice ? `<div class="notice">${esc(notice)}</div>` : ""}`;
}

// The action's takes as chips, the selected one marked, plus the warning that names EXACTLY what an
// approval restales. Class names only — every colour is a theme token, so the chips read in dark and
// light alike. The warning always shows (even for one take) so the owner knows the whole chain an
// approval moves; the selected chip is not a button that does anything, it just reads as current.
export function renderTakeChips({ takes = [], selectedTakeId = null } = {}) {
  const chips = takes
    .map((t) => {
      const sel = t.takeId === selectedTakeId;
      return `<button class="chip take-chip${sel ? " sel" : ""}" type="button" data-action="art_approve_take" data-approve-take="${esc(t.takeId)}"${sel ? ' aria-current="true"' : ""}>${esc(t.takeId)}</button>`;
    })
    .join("");
  return `<div class="rail-h section">Takes &mdash; approve one to select it</div>
<div class="chips take-chips" id="take-chips">${chips}</div>
<p class="hint-sm take-stale-warn">Approving a different take restales this action's selection, its matte verdict, its sprite sheet and its exports &mdash; you rebuild them for the newly selected take.</p>`;
}

export function renderWorkspace(take) {
  const n = count(take.frames.length);
  return `<div class="ws">
<div class="ws-rail"><div class="subject"><div><div class="nm">${esc(take.displayName)}</div><div class="meta">${esc(take.actionId)} &middot; ${esc(take.takeId)}</div></div></div><a class="btn ghost" href="?">All clips</a>
${renderTakeChips({ takes: take.takes ?? [], selectedTakeId: take.selectedTake ?? take.takeId })}</div>
<div class="ws-anim">${renderAnimColumn()}</div>
<div class="ws-src">
<div class="stage mid checker" id="frame-stage"><span class="stage-tag">frame</span><img id="onion-img" class="onion" alt="" hidden><img id="focus-img" alt="focused frame"></div>
${renderViewControls()}
<div class="readout"><span>frame <b id="focus-n">1</b> / <b>${n}</b></span><span class="grow"></span><span id="clean-size">${take.cleanSize ? `${sizeLabel(take.cleanSize)} · ` : ""}</span><span>${n} clean frames</span></div>
${renderCleanControls()}
${renderClipPlayer(take)}
<div class="rail-h section">Frames &mdash; click to pick or drop</div>
<div class="strip frames" id="strip"></div>
<div class="readout"><span id="sel-count">0 in play order</span><span class="grow"></span><button class="btn ghost" type="button" id="select-all" data-action="art_save_selection">Select all</button><button class="btn ghost" type="button" id="clear" data-action="art_save_selection">Clear</button></div>
${renderStride(take.frames.length)}
${renderWindow(take.frames.length, take.sourceFps)}
<div class="rail-h section">Play order &mdash; drag, nudge, hold or remove</div>
<div class="strip seq" id="seq"></div>
${renderEvents([], take.frames.length)}
</div>
</div>`;
}

// The frame stage's view: zoom, the background behind transparent pixels, onion skin (the previous
// frame under the focused one). These are the studio_set_view controls; the view is studio state.
export function renderViewControls() {
  const opts = (vals, label) => vals.map((v) => `<option value="${v}">${label(v)}</option>`).join("");
  return `<div class="readout view-ctl" id="view-ctl" data-action="studio_set_view"><label for="view-zoom">Zoom</label><select class="text-in" id="view-zoom" data-action="studio_set_view">${opts([1, 2, 4], (z) => `${z}&times;`)}</select><label for="view-bg">Background</label><select class="text-in" id="view-bg" data-action="studio_set_view">${opts(["checker", "dark", "light"], (b) => b)}</select><label class="view-onion"><input type="checkbox" id="view-onion" data-action="studio_set_view"> Onion skin</label></div>`;
}

// The take's source clip, above the frame strip. The video carries no src in the markup: like every
// image the page shows, the clip is fetched WITH the session token (a bare <video src> cannot send a
// header) and played from an object URL, wired in picker-page.js. Nothing renders when the take has
// no servable clip (frame-folder imports, or a .mov/.mkv source). The player is the shared clip
// viewer (clip-viewer.js): aspect kept, height resizable and remembered.
export function renderClipPlayer(take) {
  if (!take.clipUrl) return "";
  const viewer = renderClipViewer({ kind: "take", videoId: "clip-video", emptyId: "clip-empty", clip: take.clipUrl });
  return `<details class="fold" id="clip-fold" open><summary>Source clip</summary><div class="fold-body">
${viewer}
</div></details>`;
}

// The background-key panel: eyedrop a pixel off the RAW frame, set a tolerance, clean the solid
// background to transparent. The RAW frame is drawn to a canvas so a click can sample it; the
// cleaned result shows over the same checkerboard as the matte preview. Class names only — the
// swatch colour is set from the sampled pixel at runtime, never as an inline style attribute.
export function renderCleanControls() {
  return `<details class="fold" id="clean-fold"><summary>Background key<span class="hint-sm" id="clean-hint">click the frame background, set tolerance, clean</span></summary><div class="fold-body">
<div class="stage mid checker"><canvas id="clean-canvas"></canvas></div>
<div class="readout"><span>key</span><span class="swatch" id="clean-swatch"></span><code id="clean-rgb">none</code><span class="grow"></span><button class="btn primary" type="button" id="clean-run" data-action="art_reclean" disabled>Clean background</button></div>
<div class="rng-row"><label for="clean-tol">Tolerance</label><input class="rng" id="clean-tol" type="range" data-action="art_reclean" min="0" max="100" value="12"><span class="v" id="clean-tol-v">12%</span></div>
<div class="rng-row"><label for="clean-maxdim">Max size</label><input class="num-in" id="clean-maxdim" type="number" data-action="art_reclean" inputmode="numeric" min="16" max="1024" value="260"><span class="v">px</span></div>
<div class="readout"><span id="clean-state"></span></div>
<div class="stage mid checker"><img id="clean-result" alt="cleaned frame" hidden></div>
</div></details>`;
}

// Seed the play order by a fixed step: Start (a 1-based frame number) and Skip (0 = every frame,
// 1 = every other). Its own row so the bulk-set reads apart from the per-frame Select all / Clear.
export function renderStride(frameCount) {
  const max = count(frameCount);
  return `<div class="readout stride"><span class="stride-lbl">Stride</span><label class="stride-fld" for="stride-start">Start<input class="stride-in" id="stride-start" type="number" data-action="art_save_selection" inputmode="numeric" min="1" max="${max}" value="1"></label><label class="stride-fld" for="stride-skip">Skip<input class="stride-in" id="stride-skip" type="number" data-action="art_save_selection" inputmode="numeric" min="0" value="0"></label><span class="grow"></span><button class="btn ghost" type="button" id="stride-select" data-action="art_save_selection">Select stride</button></div>`;
}

const ORDINAL = { 2: "2nd", 3: "3rd", 4: "4th" };
// The loop window and the fps cadence — the two order generators that share `selectWindow`. The
// loop-in / loop-out SLIDERS choose which frames the order is built from (step 1); the cadence
// buttons thin that window to every Nth frame and, since N is measured against the take's source
// rate, retime playback so the clip stays true-speed. Both write the sheet's `stride` (the step).
export function renderWindow(frameCount, sourceFps) {
  const max = count(frameCount);
  const btns = [2, 3, 4]
    .map((n) => {
      const eff = sourceFps ? ` &middot; ${Math.max(FPS_MIN, Math.round(sourceFps / n))} fps` : "";
      return `<button class="btn ghost" type="button" data-cadence="${n}" data-action="art_save_selection">every ${ORDINAL[n]}${eff}</button>`;
    })
    .join("");
  return `<div class="rng-row"><label for="loop-in">Loop in</label><input class="rng" id="loop-in" type="range" data-action="art_save_selection" min="1" max="${max}" value="1"><span class="v" id="v-loop-in">1</span></div>
<div class="rng-row"><label for="loop-out">Loop out</label><input class="rng" id="loop-out" type="range" data-action="art_save_selection" min="1" max="${max}" value="${max}"><span class="v" id="v-loop-out">${max}</span></div>
<div class="readout cadence"><span class="stride-lbl">Cadence</span>${btns}</div>`;
}

// One <li> per event, name + 1-based position + a remove button; the position input is 1-based too
// (the controller subtracts 1 for the 0-based `pos` the state stores). Split from renderEvents so the
// controller can repaint just the list as the order and events change without wiping the add fields.
export function renderEventItems(events = []) {
  if (!events.length)
    return '<li class="empty">No events yet &mdash; name a moment and bind it to a position.</li>';
  return events
    .map(
      (e, i) =>
        `<li class="event-row" data-ev="${i}"><b>${esc(e.name)}</b> <span class="at">@ ${count(e.pos + 1)}</span> <button class="btn ghost" type="button" data-ev-remove="${i}" data-action="art_save_selection" aria-label="remove event">&times;</button></li>`,
    )
    .join("");
}

export function renderEvents(events = [], orderLen = 0) {
  const maxPos = count(Math.max(1, orderLen));
  return `<div class="rail-h section">Events &mdash; name a moment, bind it to a position</div>
<ul class="events" id="events-list">${renderEventItems(events)}</ul>
<div class="readout events-add"><input class="text-in" id="event-name" type="text" data-action="art_save_selection" placeholder="event name" maxlength="64"><label class="stride-fld" for="event-pos">Position<input class="stride-in" id="event-pos" type="number" data-action="art_save_selection" inputmode="numeric" min="1" max="${maxPos}" value="1"></label><button class="btn ghost" type="button" id="event-add" data-action="art_save_selection" disabled>Add event</button></div>`;
}

export function renderStrip({ frames, order = [], focus }) {
  return frames
    .map((f) => {
      const pos = order.indexOf(f.index);
      const cls = `cell${pos >= 0 ? " pick" : ""}${f.index === focus ? " mark" : ""}`;
      return `<button class="${cls}" data-index="${count(f.index)}" type="button" data-action="art_save_selection" title="frame ${count(f.index)}"><i class="pos">${pos >= 0 ? pos + 1 : ""}</i><img alt="" data-src="${esc(f.url)}"><b>${count(f.index)}</b></button>`;
    })
    .join("");
}

export function renderStageActions() {
  return `<div class="rail-h section">Matte review &mdash; worst frames first</div>
<div id="matte-report"><p class="empty">Loading the matte review&hellip;</p></div>
<div class="readout"><label for="matte-verdict">Verdict</label><select class="text-in" id="matte-verdict" data-action="art_approve_clean"><option value="keyed-accepted">keyed &mdash; accepted</option><option value="keyed-adjusted">keyed &mdash; adjusted</option><option value="opaque">opaque (no keying)</option></select><button class="btn ghost" type="button" id="approve-clean" data-action="art_approve_clean">Approve</button><span id="matte-state"></span></div>
<button class="btn ghost btn-xl" type="button" id="build-sheet" data-action="art_build_sheet" disabled>Build sprite sheet</button>
<details class="fold" id="sheet-fold"><summary>Sheet<span class="hint-sm" id="sheet-sum">not built</span></summary><div class="fold-body"><div class="stage mid checker"><img id="sheet-img" alt="sprite sheet" hidden></div><pre class="sheet-json" id="sheet-json"></pre></div></details>
<div id="export-slot"></div>`;
}

// The matte state chip: the recorded verdict and when it was approved, or "not approved". The verdict
// reads back so the owner sees whether a take was accepted keyed, adjusted, or exported opaque.
export function renderMatteState(review) {
  if (!review) return '<span class="amber">not approved</span>';
  return `<span>${esc(review.verdict)} &middot; approved ${esc(String(review.approvedAt).slice(11, 19))}</span>`;
}

// The review readout: the frames the owner should look at FIRST (highest matte risk), each a button
// that JUMPS to that frame in the focus stage so the owner can drop a bad one from the play order — the
// picker's existing exclusion path. Plus every tracked component that vanished mid-clip, shown as an
// informational flag pointing at the frames to check; there is no "re-include" control, because the
// clean path does not re-materialise a dropped component (deferred §5.10.4) and a button must not claim
// an effect it lacks. Class names only; the checker preview is the existing per-frame stage.
export function renderMatteReport(report) {
  if (!report || !report.frameCount) return '<p class="empty">No clean frames to review yet.</p>';
  const worst = report.worstFirst
    .slice(0, 8)
    .map((i) => {
      const s = report.perFrame[i];
      const risky = s && s.score >= 0.3 ? " bad" : "";
      return `<button class="cell ws-frame${risky}" type="button" data-review-frame="${count(i + 1)}" data-local="focus" title="frame ${count(i + 1)}, risk ${(s ? s.score : 0).toFixed(2)} — click to focus, then drop it if bad"><b>${count(i + 1)}</b></button>`;
    })
    .join("");
  const flags = report.disappearances.length
    ? report.disappearances
        .map(
          (d) =>
            `<li class="event-row"><b>component ${count(d.trackId)}</b> <span class="at">vanished at frame ${count(d.goneAt + 1)} — review these frames and drop them if the matte failed</span></li>`,
        )
        .join("")
    : '<li class="empty">No component disappeared &mdash; the matte is temporally stable.</li>';
  return `<div class="readout"><span>${count(report.frameCount)} frames</span><span class="grow"></span><span>${count(report.disappearances.length)} disappearance${report.disappearances.length === 1 ? "" : "s"}</span></div>
<div class="strip frames">${worst}</div>
<ul class="events">${flags}</ul>`;
}

export function renderSheetSummary(meta) {
  return [
    `${meta.frames.length} cells`,
    `${meta.order.length} in order`,
    `${meta.columns}×${meta.rows}`,
    `${meta.sheetWidth}×${meta.sheetHeight} px`,
    `padding ${meta.texture.padding}`,
    `extrude ${meta.texture.extrude}`,
    `${meta.fps} fps`,
    meta.loop ? "loop" : "once",
    `pivot ${meta.pivot.x}, ${meta.pivot.y}`,
  ].join(" · ");
}

export const renderSheetJson = (meta) => esc(JSON.stringify(meta, null, 2));

// The engine selector plus a relative subpath UNDER the chosen root (blank keeps each engine's
// default — Godot art/sprites/<c>, Unity Assets/Art/Anim/<c>; a Phaser export needs the prototype
// path here). The server validates and contains it — the field never carries an absolute/escaping path.
export const renderExportSlot = () =>
  '<div class="readout"><label for="export-engine">Engine</label><select class="text-in" id="export-engine" data-action="art_export"><option value="godot">Godot</option><option value="unity">Unity</option><option value="phaser">Phaser</option></select></div><div class="readout"><label for="export-dest">Folder</label><input class="text-in" id="export-dest" type="text" data-action="art_export" placeholder="default (Phaser: prototype path)"></div><button class="btn primary btn-xl" type="button" id="export-godot" data-action="art_export" disabled>Export</button><div id="export-result"></div>';

// Godot returns a res:// resource + per-node offset (its rich message, unchanged). Unity and Phaser
// return a placed directory + a next step; both list every animation with its frame/fps/loop facts.
export function renderExportResult(r) {
  if (!r.ok) return `<div class="callout-bad">${esc(r.error)}</div>`;
  if (r.resPath) {
    const anims = r.animations
      .map((a) => `${esc(a.name)}: ${count(a.frames)} frames, ${count(a.fps)} fps, ${a.loop ? "loop" : "once"}, offset (${Number(a.offset.x)}, ${Number(a.offset.y)})`)
      .join("; ");
    return `<div class="notice">Exported <code>${esc(r.resPath)}</code>. Assign it to an <code>AnimatedSprite2D</code>'s <code>sprite_frames</code>, set its <code>offset</code>, and play the animation by name. ${anims}.</div>`;
  }
  const anims = r.animations
    .map((a) => `${esc(a.name)}: ${count(a.frames)} frames, ${count(a.fps)} fps, ${a.loop ? "loop" : "once"}`)
    .join("; ");
  const next = r.menuItem
    ? `In Unity, run the menu <code>${esc(r.menuItem)}</code> to slice and build.`
    : "Load each atlas and the anims JSON in your Phaser scene.";
  return `<div class="notice">Exported ${count(r.files.length)} files to <code>${esc(r.dir)}</code>. ${next} ${anims}.</div>`;
}

export function renderSequence({ frames, order, focus }) {
  if (order.length === 0) return '<p class="empty">Picked frames play in this order.</p>';
  return order
    .map((n, pos) => {
      const mark = n === focus ? " mark" : "";
      const tools = `<span class="tools"><button type="button" data-move="-1" data-action="art_save_selection" aria-label="earlier">&lsaquo;</button><button type="button" data-hold data-action="art_save_selection" aria-label="hold">+</button><button type="button" data-remove data-action="art_save_selection" aria-label="remove">&times;</button><button type="button" data-move="1" data-action="art_save_selection" aria-label="later">&rsaquo;</button></span>`;
      return `<div class="cell pick${mark}" data-pos="${pos}" draggable="true" title="frame ${count(n)}, position ${pos + 1}"><i class="pos">${pos + 1}</i><img alt="" data-src="${esc(frames[n - 1]?.url)}"><b>${count(n)}</b>${tools}</div>`;
    })
    .join("");
}
