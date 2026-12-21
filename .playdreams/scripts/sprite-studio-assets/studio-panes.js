// The studio's resizable panes as pure data (no DOM): which dividers exist, the width bounds each
// pane is clamped to, and how a studio_set_view patch changes the widths. studio-reducer.js keeps
// the widths in view.widths (px per pane id, absent = the pane's CSS default); studio-dividers.js
// draws the separators; the host builds studio_set_view's schema from PANES.
//   chat   — the docked chat column (grid column 3), its divider on its left edge;
//   detail — the Gallery / Images detail panel (grid column 2), divider on its left edge.
export const PANES = Object.freeze({
  chat: Object.freeze({ min: 280, max: 720, label: "chat width" }),
  detail: Object.freeze({ min: 280, max: 760, label: "detail panel width" }),
});
export const PANE_IDS = Object.freeze(Object.keys(PANES));
/** One keyboard nudge, and a big one with Shift. */
export const NUDGE_PX = 16;
export const BIG_NUDGE_PX = 64;

/** `v` as a whole number of px inside the pane's bounds, or null for a non-number / unknown pane. */
export function clampWidth(id, v) {
  const p = PANES[id];
  if (!p || typeof v !== "number" || !Number.isFinite(v)) return null;
  return Math.round(Math.min(p.max, Math.max(p.min, v)));
}

/**
 * The widths after a patch: `widths` { id: px | null } sets (clamped) or resets (null) one pane;
 * `resetWidths: true` resets every pane first. Unknown ids and bad values are ignored. Returns
 * `base` itself when nothing changed, so the reducer can keep the old view.
 */
export function widthsOf(base = {}, patch = {}) {
  const next = patch.resetWidths === true ? {} : { ...base };
  const w = patch.widths;
  if (w && typeof w === "object" && !Array.isArray(w))
    for (const [id, v] of Object.entries(w)) {
      if (!PANES[id]) continue;
      if (v === null) delete next[id];
      else {
        const c = clampWidth(id, v);
        if (c !== null) next[id] = c;
      }
    }
  const same =
    Object.keys(next).length === Object.keys(base).length &&
    Object.entries(next).every(([k, v]) => base[k] === v);
  return same ? base : next;
}

/** Only the known panes' clamped widths from a remembered value (localStorage may hold anything). */
export const sanitizeWidths = (raw) => widthsOf({}, { widths: raw });
