// Pure markup for the unified gallery's versions (plan 2026-11-18 §13). No DOM, so node:test
// imports it directly. Labels come from the server (a task description, the latest commit
// subject) or are generic ("Main project", "Working copy"); never from a branch name. Branch,
// folder and commit are rendered ONLY inside the closed technical-details block.
// Images carry data-vslot; the page (gallery-versions.js) fetches each slot's (sha256, rev) media
// with the session token and swaps in an object URL.
import { modelDrawerMedia } from "./gallery-model.js";
import { POSTER_PX, videoPlayer } from "./gallery-video.js";
import { esc } from "./ss-common.js";

const API = "/api/art-studio/gallery";
const enc = encodeURIComponent;
export const TILE_PX = 96;
export const PATH_ID_RE = /^p-[0-9a-f]{24}$/;

export const previewUrl = (pathId, sha, rev, size) =>
  `${API}/preview/${enc(pathId)}/${enc(sha)}?s=${size}&r=${enc(rev)}`;
export const versionUrl = (pathId, sha) => `${API}/version/${enc(pathId)}/${enc(sha)}`;
/** A branch-only version (no file on disk) previews its git object (G7). */
export const branchPreviewUrl = (pathId, gitId, size) =>
  `${API}/branch-preview/${enc(pathId)}/${enc(gitId)}?s=${size}`;
/** A version's id on the page: its sha256, or `git:<id>` for a branch-only version. */
export const versionId = (v) => v?.sha256 ?? (v?.gitId ? `git:${v.gitId}` : "");
export const MAIN_PX = 1024;
/** The media cache key: (sha256, rev) plus the pixel size; never sha256 alone. */
export const mediaKey = (sha, rev, size) => `${sha}:${rev}:${size ?? "full"}`;

export function ago(ms) {
  const m = Math.max(0, Math.round(Number(ms) / 60000));
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

/** A version's name on screen. */
export function versionLabel(v, now = Date.now()) {
  if (v?.kind === "current") return "Main project";
  if (v?.labelSource === "task" && v.label) return v.label;
  if (v?.labelSource === "commit" && v.label) return `Latest change: ${v.label}`;
  return Number.isFinite(v?.mtimeMs) ? `Working copy · changed ${ago(now - v.mtimeMs)}` : "Working copy";
}

const copyLabel = (c) =>
  c?.labelSource === "task" && c.label ? c.label : c?.labelSource === "commit" && c.label ? `the copy with "${c.label}"` : "a working copy";
const tail = (p) => String(p ?? "").split("/").filter(Boolean).pop() ?? "";
const isClip = (p) => /\.(mp4|mov|webm)$/i.test(String(p ?? ""));
export const isModel = (p) => /\.glb$/i.test(String(p ?? ""));
// A clip or a model is never fetched whole into an <img>: its slots show posters / thumbnails.
const isVideo = (p) => isClip(p) || isModel(p);
const byDefault = (asset) => asset.versions.find((v) => v.sha256 === asset.default) ?? asset.versions[0];
const selectedOf = (asset, st) => asset.versions.find((v) => versionId(v) === st?.selected) ?? byDefault(asset);
const row = (k, v) => `<dt>${k}</dt><dd>${v}</dd>`;
const dimText = (v) =>
  [v.w && v.h ? `${v.w}&times;${v.h}` : "", Number.isFinite(v.bytes) ? `${Math.max(1, Math.round(v.bytes / 1024))} KB` : ""]
    .filter(Boolean)
    .join(" &middot; ") || `<span class="dim">unknown</span>`;

function notes(asset) {
  const out = [];
  const del = Array.isArray(asset.deletedIn) ? asset.deletedIn : [];
  if (del.length === 1) out.push(`Deleted in ${esc(copyLabel(del[0]))}`);
  else if (del.length > 1) out.push(`Deleted in ${del.length} working copies`);
  for (const m of asset.moved?.to ?? []) out.push(`Moved to <code>${esc(m.path)}</code>`);
  for (const m of asset.moved?.from ?? []) out.push(`Moved from <code>${esc(m.path ?? m)}</code>`);
  return out.map((t) => `<p class="g-vnote">${t}</p>`).join("");
}

function provenance(v) {
  const r = v.record;
  const state = v.kind === "current" ? "in the project" : v.committed ? "committed in a working copy" : "uncommitted work";
  const rec = r
    ? `${row("Created", esc(r.createdAt ?? "unknown"))}${row("Actor", esc(r.actor ?? "unknown"))}${row("Origin", esc(r.origin ?? "unknown"))}${row("Model", esc(r.model ?? "—"))}`
    : row("Origin", `<span class="dim">no provenance recorded</span>`);
  return `<dl class="g-dl g-vprov">${row("Version", esc(state))}${row("Size", dimText(v))}${rec}</dl>`;
}

function compareBlock(asset, sel, now) {
  const fig = (v, slot) =>
    `<figure class="g-cmp"><div class="g-preview checker"><img alt="" data-vslot="${slot}"></div><figcaption class="g-sub">${esc(versionLabel(v, now))}</figcaption></figure>`;
  return `<div class="g-compare">${fig(byDefault(asset), "cmp-a")}${fig(sel, "cmp-b")}</div>`;
}

function techDetails(asset, now) {
  const line = (d) =>
    `<li><span>branch</span> <code>${esc(d.branch ?? "(detached)")}</code> <span>folder</span> <code>${esc(d.folder)}</code> <span>commit</span> <code>${esc(String(d.head ?? "").slice(0, 7) || "—")}</code></li>`;
  const per = asset.versions
    .map((v) => `<div class="g-sub">${esc(versionLabel(v, now))}</div><ul>${(v.detail ?? []).map(line).join("")}</ul>`)
    .join("");
  const del = (asset.deletedIn ?? []).map((c) => `<div class="g-sub">deleted</div><ul>${line(c.detail ?? {})}</ul>`).join("");
  return `<details class="g-tech"><summary>Technical details</summary>${per}${del}</details>`;
}

/**
 * The drawer's Versions section, or "" when the asset has one version and nothing deleted or
 * moved. `st` = { selected, compare }. `opts.versionAction(v)` returns per-version action markup
 * (the slot "Import to <target>" fills); none by default.
 */
export function renderVersions(asset, st = {}, now = Date.now(), opts = {}) {
  if (!asset || !Array.isArray(asset.versions) || !asset.versions.length) return "";
  const multi = asset.versions.length > 1;
  const note = notes(asset);
  if (!multi && !note) return "";
  const sel = selectedOf(asset, st);
  const other = versionId(sel) !== versionId(byDefault(asset));
  const tiles = multi
    ? asset.versions
        .map((v) => {
          const id = versionId(v);
          const on = id === versionId(sel);
          const shared = v.copies > 1 ? `<span class="g-sub">in ${Number(v.copies)} working copies</span>` : "";
          const act = v.branchOnly ? "" : (opts.versionAction?.(v) ?? ""); // nothing to import or edit
          return `<div class="g-vrow"><button type="button" class="g-vtile${on ? " on" : ""}" data-version="${esc(id)}" data-local="version" aria-pressed="${on}"><span class="g-vthumb checker"><img alt="" data-vslot="t:${esc(id)}"></span><span class="g-vtext"><span class="g-vlab">${esc(versionLabel(v, now))}</span>${shared}</span></button><span class="g-vact" data-vact="${esc(id)}">${act}</span></div>`;
        })
        .join("")
    : "";
  const compare = other
    ? `<button class="btn ghost g-vcmp" type="button" data-vcompare data-local="compare" aria-pressed="${Boolean(st.compare)}">Compare</button>`
    : "";
  const body = multi ? `<div class="g-vlist">${tiles}</div>${compare}${other && st.compare ? compareBlock(asset, sel, now) : ""}${other || st.standalone ? provenance(sel) : ""}` : "";
  return `<section class="g-versions"><h3 class="g-h">Versions</h3>${note}${body}${techDetails(asset, now)}</section>`;
}

/** The drawer for an asset with no registry record (only in a working copy): no record actions. */
export function renderAssetDetail(asset) {
  const a = asset ?? {};
  const d = Array.isArray(a.versions) && a.versions.length ? byDefault(a) : null;
  if (isModel(a.path) && !d?.branchOnly) return assetShell(a, modelDrawerMedia({ pathId: a.pathId, sha256: d?.sha256, rev: d?.rev }));
  if (isModel(a.path)) return assetShell(a, `<div class="g-preview g-changed"><span>On a branch only: check it out to view it in 3D</span></div>`);
  if (isClip(a.path) && !d?.branchOnly) return assetShell(a, videoPlayer({ pathId: a.pathId, sha256: d?.sha256, rev: d?.rev }));
  return assetShell(a, `<div class="g-preview checker"><img alt="" data-vslot="main"></div>`);
}

function assetShell(a, preview) {
  return `<div class="g-detail">
<div class="g-dhead"><b class="g-nm">${esc(tail(a.path))}</b><button class="icon-btn" type="button" id="g-close" aria-label="close" data-local="close">&times;</button></div>
${preview}
<dl class="g-dl">${row("Path", `<code>${esc(a.path)}</code>`)}${row("Origin", "unknown (only in a working copy)")}</dl>
<div class="g-vhost"></div>
</div>`;
}

/** The media an open viewer shows: [{ slot, key, url }]. */
export function mediaList(asset, st = {}) {
  if (!asset?.versions?.length) return [];
  const out = [];
  const sel = selectedOf(asset, st);
  // A clip plays in the streaming player (gallery-video.js): no whole-file main slot, posters to compare.
  const video = isVideo(asset.path);
  const branch = (slot, v, size) => ({ slot, key: mediaKey(`git-${v.gitId}`, "branch", size), url: branchPreviewUrl(asset.pathId, v.gitId, size) });
  const plain = video
    ? (slot, v) => ({ slot, key: mediaKey(v.sha256, v.rev, POSTER_PX), url: previewUrl(asset.pathId, v.sha256, v.rev, POSTER_PX) })
    : (slot, v) => ({ slot, key: mediaKey(v.sha256, v.rev), url: versionUrl(asset.pathId, v.sha256) });
  const full = (slot, v) => (v.branchOnly ? branch(slot, v, video ? POSTER_PX : MAIN_PX) : plain(slot, v));
  if (asset.versions.length > 1)
    for (const v of asset.versions)
      out.push(v.branchOnly ? branch(`t:${versionId(v)}`, v, TILE_PX) : { slot: `t:${v.sha256}`, key: mediaKey(v.sha256, v.rev, TILE_PX), url: previewUrl(asset.pathId, v.sha256, v.rev, TILE_PX) });
  if ((!video || sel.branchOnly) && (st.standalone || st.touched)) out.push(full("main", sel));
  if (st.compare && versionId(sel) !== versionId(byDefault(asset))) out.push(full("cmp-a", byDefault(asset)), full("cmp-b", sel));
  return out;
}
