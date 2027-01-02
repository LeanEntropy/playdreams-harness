// Video in the Gallery (plan 2026-11-20 §5, §6.7, §8, §11, G6). The card shows a poster (the
// preview route answers one for a video) and the duration; the drawer plays the clip in the shared
// clip viewer on a short-lived TICKET URL, so seeking streams by Range and the session token never
// sits in a URL. Nothing plays on hover: a click opens the drawer, where the viewer has controls.
// Markup is pure (node:test imports this file); every interpolated value is escaped, and sidecar
// provenance is shown as untrusted text "recorded beside the file (not verified)".
import { mountClipViewer, renderClipViewer } from "./clip-viewer.js";
import { apiFetch, esc, mediaBlobUrl } from "./ss-common.js";

const API = "/api/art-studio/gallery";
const enc = encodeURIComponent;
export const POSTER_PX = 512;
const TILE_PX = 256;
const RENEW_MS = 30_000; // a ticket this close to expiry is renewed before playback asks for bytes
const posterUrl = (pathId, sha, rev, size) => `${API}/preview/${enc(pathId)}/${enc(sha)}?s=${size}&r=${enc(rev)}`;

/** "0:05", "1:02:05"; "" when unknown. */
export function durationText(sec) {
  if (typeof sec !== "number" || !Number.isFinite(sec) || sec <= 0) return "";
  const t = Math.max(1, Math.round(sec));
  const [h, m, s] = [Math.floor(t / 3600), Math.floor((t % 3600) / 60), t % 60];
  const pad = (n) => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** A card's media: the neutral video tile, the poster over it when there is one, the duration. */
export function videoTileMedia(it) {
  const none = it?.poster?.none;
  const hint = it?.poster?.hint;
  const title = none === "ffmpeg-missing" ? `No poster: install ffmpeg${hint ? ` (${hint})` : ""}` : "video";
  const img =
    !none && it?.pathId && it.sha256 && it.rev
      ? `<img class="g-vposter" alt="" loading="lazy" data-src="${esc(posterUrl(it.pathId, it.sha256, it.rev, TILE_PX))}" data-key="${esc(it.sha256)}:${esc(it.rev)}:${TILE_PX}">`
      : "";
  const dur = durationText(it?.durationSec);
  return `<span class="g-video" title="${esc(title)}" aria-label="video">&#9654;</span>${img}${dur ? `<span class="g-dur" aria-label="duration ${dur}">${dur}</span>` : ""}`;
}

/** The drawer's player for one version: the shared clip viewer, wired by wireVideo. */
export function videoPlayer({ pathId, sha256, rev, video, poster } = {}) {
  const viewer = renderClipViewer({ kind: "gallery", width: video?.width, height: video?.height, tag: "" });
  const attrs = [
    pathId ? ` data-stream-path="${esc(pathId)}"` : "",
    sha256 ? ` data-stream-sha="${esc(sha256)}"` : "",
    rev && !poster?.none ? ` data-poster-rev="${esc(rev)}"` : "",
    video?.codec || video?.container ? ` data-codec="${esc(video.codec ?? video.container)}"` : "",
  ].join("");
  return `<div class="g-preview g-vplayer"${attrs}>${viewer}<p class="g-vmsg" hidden></p></div>`;
}

const row = (k, v) => `<dt>${k}</dt><dd>${v}</dd>`;
const unknown = `<span class="dim">unknown</span>`;
const val = (v) => (v == null || v === "" ? unknown : esc(v));

function detailsBlock(m) {
  const v = m ?? {};
  const res = v.width && v.height ? `${Number(v.width)}&times;${Number(v.height)}` : unknown;
  const fps = typeof v.fps === "number" ? `${esc(Math.round(v.fps * 100) / 100)} fps` : unknown;
  const audio = v.audio === true ? "audio" : v.audio === false ? "no audio" : unknown;
  return `<h3 class="g-h">Video</h3><dl class="g-dl g-vdl">${row("Container", val(v.container))}${row("Codec", val(v.codec))}${row("Duration", durationText(v.durationSec) || unknown)}${row("Frame rate", fps)}${row("Resolution", res)}${row("Frames", val(v.frameCount))}${row("Audio", audio)}</dl>`;
}

const SIDECAR_ROWS = [
  ["model", "Model"],
  ["service", "Service"],
  ["prompt", "Prompt"],
  ["negativePrompt", "Negative prompt"],
  ["seed", "Seed"],
  ["durationSec", "Duration (s)"],
  ["resolution", "Resolution"],
  ["jobId", "Job"],
  ["requestId", "Request"],
  ["at", "Recorded at"],
];

function sidecarBlock(sidecar) {
  const f = sidecar?.fields;
  if (!f || typeof f !== "object") return "";
  const rows = SIDECAR_ROWS.filter(([k]) => f[k] != null).map(([k, label]) => row(label, esc(f[k])));
  const cost = f.costUsd ?? f.estCostUsd;
  if (typeof cost === "number" && Number.isFinite(cost))
    rows.push(row("Cost", `$${esc(cost.toFixed(2))} ${f.costUsd != null ? "recorded" : "est."}`));
  return `<h3 class="g-h">Recorded beside the file (not verified)</h3><p class="g-sub">from <code>${esc(sidecar.from)}</code></p><dl class="g-dl g-vside">${rows.join("")}</dl>`;
}

/** The drawer's video details and sidecar block, from the item route's `video` and `untrusted`. */
export function renderVideoBlock(meta = {}) {
  return `${detailsBlock(meta.video)}${sidecarBlock(meta.untrusted?.sidecar)}`;
}

/** What to do on a playback error: "refresh" the ticket, or "probe" the URL once for the reason. */
export function videoErrorStep({ code, now, expiresAt, retries = 0 }) {
  if (retries >= 2) return "probe";
  if (now >= expiresAt - 5000) return "refresh";
  return retries === 0 ? "refresh" : "probe";
}

/** The line a failed player shows, from the stream URL's own status. */
export function failureText(status, codec) {
  if (status === 200 || status === 206)
    return `This browser cannot play ${codec || "this format"}; poster and details only`;
  if (status === 409) return "The file changed since it was indexed; reopen it to see the newer version";
  return "The clip could not be loaded; close and reopen it to retry";
}

/**
 * One player's ticket lifecycle over a <video>: load(pathId, sha) fetches a ticket and sets src;
 * an error renews the ticket (resuming where it was, playing only if it was playing); a fresh
 * ticket that still fails probes the URL once and reports the reason through onMessage.
 */
export function createStreamPlayer({ video, fetchTicket, probe, now = Date.now, onMessage = () => {}, codec = "" }) {
  const s = { pathId: "", sha: "", expiresAt: 0, retries: 0, gen: 0, resume: null };
  async function ticket(resume) {
    const mine = s.gen;
    let t;
    try {
      t = await fetchTicket(s.pathId, s.sha);
    } catch (e) {
      if (mine === s.gen) onMessage(failureText(e?.status ?? 0, codec));
      return;
    }
    if (mine !== s.gen) return;
    s.expiresAt = Number(t.expiresAt) || 0;
    s.resume = resume;
    video.src = t.url;
  }
  video.addEventListener("loadedmetadata", () => {
    const r = s.resume;
    s.resume = null;
    if (!r) return;
    if (r.at > 0) video.currentTime = r.at;
    if (r.playing) return video.play?.()?.catch?.(() => {});
  });
  video.addEventListener("playing", () => {
    s.retries = 0;
  });
  video.addEventListener("play", () => {
    if (s.expiresAt && now() >= s.expiresAt - RENEW_MS) return ticket({ at: video.currentTime, playing: true });
  });
  video.addEventListener("error", async () => {
    if (!video.src || !s.sha) return;
    const step = videoErrorStep({ code: video.error?.code, now: now(), expiresAt: s.expiresAt, retries: s.retries });
    s.retries += 1;
    if (step === "refresh") return ticket({ at: video.currentTime, playing: !video.paused });
    let status = 0;
    try {
      status = probe ? await probe(video.src) : 0;
    } catch {}
    onMessage(failureText(status, codec));
  });
  return {
    load(pathId, sha) {
      s.gen += 1;
      Object.assign(s, { pathId, sha, retries: 0, expiresAt: 0, resume: null });
      return ticket(null);
    },
  };
}

// ---- page wiring (DOM): mount every player the drawer shows; follow the version viewer ----
const players = new WeakMap();
const headStatus = (url) =>
  fetch(url, { method: "HEAD", credentials: "omit" }).then(
    (r) => r.status,
    () => 0,
  );

function setPoster(el, video) {
  const { streamPath, streamSha, posterRev } = el.dataset;
  video.removeAttribute("poster");
  if (!streamPath || !streamSha || !posterRev) return;
  mediaBlobUrl(posterUrl(streamPath, streamSha, posterRev, POSTER_PX)).then(
    (u) => {
      if (el.dataset.streamSha === streamSha) video.poster = u;
    },
    () => {},
  );
}

function mount(el, win) {
  const video = el.querySelector("video");
  if (!video || players.has(el)) return;
  mountClipViewer(el, { win });
  const msg = el.querySelector(".g-vmsg");
  const player = createStreamPlayer({
    video,
    codec: el.dataset.codec ?? "",
    fetchTicket: (p, sha) => apiFetch(`gallery/stream-ticket/${enc(p)}/${enc(sha)}`),
    probe: headStatus,
    onMessage: (text) => {
      if (!msg) return;
      msg.textContent = text;
      msg.hidden = false;
    },
  });
  players.set(el, player);
  setPoster(el, video);
  if (el.dataset.streamPath && el.dataset.streamSha) player.load(el.dataset.streamPath, el.dataset.streamSha);
}

/** Point a mounted player at another version of the same asset. */
function retarget(el, sha, rev) {
  const player = players.get(el);
  if (!player || el.dataset.streamSha === sha) return;
  el.dataset.streamSha = sha;
  if (rev) el.dataset.posterRev = rev;
  else delete el.dataset.posterRev;
  const msg = el.querySelector(".g-vmsg");
  if (msg) msg.hidden = true;
  setPoster(el, el.querySelector("video"));
  player.load(el.dataset.streamPath, sha);
}

/** Wire the drawer: players mount as the drawer repaints; picking a version streams that version. */
export function wireVideo(drawer, viewer, { win = globalThis } = {}) {
  const scan = () => {
    for (const el of drawer.querySelectorAll(".g-vplayer")) mount(el, win);
  };
  new win.MutationObserver(scan).observe(drawer, { childList: true, subtree: true });
  scan();
  drawer.addEventListener("click", (e) => {
    const ver = e.target.closest?.("[data-version]");
    const el = ver && drawer.querySelector(".g-vplayer");
    const st = el ? viewer.state() : null;
    if (!st || el.dataset.streamPath !== st.pathId) return;
    const v = st.asset.versions.find((x) => x.sha256 === ver.dataset.version);
    if (v) retarget(el, v.sha256, v.rev);
  });
}
