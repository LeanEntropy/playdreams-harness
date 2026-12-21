#!/usr/bin/env node
// ui-options-diversity — I240: N UI concept options are N options only when their LAYOUT TREES
// differ, not their palettes. Each option is a draft ui-spec.json; this reduces each to the
// multiset of its root-to-node layout paths and fails any pair whose paths barely differ.
//
// A layout path keeps what changes a layout: CONTAINER type, anchor preset, grid columns, nesting,
// and — for an absolutely placed element (anchor + min_size) — which cell of a 3x3 viewport grid
// its centre falls in, so "bottom-anchored" vs "centred" counts while a 10px nudge does not. It
// DROPS what leaves geometry alone: ids, text, palette, styles, colour and font keys, sizes, a
// leaf's type/semantic role, and hidden or zero-size nodes. Distance between two options =
// 1 - |A∩B| / |A∪B| over those multisets, and a distinct pair must ALSO differ in at least two
// layout-bearing nodes (one added node on a small tree can clear any ratio on its own).
//
// usage: node ui-options-diversity.mjs <option.json> <option.json> [...] [--min-distance 0.2] [--json]
// exit: 0 every pair distinct · 1 a pair too similar · 2 <2 options / no element tree · 3 a file absent
import "./lib/script-run.mjs";
import { existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import { EXIT } from "./verdict.mjs";

export const DEFAULT_MIN_DISTANCE = 0.2;

function region(el, vp) {
  if (!el.anchor || !Array.isArray(el.min_size) || !vp?.width || !vp?.height) return "";
  const cx = (el.anchor.offset_x ?? 0) + el.min_size[0] / 2;
  const cy = (el.anchor.offset_y ?? 0) + el.min_size[1] / 2;
  const cell = (v, max) => Math.min(2, Math.max(0, Math.floor((v / max) * 3)));
  return `#r${cell(cy, vp.height)}c${cell(cx, vp.width)}`;
}

// Only a CONTAINER's type changes geometry (VBox vs HBox vs Grid lay children out differently). A
// leaf's type or semantic role (Label vs Button, sem_node "Cta") occupies the same slot, so every
// leaf collapses to one token and only its placement counts.
const CONTAINER = /Container$|^(VBox|HBox|Grid|Margin|Panel|Scroll|Center|Flow|Split)/;
function token(el, vp) {
  const type = el.node_type ?? el.sem_node ?? "";
  const kind = CONTAINER.test(type) ? type : "el";
  const preset = el.anchor?.preset ?? el.anchor_preset ?? "";
  return `${kind}${preset !== "" ? `@${preset}` : ""}${el.columns ? `/c${el.columns}` : ""}${region(el, vp)}`;
}

// A hidden node, or one placed at zero size, renders nothing: it is cosmetic, not layout.
const rendersNothing = (el) =>
  el.visible === false ||
  (Array.isArray(el.min_size) && el.min_size.some((v) => v === 0) && !el.children?.length);

/** The option's layout as a sorted list of root-to-node paths (a multiset). */
export function layoutPaths(spec) {
  const out = [];
  const walk = (els, prefix) => {
    for (const el of els ?? []) {
      if (rendersNothing(el)) continue;
      const p = prefix ? `${prefix}>${token(el, spec.viewport)}` : token(el, spec.viewport);
      out.push(p);
      walk(el.children, p);
    }
  };
  walk(spec?.elements, "");
  return out.sort();
}

/** Jaccard distance between two path multisets: 0 = identical layout, 1 = nothing shared. */
export function layoutDistance(a, b) {
  const count = (xs) => xs.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map());
  const ca = count(a);
  const cb = count(b);
  let inter = 0;
  let union = 0;
  for (const k of new Set([...ca.keys(), ...cb.keys()])) {
    inter += Math.min(ca.get(k) ?? 0, cb.get(k) ?? 0);
    union += Math.max(ca.get(k) ?? 0, cb.get(k) ?? 0);
  }
  return union ? 1 - inter / union : 0;
}

// Layout-bearing nodes the two options disagree on: the larger one-sided multiset difference. A
// single added or moved node is 1 however small the tree (and the Jaccard ratio however large).
export const MIN_CHANGED_NODES = 2;
export function changedNodes(a, b) {
  const rest = (xs, ys) => {
    const pool = [...ys];
    return xs.filter((x) => {
      const i = pool.indexOf(x);
      if (i < 0) return true;
      pool.splice(i, 1);
      return false;
    }).length;
  };
  return Math.max(rest(a, b), rest(b, a));
}

/**
 * options: [{ name, spec }]. -> { status, pairs[], failures[], why? }
 * Every pair must be at least `minDistance` apart; a pair at 0 is a recolour of one layout.
 */
export function checkDiversity(options, { minDistance = DEFAULT_MIN_DISTANCE } = {}) {
  if (!Array.isArray(options) || options.length < 2)
    return {
      status: "unverifiable",
      pairs: [],
      failures: [],
      why: "need at least two options to compare",
    };
  const empty = options.filter((o) => !Array.isArray(o.spec?.elements) || !o.spec.elements.length);
  if (empty.length)
    return {
      status: "unverifiable",
      pairs: [],
      failures: [],
      why: `no element tree in ${empty.map((o) => o.name).join(", ")} — a layout cannot be compared from a palette`,
    };
  const paths = options.map((o) => layoutPaths(o.spec));
  const pairs = [];
  for (let i = 0; i < options.length; i++)
    for (let j = i + 1; j < options.length; j++) {
      const distance = Number(layoutDistance(paths[i], paths[j]).toFixed(3));
      const changed = changedNodes(paths[i], paths[j]);
      const ok = distance >= minDistance && changed >= MIN_CHANGED_NODES;
      pairs.push({ a: options[i].name, b: options[j].name, distance, changedNodes: changed, ok });
    }
  const failures = pairs.filter((p) => !p.ok);
  return { status: failures.length ? "fail" : "pass", minDistance, pairs, failures };
}

export function main(argv, log = console.log) {
  const files = [];
  let minDistance = DEFAULT_MIN_DISTANCE;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--json") json = true;
    else if (argv[i] === "--min-distance") minDistance = Number(argv[++i]);
    else files.push(argv[i]);
  }
  if (!Number.isFinite(minDistance) || minDistance < 0 || minDistance > 1) {
    log("--min-distance must be a number in [0, 1]");
    return EXIT.unverifiable;
  }
  const missing = files.filter((f) => !existsSync(f));
  if (missing.length) {
    log(`[?] option file(s) not found: ${missing.join(", ")}`);
    return EXIT.absent;
  }
  const options = [];
  for (const f of files) {
    try {
      options.push({ name: f, spec: JSON.parse(readFileSync(f, "utf8")) });
    } catch (e) {
      log(`[?] ${f} is not valid JSON (${e.message})`);
      return EXIT.unverifiable;
    }
  }
  const r = checkDiversity(options, { minDistance });
  if (json) log(JSON.stringify(r, null, 2));
  else if (r.status === "unverifiable") log(`[?] ${r.why}`);
  else {
    for (const p of r.pairs)
      log(
        `${p.ok ? "[V]" : "[X]"} ${basename(p.a)} vs ${basename(p.b)}: layout distance ${p.distance}` +
          (p.ok
            ? ""
            : p.distance === 0
              ? ` — same layout tree, a recolour`
              : p.distance < minDistance
                ? ` < ${minDistance} — near-identical layout`
                : ` — only ${p.changedNodes} layout-bearing node differs (need ${MIN_CHANGED_NODES})`),
      );
  }
  return EXIT[r.status];
}

if (isEntrypoint(import.meta.url)) process.exitCode = main(process.argv.slice(2));
