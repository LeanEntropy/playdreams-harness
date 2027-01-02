// The sprite workspace (?sprite=<art/sprites/<id>/<id>.sprite.json>, plan 2026-11-20 §6.5): one
// sprite record, loaded into the studio store so its states can be edited. Name and kind; every
// source's prompt, negative prompt, model, service, seed and cost; the sheet as it is now; per state
// its source clip (the shared clip viewer) with the in/out marks, the frame strip with durations,
// loop, direction, events and pivot; Save (to the tab's edit target) and Export. Render functions
// are PURE; record text is project-written, so every value is escaped.
import { mountClipViewer, renderClipViewer } from "./clip-viewer.js";
import { apiFetch, editTargetHeaders, EDIT_TARGET_HEADER, esc, hydrateImages, mediaBlobUrl, pageHead } from "./ss-common.js";

const sec = (v) => (Number.isFinite(Number(v)) ? `${Number(v).toFixed(3)} s` : "?");
const usd = (v) => (Number.isFinite(Number(v)) ? `$${Number(v).toFixed(2)}` : "unknown");
const row = (k, v) => (v === null || v === undefined || v === "" ? "" : `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`);

/** One source clip's facts and generation (prompts, model, service, seed, cost). */
export function renderSource(id, s) {
  const g = s.generation;
  const basis = g?.basis === "sidecar" ? ` <span class="badge warn">recorded beside the file (not verified)</span>` : "";
  const facts = [row("path", s.path), row("codec", s.codec), row("size", s.width ? `${s.width}x${s.height}` : ""), row("duration", s.durationSec ? sec(s.durationSec) : ""), row("fps", s.fps)].join("");
  const gen = g
    ? [row("model", g.model), row("service", g.service ?? g.provider), row("prompt", g.prompt?.user ?? g.prompt?.sent), row("negative prompt", g.negativePrompt), row("seed", g.seed), row("cost", usd(g.costUsd))].join("")
    : `<dt>generation</dt><dd>not recorded</dd>`;
  const local = s.local ? `<p class="hint-sm">Kept on this machine only (above the commit cap).</p>` : "";
  return `<div class="sv-source" data-source="${esc(id)}"><h4>Source ${esc(id)}${basis}</h4><dl class="sv-facts">${facts}${gen}</dl>${local}</div>`;
}

function renderStateClip(state, i, media, sources, missingSources) {
  const src = state.source;
  if (!src) return `<p class="hint-sm">No source clip: frames only.</p>`;
  const marks = `<p class="sv-marks readout">in ${esc(sec(src.inSec))} &middot; out ${esc(sec(src.outSec))} &middot; sampled ${esc(src.sampledFps)} fps</p>`;
  const entry = sources[src.ref] ?? {};
  if (!media?.clipUrl || missingSources.includes(src.ref))
    return `${marks}<p class="amber sv-noclip">Source clip not available on this machine (${esc(entry.path ?? src.ref)}). Frames, timing and export still work.</p>`;
  const viewer = renderClipViewer({ kind: "sprite", videoId: `sv-clip-${i}`, emptyId: `sv-clip-empty-${i}`, clip: media.clipUrl, width: entry.width, height: entry.height, tag: entry.path ?? "clip" });
  return `${viewer}${marks}`;
}

function renderFrames(state, frameUrls) {
  return state.frames
    .map((e, pos) => `<figure class="sv-frame" data-pos="${pos}"><div class="art checker"><img alt="frame ${pos + 1}" data-src="${esc(frameUrls[e.frame] ?? "")}"></div><figcaption><b>${pos + 1}</b> ${esc(e.durationMs)} ms</figcaption></figure>`)
    .join("");
}

/** After a re-sample: the selected frames whose time has no frame at the new rate, each named. */
export function renderUnmapped(unmapped = [], lostEvents = []) {
  if (!unmapped.length && !lostEvents.length) return `<p class="hint-sm">Re-sampled: every selected frame still maps.</p>`;
  const frames = unmapped.map((u) => `frame ${Number(u.frame)} at ${u.timeSec === null ? "?" : `${Number(u.timeSec).toFixed(3)} s`}`).join(", ");
  const events = lostEvents.length ? ` Events on them: ${lostEvents.map((e) => esc(e.name)).join(", ")}.` : "";
  return `<p class="amber sv-unmapped">${unmapped.length} selected frame(s) no longer map at the new rate: ${frames}.${events}</p>`;
}

/** One state: clip with in/out, frame strip with durations, loop / direction / events / pivot. */
export function renderState(view, state, i) {
  const media = view.media?.states?.[i] ?? {};
  const events = state.events.length ? state.events.map((e) => `${esc(e.name)} @ ${Number(e.pos) + 1}`).join(", ") : "none";
  const pivot = state.pivot ? `${Number(state.pivot.x).toFixed(2)}, ${Number(state.pivot.y).toFixed(2)}` : "sprite pivot";
  const loop = state.loop ? "loops" : `plays ${state.repeat ? `${Number(state.repeat) + 1}x` : "once"}`;
  const key = media.takeId ? `${view.characterId}/${media.actionId}/${media.takeId}` : "";
  const edit = key ? `<a class="btn" href="?take=${esc(key)}" data-action="studio_select" data-take="${esc(key)}">Edit frames</a>` : "";
  const total = state.frames.reduce((a, e) => a + Number(e.durationMs), 0);
  const resample =
    state.source && media.takeId && media.clipUrl
      ? `<span class="sv-rs readout"><label for="sv-rs-fps-${i}">Re-sample at</label><input class="num-in" type="number" min="1" max="60" data-action="studio_sprite_resample" id="sv-rs-fps-${i}" value="${esc(Math.round(Number(state.source.sampledFps)) || "")}"><span>fps</span><button class="btn" type="button" data-rs="${i}" data-action="studio_sprite_resample">Re-sample</button></span>`
      : "";
  return `<section class="sv-state${state.name === view.state ? " sel" : ""}" data-state="${esc(state.name)}"><div class="sv-state-head"><h3>${esc(state.name)}</h3><span class="readout">${state.frames.length} frames &middot; ${esc(state.fps)} fps &middot; ${total} ms &middot; ${loop} &middot; ${esc(state.direction)}</span>${edit}${resample}</div>
${renderStateClip(state, i, media, view.doc.sources, view.missingSources ?? [])}
<div class="strip frames sv-strip">${renderFrames(state, view.media?.frames ?? {})}</div>
<p class="hint-sm">Events: ${events} &middot; Pivot: ${esc(pivot)}</p><div class="sv-state-x" id="sv-state-x-${i}"></div></section>`;
}

function notices(view) {
  const out = [];
  if (view.changed && view.role === "adopted" && view.fromId)
    out.push(`<div class="sv-note amber" id="sv-changed">The sheet changed since it was adopted. <button class="btn" type="button" id="sv-readopt" data-action="studio_sprite_adopt">Re-adopt into this sprite</button></div>`);
  if (view.storeDiffers)
    out.push(`<div class="sv-note amber" id="sv-differs">The Studio holds edits that are not in the saved record. <button class="btn" type="button" id="sv-reload" data-action="studio_sprite_open">Reload from the record</button></div>`);
  if (view.missing?.length) out.push(`<div class="callout-bad">${view.missing.length} frame(s) of the record are missing on this machine.</div>`);
  return out.join("");
}

/** The whole workspace for one GET sprite answer. */
export function renderSpriteView(view) {
  const { doc } = view;
  const sources = Object.entries(doc.sources).map(([id, s]) => renderSource(id, s)).join("") || `<p class="hint-sm">No source clips recorded.</p>`;
  const sheet = view.media?.sheet ? `<div class="art checker sv-sheet"><img alt="the current sheet" data-src="${esc(view.media.sheet)}"></div>` : `<p class="hint-sm">No sheet exported yet.</p>`;
  const head = pageHead(doc.displayName || doc.id, `${esc(doc.kind)} &middot; ${esc(view.jsonRel)} &middot; rev ${Number(doc.rev)} &middot; total cost ${esc(usd(doc.cost?.totalUsd))}`);
  const engines = ["godot", "phaser", "unity"].map((e) => `<option value="${e}">${e}</option>`).join("");
  const actions = `<div class="sv-actions readout"><button class="btn primary" type="button" id="sv-save" data-action="studio_sprite_save">Save</button><label>Export<select class="text-in" id="sv-engine" data-action="studio_sprite_export">${engines}</select></label><button class="btn" type="button" id="sv-export" data-action="studio_sprite_export">Export</button><a class="btn" href="?" data-local="back">All sprites</a><span id="sv-state-msg"></span></div>`;
  return `<div class="sprite-view" data-sprite="${esc(doc.id)}">${head}${notices(view)}${actions}
<details class="fold" open><summary>Sources</summary><div class="fold-body">${sources}</div></details>
<details class="fold" open><summary>Sheet</summary><div class="fold-body">${sheet}</div></details>
<div id="sv-states">${doc.states.map((s, i) => renderState(view, s, i)).join("")}</div><div id="sv-extra"></div></div>`;
}

const checkoutQuery = () => {
  const id = editTargetHeaders()[EDIT_TARGET_HEADER];
  return id ? `&checkout=${encodeURIComponent(id)}` : "";
};

/** GET sprite for a record path (or art id), loaded into the store. */
export const fetchSprite = (path, { reload = false } = {}) =>
  apiFetch(`sprite?path=${encodeURIComponent(path)}${checkoutQuery()}${reload ? "&reload=1" : ""}`);

function wireClips(root) {
  for (const video of root.querySelectorAll("video[data-clip]")) {
    mountClipViewer(video.closest(".clip-viewer"));
    const url = video.getAttribute("data-clip");
    video.removeAttribute("data-clip");
    const empty = root.querySelector(`#${video.id.replace("sv-clip-", "sv-clip-empty-")}`);
    mediaBlobUrl(url).then(
      (u) => {
        video.src = u;
        if (empty) empty.hidden = true;
      },
      () => {
        if (empty) empty.textContent = "The source clip failed to load.";
      },
    );
  }
}

/** Build each state's sheet, then export the character with the chosen engine (page-keyed). */
async function exportAll(view, engine) {
  let last = null;
  for (const st of view.media.states) {
    if (!st.actionId) continue;
    const r = await apiFetch(`sheet/${view.characterId}/${st.actionId}`, { method: "POST", body: {}, ifMatch: st.rev });
    last = { actionId: st.actionId, rev: Number.isInteger(r.rev) ? r.rev : st.rev };
  }
  if (!last) throw new Error("no state has frames to export");
  return apiFetch(`export/${view.characterId}/${last.actionId}`, { method: "POST", body: { engine }, ifMatch: last.rev, keyed: true });
}

/** Hooks later tasks add (add state from clip, re-sample): (root, view, repaint, { reopen }) => void. */
export const SPRITE_EXTENSIONS = [];

/** Open the workspace into `root`. */
export async function openSpriteView(root, path, opts = {}) {
  const view = { ...(await fetchSprite(path, opts)), fromId: opts.fromId ?? null };
  const reopen = (o) => fetchSprite(path, o);
  // Every repaint lands on the one view object, so the handlers below always see the latest record.
  const repaint = (v) => {
    Object.assign(view, v);
    root.innerHTML = renderSpriteView(view);
    hydrateImages(root);
    wireClips(root);
    for (const ext of SPRITE_EXTENSIONS) ext(root, view, repaint, { reopen });
  };
  repaint(view);
  root.onclick = async (e) => {
    const say = (t) => {
      const msg = root.querySelector("#sv-state-msg");
      if (msg) msg.textContent = t;
    };
    try {
      if (e.target.id === "sv-save") {
        const r = await apiFetch("sprite/save", { method: "POST", body: { characterId: view.characterId }, ifMatch: view.doc.rev || undefined });
        repaint(await reopen());
        return say(r.changed ? `Saved ${r.path} (rev ${r.rev}).` : "Nothing changed: no file written.");
      }
      if (e.target.id === "sv-reload") return repaint(await reopen({ reload: true }));
      if (e.target.id === "sv-export") {
        const r = await exportAll(view, root.querySelector("#sv-engine").value);
        return say(`Exported ${r.files?.length ?? 0} file(s).`);
      }
      if (e.target.id === "sv-readopt") {
        history.pushState(null, "", `?adopt=${encodeURIComponent(view.fromId)}`);
        return window.dispatchEvent(new PopStateEvent("popstate"));
      }
    } catch (err) {
      say(err.message);
    }
  };
  return view;
}
