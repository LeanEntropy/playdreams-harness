// The unified gallery's page machinery (plan 2026-11-18 §13): (sha256, rev)-keyed media, the lazy
// tile thumbnails, the facets watcher that redraws when the registry or the project index moves,
// and the version viewer in the detail drawer. No DOM access at import time, so node:test imports
// it; the viewer takes its paint and fetchers as arguments.
// Viewing is not a write destination: selecting a version swaps the preview and the provenance
// block and changes nothing else (no list state, no query, no selection in the studio store).
import { ApiError, apiFetch, mediaBlobUrl, requestInit, session, sessionToken } from "./ss-common.js";
import { mediaKey, mediaList, renderVersions, versionId } from "./gallery-versions-view.js";
import { starsAcked } from "./gallery-star-view.js";

// ---- media: one object URL per (sha256, rev, size), so identical content is fetched once and a
// dependency-only edit (same sha256, new rev) fetches anew. ----
const byKey = new Map();
async function fetchMedia(url, deps) {
  await session();
  const res = await (deps.fetch ?? globalThis.fetch)(url, requestInit({ token: deps.token ?? sessionToken() }));
  if (!res.ok) {
    let rev = null;
    if (res.status === 409)
      try {
        rev = (await res.json())?.rev ?? null;
      } catch {}
    throw Object.assign(new ApiError(res.status, "MEDIA", `an image failed to load (${res.status})`), { rev });
  }
  return URL.createObjectURL(await res.blob());
}
export function versionMedia(key, url, deps = {}) {
  if (!byKey.has(key))
    byKey.set(
      key,
      fetchMedia(url, deps).catch((e) => {
        byKey.delete(key);
        throw e;
      }),
    );
  return byKey.get(key);
}
const withRev = (url, rev) => url.replace(/([?&]r=)[^&]*/, `$1${encodeURIComponent(rev)}`);
/** A preview whose rev went stale (409 with the current rev) is fetched once more under it. */
export async function previewMedia(key, url, deps = {}) {
  try {
    return await versionMedia(key, url, deps);
  } catch (e) {
    if (e?.status !== 409 || !e.rev) throw e;
    const [sha, , size] = key.split(":");
    return versionMedia(mediaKey(sha, e.rev, size), withRev(url, e.rev), deps);
  }
}

// ---- lazy tile thumbnails: fetched when a tile nears the viewport, at most `max` at once ----
export function createThumbs(max = 6) {
  const queue = [];
  let active = 0;
  const failed = (img, e) => {
    const art = img.closest(".g-art");
    if (e?.status === 409 && art) {
      art.className = "g-art g-changed";
      art.innerHTML = "<span>file changed &mdash; see newer version</span>";
    } else if (img.classList?.contains("g-vposter")) {
      const glyph = art?.querySelector(".g-video"); // the play glyph stays; its tooltip says why
      if (glyph) glyph.title = `No poster: the preview route answered ${e?.status ?? "nothing"}`;
    } else img.alt = "image failed to load";
  };
  function pump() {
    while (active < max && queue.length) {
      const img = queue.shift();
      const src = img.getAttribute("data-src");
      if (!src || !img.isConnected) continue;
      img.removeAttribute("data-src");
      const key = img.getAttribute("data-key");
      active += 1;
      (key ? previewMedia(key, src) : mediaBlobUrl(src))
        .then((u) => {
          img.src = u;
        }, (e) => failed(img, e))
        .finally(() => {
          active -= 1;
          pump();
        });
    }
  }
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries)
        if (e.isIntersecting) {
          io.unobserve(e.target);
          queue.push(e.target);
        }
      pump();
    },
    { rootMargin: "300px" },
  );
  return { observe: (img) => io.observe(img), reset: () => (queue.length = 0) };
}

// ---- freshness ----
/** Wait while the art scan or the project index is incomplete; `changed` when a rev moved. A stars
 *  rev this page's own click produced (`ownStars`) is not a change: the page painted it already. */
export function pollStep(seen, r, ownStars = null) {
  const index = r?.index ?? null;
  const scanning = r?.scan && !r.scan.complete && !r.scan.stopped;
  const wait = Boolean(scanning || (index?.available && !index.complete));
  const now = { registryRev: r?.registryRev ?? null, indexRev: index?.rev ?? null, starsRev: r?.starsRev ?? null };
  const stars = Boolean(seen) && now.starsRev !== seen.starsRev && now.starsRev !== ownStars;
  const changed = Boolean(seen) && (now.registryRev !== seen.registryRev || now.indexRev !== seen.indexRev || stars);
  return { wait, changed, seen: now };
}

/** The header note for the art scan: numbers while it runs, the reason when it cannot go on, "" once
 *  complete. Never a raw error code. */
export function scanStatusText(scan) {
  if (!scan || scan.complete) return "";
  if (scan.stopped) return "Scan stopped · Rescan resumes it";
  if (scan.stalled || scan.error) return `Scan paused: ${scan.reason || "the art scan could not continue"}`;
  const p = scan.progress;
  if (!p) return "Scanning art";
  const files = p.dirsDone >= p.dirsKnown && p.filesKnown ? ` · ${p.filesDone}/${p.filesKnown} files` : "";
  return `Scanning art · ${p.dirsDone}/${p.dirsKnown} folders${files}`;
}

/** The Stop scanning button shows only while a scan is actually running. */
export const showScanStop = (scan) =>
  Boolean(scan?.stoppable && !scan.complete && !scan.stopped && !scan.stalled && !scan.error);

/** Polls facets quietly: fast while work is left, slowly after; onChange when a rev moved. Every
 *  answer, fast or slow, updates the scan note; once a scan has finished, a later re-verification
 *  round never shows "Scanning" again (only a stall does). */
export function createWatcher({ fetchFacets, onStatus, onChange, fastMs = 1200, slowMs = 10000, maxFast = 40 }) {
  let seen = null;
  let timer = null;
  let fast = 0;
  let finished = false;
  const status = (r) => {
    if (r?.scan?.complete) finished = true;
    return finished && !r?.scan?.stalled ? "" : scanStatusText(r?.scan);
  };
  const schedule = (ms) => {
    clearTimeout(timer);
    timer = setTimeout(tick, ms);
  };
  async function tick() {
    if (globalThis.document?.hidden) return schedule(slowMs);
    let r = null;
    try {
      r = await fetchFacets();
    } catch {}
    if (timer === null) return; // stopped while the poll was in flight
    const step = pollStep(seen, r, starsAcked());
    if (r) onStatus(status(r), r.scan);
    if (step.wait && fast < maxFast) {
      fast += 1;
      return schedule(fastMs);
    }
    schedule(slowMs);
    if (r && step.changed) onChange();
  }
  /** The revs the page was drawn with (every reload calls this with its facets answer). */
  function start(r) {
    const step = pollStep(null, r);
    seen = step.seen;
    fast = 0;
    onStatus(status(r), r?.scan);
    schedule(step.wait ? fastMs : slowMs);
  }
  function stop() {
    clearTimeout(timer);
    timer = null;
  }
  return { start, stop };
}

// ---- the version viewer ----
export function createViewer({ fetchJson = apiFetch, media = previewMedia, paint, now = Date.now, opts = {} }) {
  let st = null;
  let gen = 0;
  const load = (pathId) => fetchJson(`gallery/asset/${encodeURIComponent(pathId)}`);
  function draw() {
    if (!st) return;
    const urls = new Map(mediaList(st.asset, st).map((m) => [m.slot, media(m.key, m.url)]));
    paint(renderVersions(st.asset, st, now(), opts), urls, st);
  }
  return {
    state: () => st,
    /** Load and show one asset; `asset` skips the fetch when the caller already has it. */
    async open(pathId, { asset, standalone = false } = {}) {
      const mine = ++gen;
      const a = asset ?? (await load(pathId));
      if (mine !== gen) return null;
      st = { pathId, asset: a, selected: a.default, compare: false, touched: standalone, standalone };
      draw();
      return st;
    },
    select(sha) {
      if (!st || !st.asset.versions.some((v) => versionId(v) === sha)) return;
      st = { ...st, selected: sha, touched: true, compare: st.compare && sha !== st.asset.default };
      draw();
    },
    compare() {
      if (!st) return;
      st = { ...st, compare: !st.compare };
      draw();
    },
    /** Re-read the open asset (a rev may have moved); the selection survives when it still exists. */
    async refresh() {
      if (!st) return;
      const mine = gen;
      const a = await load(st.pathId);
      if (mine !== gen || !st) return;
      const keep = a.versions.some((v) => versionId(v) === st.selected) ? st.selected : a.default;
      st = { ...st, asset: a, selected: keep };
      draw();
    },
    close() {
      gen += 1;
      st = null;
    },
  };
}

/** The drawer paint: the Versions section into .g-vhost, each media slot's object URL into place. */
export function drawerPaint(drawer) {
  return (html, urls, st) => {
    const host = drawer.querySelector(".g-vhost");
    if (!host) return;
    host.innerHTML = html;
    drawer.querySelector(".g-detail")?.classList.toggle("g-vsel", !st.standalone && st.selected !== st.asset.default);
    for (const [slot, p] of urls) {
      const el = slot === "main" ? drawer.querySelector('[data-vslot="main"], .g-preview [data-preview]') : host.querySelector(`[data-vslot="${slot}"]`);
      if (el)
        p.then(
          (u) => {
            el.src = u;
          },
          () => {
            el.alt = "image failed to load";
          },
        );
    }
  };
}
