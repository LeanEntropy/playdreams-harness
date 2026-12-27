#!/usr/bin/env node
// reference-spans — the NAMED SPAN REGISTRY. A stretch of footage gets an id, so a window can be
// CITED instead of re-derived, and so "which frames?" has an answer a second agent can look up.
//
//   node .playdreams/scripts/reference-spans.mjs --file <spans.json>
//   node .playdreams/scripts/reference-spans.mjs --template
//   node .playdreams/scripts/reference-spans.mjs --file <spans.json> --resolve level-860-clear
//   node .playdreams/scripts/reference-spans.mjs --file <spans.json> --used-by <measurements.json>
//
// WHY THIS EXISTS, AND IT IS A CITATION-SHAPE PROBLEM RATHER THAN A DISCIPLINE PROBLEM. Measured
// 2026-08-16 over `.playdreams/var/reference/measurements.json`: every record cited exactly ONE
// frame, 56 carried a `behavioural.sampleFrames` sequence, and ZERO referenced a named span —
// because a single frame was the only citation the schema made cheap. Four separate passes then
// independently re-derived the same level-860 window over the same clip, and none of them could
// refer to the others' work, because the window had no name. `_footage-reading.md` §8 item 9 calls
// a span registry "the largest cheap win available" and a Tier-1 promotion candidate: it assumes
// nothing about dimension, genre, camera or engine.
//
// AND IT IS THE OTHER HALF OF THE TEMPORAL RULE. A level is a temporal object, not a spatial
// snapshot (`reference-measurements.mjs`, the temporal-enumeration block). A property that can only
// be established across play — a content census, a depth, a capacity, a termination rule, a spawn
// budget — has a WINDOW as its natural unit of evidence, not a frame. Until that window had an id,
// the honest citation and the cheap citation were different citations, and the cheap one won 293
// times out of 293.
//
// WHAT A SPAN IS NOT. It is not `footage-spans.mjs`'s candidate segmentation. That script emits
// UNNAMED, time-based `span-01`…`span-08` cut candidates for INTAKE — restarting at `span-01` for
// every clip, so `span-02` is ambiguous across clips (gap-log G11) — and they are proposals about
// where a video changes, not claims about what a stretch of footage SHOWS. A registry span is
// authored, clip-qualified, frame-addressed, uniquely named, and bounded by two OBSERVABLE
// transitions the author had to write down.
import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";

import { frameIndex } from "./reference-vocabulary.mjs";

export { frameIndex };

export const SCHEMA_VERSION = 1;

// KEBAB, AND MEANINGFUL. `level-860-clear` reads in a bullet; `span-04` does not, and it is the
// spelling that collides across clips. Digits are allowed anywhere so a level number can be part
// of the name; a leading digit is not, so an id can never be mistaken for a frame index.
export const SPAN_ID_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/;

// AND ONE SPELLING IS RESERVED. `span-04` is what `footage-spans.mjs` emits, per clip, restarting
// at `span-01` in every analysis file — so the same token names a different window in every one of
// them (gap-log G11). It is well-formed by the shape rule above and is exactly the id that must not
// enter a registry whose whole purpose is that a citation resolves to ONE window.
// The CLIP-QUALIFIED form is reserved on the same grounds. `footage-spans.mjs` now emits
// `clip-03-span-04` (the G11 fix), which no longer collides — but it is still a CUT CANDIDATE: a
// proposal about where a video changes, not a claim about what a stretch of footage SHOWS. A
// registry id has to be sayable and has to mean something, and "clip-03-span-04" is a number with a
// clip glued to the front. Unique is necessary; it was never sufficient.
export const RESERVED_SPAN_ID_RE = /^(?:[a-z][a-z0-9]*(?:-[a-z0-9]+)*-)?span-\d+$/;

// The ids a body of text references. Deliberately anchored on the whole token so a span id inside
// a longer word is not a citation.
export const SPAN_ID_IN_TEXT = /\b[a-z][a-z0-9]*(?:-[a-z0-9]+)+\b/g;

const finite = (n) => typeof n === "number" && Number.isFinite(n);
const positive = (n) => finite(n) && n > 0;
const named = (v) => typeof v === "string" && v.trim() !== "";

// A span whose ends are the same frame is a FRAME WITH A NAME — the exact disease the registry
// exists against, arriving as the cure. One frame is the shortest possible re-derivation and the
// least useful thing to give an id to.
export const MIN_SPAN_FRAMES = 2;

export function spanProblems(s, i) {
  const where = `spans[${i}]${s?.id ? ` (${s.id})` : ""}`;
  const p = [];
  if (!s || typeof s !== "object" || Array.isArray(s)) return [`${where}: not an object`];

  if (!named(s.id) || !SPAN_ID_RE.test(s.id))
    p.push(
      `${where}: \`id\` must be a kebab-case name of at least two parts (e.g. "level-860-clear", "wave-3-spawn") — the point of the registry is that a window can be NAMED in a sentence and looked up, and a bare number is indistinguishable from a frame index`,
    );
  else if (RESERVED_SPAN_ID_RE.test(s.id))
    p.push(
      `${where}: \`id\` "${s.id}" is a kebab-case name of at least two parts and is still refused — "span-<n>" is reserved. It is what footage-spans.mjs emits for INTAKE segmentation, restarting at span-01 for every clip, so it is the spelling that already collides across clips and names a different window in every analysis file. Name what the window SHOWS ("level-860-clear"), which is the thing the next agent needs and the thing a number cannot carry.`,
    );
  if (!named(s.clip))
    p.push(
      `${where}: a span must name its \`clip\` — frame indices are not comparable across clips, so a span with no clip addresses a range of integers rather than a stretch of footage`,
    );
  if (!named(s.extraction))
    p.push(
      `${where}: a span must name the \`extraction\` its frame indices belong to — two extractions of one clip using the same f_#### names already put two agents on different images, which is the failure the four-part citation exists against and it does not stop being true because the range is named`,
    );
  // THE SAME LESSON `citationProblems` LEARNED THE EXPENSIVE WAY: present is not usable. A quoted
  // "29.629" satisfies a presence check and then fails every `positive(fps)` guard downstream,
  // silently switching off the duration arithmetic while the record still reads as fully specified.
  if (!positive(s.fps))
    p.push(
      `${where}: \`fps\` must be a positive finite NUMBER — every duration this span implies is recomputed from it, so a quoted or missing frame rate does not weaken those numbers, it removes them`,
    );
  if (!named(s.what))
    p.push(
      `${where}: a span must say \`what\` stretch of play it is — "level 860 from first ball to cleared board". An id with no subject is a name for nothing, and the next agent re-derives the window rather than trust it.`,
    );

  const from = frameIndex(s.fromFrame);
  const to = frameIndex(s.toFrame);
  if (from === null)
    p.push(
      `${where}: \`fromFrame\` ${JSON.stringify(s.fromFrame ?? null)} carries no readable f_#### index — the whole value of a registry entry is that its bounds RESOLVE, so an unreadable bound is prose with a schema around it`,
    );
  if (to === null)
    p.push(
      `${where}: \`toFrame\` ${JSON.stringify(s.toFrame ?? null)} carries no readable f_#### index`,
    );
  if (from !== null && to !== null && to - from + 1 < MIN_SPAN_FRAMES)
    p.push(
      `${where}: f_${from}..f_${to} is ${to - from + 1} frame(s) — a span shorter than ${MIN_SPAN_FRAMES} frames is a frame with a name, which is the citation shape the registry exists to replace. If the evidence really is one instant, cite the frame.`,
    );

  // THE BOUNDS MUST BE OBSERVABLE, on exactly the terms `kind:"timing"` already demands
  // `eventEdges {start,end}`. "f_03622 to f_06965" is two numbers; "from the first ball leaving the
  // cannon to the board reading cleared" is a window somebody else can find again in other footage,
  // and can DISAGREE with. A range nobody can re-locate is a range nobody can check.
  const b = s.boundaries;
  if (!b || typeof b !== "object" || Array.isArray(b) || !named(b.start) || !named(b.end))
    p.push(
      `${where}: a span must declare \`boundaries\` {start, end} — the two OBSERVABLE transitions it runs between, not just the two frame numbers. This is the rule \`eventEdges\` already applies to a duration: "f_03622..f_06965" cannot be re-located, re-derived or disputed, and a window nobody can dispute is a window nobody checked.`,
    );

  return p;
}

export function spansVerdict(doc) {
  if (!doc || typeof doc !== "object")
    return { ok: false, problems: ["no span registry"], ids: [], counts: { total: 0 } };
  const list = Array.isArray(doc.spans) ? doc.spans : [];
  const problems = [];
  const seen = new Set();
  // A REGISTRY WITH NO SPANS IS NOT A FAILURE. It is the state every project starts in, and
  // refusing it would make the honest empty file more expensive than no file — the shape that
  // launders an honest answer into a flattering one everywhere else in this route.
  for (const [i, s] of list.entries()) {
    if (s?.id && seen.has(s.id))
      problems.push(
        `duplicate span id ${s.id} — an id that resolves to two windows is worse than no id: every citation of it is ambiguous while reading as exact`,
      );
    if (s?.id) seen.add(s.id);
    problems.push(...spanProblems(s, i));
  }

  // TWO NAMES FOR ONE WINDOW IS THE RE-DERIVATION PROBLEM WEARING THE CURE. The registry exists so
  // that four passes over the same stretch of level 860 converge on one id; two ids over identical
  // bounds means they did not, and the next agent picks whichever it found first.
  const byBounds = new Map();
  for (const s of list) {
    const from = frameIndex(s?.fromFrame);
    const to = frameIndex(s?.toFrame);
    if (!named(s?.id) || !named(s?.clip) || from === null || to === null) continue;
    const key = `${s.clip} ${from} ${to}`;
    if (byBounds.has(key))
      problems.push(
        `spans "${byBounds.get(key)}" and "${s.id}" cover the IDENTICAL window (${s.clip} f_${from}..f_${to}) — two names for one stretch of footage is the re-derivation this registry exists to stop, arriving as two registry entries. Merge them, or state what makes the windows different.`,
      );
    else byBounds.set(key, s.id);
  }

  return {
    ok: problems.length === 0,
    problems,
    ids: [...seen],
    counts: { total: list.length },
  };
}

export function loadSpans(path) {
  if (!path || !existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

/** The registry as a lookup, keyed by id. Malformed entries are still indexed — resolution is a
 *  separate question from validity, and a citing record must be told "that id is broken" rather
 *  than "that id does not exist". */
export function spanIndex(doc) {
  const list = Array.isArray(doc?.spans) ? doc.spans : [];
  const map = new Map();
  for (const s of list) if (named(s?.id) && !map.has(s.id)) map.set(s.id, s);
  return map;
}

/** The resolved window of a span, or null when its bounds do not parse. */
export function spanWindow(s) {
  const min = frameIndex(s?.fromFrame);
  const max = frameIndex(s?.toFrame);
  if (min === null || max === null) return null;
  return { clip: s?.clip ?? null, fps: s?.fps ?? null, min, max };
}

/**
 * Whether a record's own frame window sits inside a span — the join the measurement validator
 * runs. Returns a list of problems (empty = fits), never a boolean, so the reason travels with
 * the refusal.
 *
 * WHAT THIS CAN AND CANNOT DO. It checks that a cited window is the window the id NAMES. It cannot
 * check that the span is the RIGHT span for the claim: `level-860-clear` and `level-859-clear` are
 * equally well-formed, and picking the wrong one produces a perfectly resolvable citation to the
 * wrong stretch of footage. That is the `sourceRegion`-vs-claim binding problem one axis over, and
 * it has the same honest answer: a lexical test would be theatre here, so the ceiling is stated
 * rather than papered.
 */
export function spanFitProblems({ spanRef, span, clip, fps, min, max }, where) {
  const p = [];
  if (!span)
    return [
      `${where}: cites span "${spanRef}", which is not in the span registry — a span id that resolves to nothing is a window nobody can look up, and it reads as a citation`,
    ];
  const w = spanWindow(span);
  if (!w)
    return [
      `${where}: cites span "${spanRef}", whose own bounds do not resolve to frame indices — the citation is only as good as the entry it points at`,
    ];
  if (named(clip) && named(w.clip) && clip !== w.clip)
    p.push(
      `${where}: cites span "${spanRef}" of clip ${w.clip} while its own citation is clip ${clip} — frame indices are not comparable across clips, so this window and that window are not the same footage`,
    );
  if (positive(fps) && positive(w.fps) && Math.abs(fps - w.fps) > 1e-6)
    p.push(
      `${where}: cites span "${spanRef}" extracted at ${w.fps} fps while its own citation reads ${fps} fps — two extractions of one clip number their frames differently, and f_03622 is not the same instant in both`,
    );
  if (Number.isInteger(min) && Number.isInteger(max) && (min < w.min || max > w.max))
    p.push(
      `${where}: its evidence covers f_${min}..f_${max}, which falls outside span "${spanRef}" (f_${w.min}..f_${w.max}) — a record cannot cite a window as its evidence and then stand on frames the window does not contain`,
    );
  return p;
}

export const TEMPLATE = {
  schemaVersion: SCHEMA_VERSION,
  spans: [
    {
      // The window four separate passes each re-derived because it had no name.
      id: "level-860-clear",
      clip: "clip-01",
      extraction: "clip-01@native/29.629fps/720x1558",
      fps: 29.629,
      fromFrame: "clip-01__native29p6__f_03622.png",
      toFrame: "clip-01__native29p6__f_06965.png",
      what: "level 860 from the first ball leaving the cannon to the board reading cleared",
      // NOT the frame numbers restated. The two transitions somebody else could find again.
      boundaries: {
        start: "first ball leaves the muzzle; ball counter steps 22 -> 21",
        end: "last destructible settles and the level-complete banner appears",
      },
      notes: null,
    },
  ],
};

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  if (argv.includes("--template")) {
    console.log(JSON.stringify(TEMPLATE, null, 2));
    process.exit(0);
  }
  const path = flag("file") ?? ".playdreams/var/reference/spans.json";
  const doc = loadSpans(path);
  const v = spansVerdict(doc);

  const resolve = flag("resolve");
  if (resolve) {
    const s = spanIndex(doc).get(resolve);
    if (!s) {
      console.error(`[spans] [X] no span "${resolve}" in ${path}`);
      process.exit(1);
    }
    console.log(JSON.stringify({ ...s, window: spanWindow(s) }, null, 2));
    process.exit(0);
  }

  // THE CITATION-SHAPE REPORT, and it is the number this registry was built from. It says how many
  // records still cite a bare frame where a window is the honest unit — the 293-of-293 measurement
  // that started this, re-runnable rather than remembered.
  const usedBy = flag("used-by");
  if (usedBy) {
    let mdoc = null;
    try {
      mdoc = JSON.parse(readFileSync(usedBy, "utf8"));
    } catch {
      console.error(`[spans] [X] cannot read measurements at ${usedBy}`);
      process.exit(1);
    }
    const records = Array.isArray(mdoc?.measurements) ? mdoc.measurements : [];
    const known = spanIndex(doc);
    const cited = new Map();
    let citing = 0;
    for (const m of records) {
      const ref = m?.enumeration?.spanRef;
      if (!named(ref)) continue;
      citing++;
      cited.set(ref, (cited.get(ref) ?? 0) + 1);
    }
    const unknown = [...cited.keys()].filter((id) => !known.has(id));
    const unused = [...known.keys()].filter((id) => !cited.has(id));
    console.log(
      `[spans] ${known.size} span(s) registered; ${records.length} measurement record(s)`,
    );
    console.log(
      `[spans]   citing a span: ${citing} | citing a bare frame only: ${records.length - citing}`,
    );
    if (unknown.length) console.log(`[spans]   cited but NOT registered: ${unknown.join(", ")}`);
    if (unused.length) console.log(`[spans]   registered but never cited: ${unused.join(", ")}`);
    process.exit(0);
  }

  const out = flag("json");
  if (out) {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, JSON.stringify({ schemaVersion: SCHEMA_VERSION, ...v }, null, 2) + "\n");
  }
  if (!doc) {
    // ABSENT IS NOT INVALID. A project with no registry is the normal starting state, and this
    // command must not be the thing that makes creating one feel mandatory before it is useful.
    console.log(
      `[spans] no span registry at ${path} — nothing to validate (run --template to start one)`,
    );
    process.exit(0);
  }
  if (v.ok) {
    console.log(`[spans] [V] ${v.counts.total} span(s): ${v.ids.join(", ") || "(none)"}`);
    console.log(
      "[spans]     spans: PASS — every entry is clip-qualified, uniquely named, frame-resolvable and bounded by two stated transitions; it makes NO claim that a span is the RIGHT window for any claim that cites it",
    );
    process.exit(0);
  }
  console.error(`[spans] [X] ${v.problems.length} problem(s) in ${path}:`);
  for (const p of v.problems) console.error(`  - ${p}`);
  process.exit(1);
}
