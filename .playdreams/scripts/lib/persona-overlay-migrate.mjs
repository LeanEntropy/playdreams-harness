// Moving a project's inline persona edits into its overlay (update residue fixes plan Step 6b).
// When upstream ships a persona agent.md as a role layer and the project's copy differs from its
// trusted base ONLY by inserted lines in the body, those insertions move to the project-owned
// overlay (.playdreams/var/<id>/persona.md) and agent.md takes upstream's file. Every insertion
// block is kept whole or dropped whole — never filtered line by line — and anything else (a
// deletion, a modified line, a frontmatter edit, an ambiguous position, an over-cap result) returns
// null: the caller falls back to today's merge.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { hunks } from "./line-diff.mjs";
import {
  composePersona,
  isRoleLayer,
  OVERLAY_MAX_BYTES,
  OVERLAY_MAX_LINES,
  overlayRel,
  personaProblem,
} from "./persona-compose.mjs";

const PERSONA_RE = /(^|\/)\.playdreams\/personas\/([^/]+)\/agent\.md$/;

const H2_RE = /^## (.*\S)\s*$/;
const FENCE_RE = /^\s*(```|~~~)/;
const lf = (s) => String(s ?? "").replace(/\r\n/g, "\n");
const toLines = (s) => lf(s).split("\n");

const trimBlank = (lines) => {
  let a = 0;
  let b = lines.length;
  while (a < b && !lines[a].trim()) a++;
  while (b > a && !lines[b - 1].trim()) b--;
  return lines.slice(a, b);
};

// Index of the frontmatter's closing `---` (the opening one is line 0), or -1.
function frontmatterEnd(lines) {
  if (lines[0] !== "---") return -1;
  return lines.indexOf("---", 1);
}

// fenced[i]: line i of `lines` sits inside a code fence (the fence lines themselves excluded).
function fenceState(lines) {
  const inside = new Array(lines.length + 1).fill(false);
  let open = false;
  for (let i = 0; i < lines.length; i++) {
    inside[i] = open;
    if (FENCE_RE.test(lines[i])) open = !open;
  }
  inside[lines.length] = open;
  return inside;
}

const containsRun = (hay, run) => {
  if (!run.length) return true;
  outer: for (let i = 0; i + run.length <= hay.length; i++) {
    for (let k = 0; k < run.length; k++) if (hay[i + k] !== run[k]) continue outer;
    return true;
  }
  return false;
};

// A diff cannot tell `x, A` inserted after `A` from `A, x` inserted before it. Of the equivalent
// positions of the run ours[i..j), take the first (nearest the diff's own) that starts outside a
// fence and is fence-balanced itself; none -> null (ambiguous, fail closed).
function settle(ours, i, j, inside) {
  const ok = (a, b) =>
    !inside[a] && ours.slice(a, b).filter((l) => FENCE_RE.test(l)).length % 2 === 0;
  const cands = [[i, j]];
  for (let a = i, b = j; a > 0 && ours[a - 1] === ours[b - 1]; ) cands.push([--a, --b]);
  for (let a = i, b = j; b < ours.length && ours[a] === ours[b]; ) cands.push([++a, ++b]);
  cands.sort((x, y) => Math.abs(x[0] - i) - Math.abs(y[0] - i));
  return cands.find(([a, b]) => ok(a, b)) ?? null;
}

// Parse overlay text into ordered sections: [{ heading|null, lines }].
function overlaySections(text) {
  const out = [{ heading: null, lines: [] }];
  let fenced = false;
  for (const line of trimBlank(toLines(text))) {
    if (FENCE_RE.test(line)) fenced = !fenced;
    const h = !fenced && H2_RE.exec(line);
    if (h) out.push({ heading: h[1], lines: [] });
    else out[out.length - 1].lines.push(line);
  }
  return out;
}

function serialize(secs) {
  const parts = [];
  for (const s of secs) {
    const body = trimBlank(s.lines);
    if (s.heading === null && !body.length) continue;
    if (!body.length) continue;
    parts.push([...(s.heading === null ? [] : [`## ${s.heading}`]), ...body].join("\n"));
  }
  return parts.length ? `${parts.join("\n\n")}\n` : "";
}

/**
 * → { overlay, kept, dropped } or null. `composed` is theirs as composed (its body), used to drop a
 * block that is upstream's own text seen through a stale base; it defaults to theirs.
 */
export function extractOverlay({ ours, base, theirs, existingOverlay = null, composed = null }) {
  if (base == null || ours == null || theirs == null || !isRoleLayer(theirs)) return null;
  const b = toLines(base);
  const o = toLines(ours);
  const hs = hunks(b, o);
  if (!hs?.length) return null;
  if (hs.some((h) => h.del.length)) return null; // a deletion or a modified line
  const fmEnd = frontmatterEnd(b);
  if (fmEnd < 0) return null;
  const inside = fenceState(o);
  const upstream = toLines(composed ?? theirs);
  const secs = overlaySections(existingOverlay ?? "");
  const existing = toLines(existingOverlay ?? "");
  let shift = 0;
  let kept = 0;
  let dropped = 0;
  for (const h of hs) {
    const start = h.baseStart + shift;
    shift += h.add.length;
    if (h.baseStart <= fmEnd) return null; // inside (or before) the frontmatter
    const pos = settle(o, start, start + h.add.length, inside);
    if (!pos || pos[0] <= fmEnd) return null;
    const block = trimBlank(o.slice(pos[0], pos[1]));
    if (!block.length || containsRun(upstream, block)) {
      dropped++;
      continue;
    }
    if (block.some((l) => l.includes("{{"))) return null;
    if (containsRun(existing, block)) continue;
    let heading = null;
    for (let k = pos[0] - 1; k > fmEnd && heading === null; k--) {
      const m = !inside[k] && H2_RE.exec(o[k]);
      if (m) heading = m[1];
    }
    let sec = secs.find((s) => s.heading === heading);
    if (!sec) {
      sec = { heading, lines: [] };
      if (heading === null) secs.unshift(sec);
      else secs.push(sec);
    }
    sec.lines = [...trimBlank(sec.lines), ...block];
    kept++;
  }
  const overlay = serialize(secs);
  const n = overlay.replace(/\n$/, "").split("\n").length;
  if (Buffer.byteLength(overlay, "utf8") > OVERLAY_MAX_BYTES || n > OVERLAY_MAX_LINES) return null;
  return { overlay, kept, dropped };
}

/**
 * The shared call site (install's decide and the resolver's OVERLAY verdict), with one validation:
 * for a persona agent.md whose theirs is a role layer, extract the overlay (dropping blocks the
 * composed theirs already holds) and accept it only if theirs + overlay compose. `composeRoot` has
 * the incoming fragments/registry; `overlayRoot` is the project (where the overlay lives).
 * → { overlay, overlayRel, kept, dropped } or null.
 */
export function planPersonaOverlay({
  fsLike = nodeFs,
  composeRoot,
  overlayRoot,
  rel,
  ours,
  base,
  theirs,
}) {
  const id = PERSONA_RE.exec(String(rel).replaceAll("\\", "/"))?.[2];
  if (!id || theirs == null || !isRoleLayer(theirs)) return null;
  const oRel = overlayRel(id);
  let existingOverlay = null;
  try {
    existingOverlay = String(fsLike.readFileSync(nodePath.join(overlayRoot, oRel), "utf8"));
  } catch {
    /* no overlay yet */
  }
  try {
    const opts = { fsLike, root: composeRoot, rel, text: theirs };
    const composed = composePersona({ ...opts, overlay: null }).rest;
    const r = extractOverlay({ ours, base, theirs, existingOverlay, composed });
    if (!r || personaProblem({ ...opts, overlay: r.overlay })) return null;
    return { ...r, overlayRel: oRel, changed: r.overlay !== (existingOverlay ?? "") };
  } catch {
    return null;
  }
}
