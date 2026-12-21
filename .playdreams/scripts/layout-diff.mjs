#!/usr/bin/env node
// layout-diff — THE CONVERGENCE METRIC. It diffs two artifacts produced by the SAME
// analyser (footage-reference-layout) — one over the reference game's footage, one
// over a recording of our build — and emits a countable gap list.
//
// WHY IT EXISTS. The first build compared to the reference by eye and passed. It
// shipped a countdown timer the reference game does not have, a shelf on the wrong
// edge holding the wrong number of tiles, and the template's HUD instead of the
// reference's centred score. None of that is a judgement call: every one of those
// failures is a mechanical disagreement between two artifacts that both existed.
// Nothing compared them, so nothing caught it.
//
// WHAT MAKES A GAP. Four independent checks, so a failure has to evade all four:
//   1. TYPE-LEVEL presence — a type the reference proved absent must not be present
//      in the build, and vice versa. Box-independent: this is the check that catches
//      a timer no matter where it is drawn.
//   2. COMPONENT pairing — every reference component gets a build partner or is
//      reported missing; every unpaired build component is reported extra.
//   3. PER-PAIR agreement — position, size, behavioural class, and slot count.
//   4. RELATIONAL order — the top-to-bottom stacking of the paired components.
//
// WHAT COUNTS AS A MATCH is derived, not chosen — see layout-tolerance.mjs — and is
// printed with every run, because "converged" has to mean a stated criterion was met
// rather than the list looking short. Not everything is a position delta, so the
// categories are scored on their own terms:
//   PRESENCE and COUNT have NO tolerance. A shelf holding six against four is a
//     failure wherever it sits; a timer the reference proved absent is a failure
//     wherever it sits. These are the two failures this whole phase exists for.
//   TYPE is blocking only when BOTH sides were actually typed. The analyser returns
//     `unknown` for components it cannot classify, and it withheld the `button`
//     label on the reference's own flanking pair because particle bursts defeated
//     the test — so treating `unknown` as a mismatch would leave the loop unable to
//     converge on components the instrument cannot classify. Those are carried as
//     UNDETERMINED rows: reported every iteration, never silently passed, never
//     blocking forever.
//   SIZE is advisory. It is the most error-prone measurement the analyser makes.
//
// CLI: node layout-diff.mjs --reference <json> --build <json> [--role gameplay]
//      [--out <json>]
import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { EXPECTED_TYPES } from "./footage-causal.mjs";
import { deriveTolerances } from "./layout-tolerance.mjs";
import {
  boxDelta,
  centre,
  classOf,
  MATCH_DEFAULTS,
  matchComponents,
  mirrorPairCount,
  orderInversions,
} from "./layout-match.mjs";

export const DIFF_DEFAULTS = { ...MATCH_DEFAULTS, role: "gameplay", yTol: 0.02 };

// Severity is the convergence contract: BLOCKING must reach zero, ADVISORY and
// UNDETERMINED are carried and reported.
export const BLOCKING = "blocking";
export const ADVISORY = "advisory";
export const UNDETERMINED = "undetermined";

const CATEGORY = {
  "component-missing": "presence",
  "component-extra": "presence",
  "required-absent": "presence",
  "forbidden-present": "presence",
  count: "count",
  type: "type",
  position: "position",
  size: "size",
  order: "order",
  "mirror-pairs": "symmetry",
};

// `button` is checked as MIRROR SYMMETRY, never as an awarded type — see
// mirrorPairCount. Including it here would report the reference game's own buttons
// as a build defect.
const ABSENCE_TYPES = EXPECTED_TYPES.filter((t) => t !== "button");

const has = (comps, type) => comps.some((c) => c.type === type);
// `undetermined` absences are recorded by the analyser when the clip never stood
// still long enough to decide. They are NOT evidence and must not become gaps.
const provenAbsent = (screen, type) =>
  (screen.absences ?? []).some((a) => a.type === type && a.found === false && !a.undetermined);

// The screen a diff is about: the longest-lived screen with the requested role.
// Longest-lived, not first: an analysis that split the gameplay screen in two should
// be compared on the half the player actually spent their time in.
export function pickScreen(doc, role) {
  const cands = (doc?.screens ?? []).filter((s) => s.role === role);
  return cands.sort((a, b) => b.totalS - a.totalS)[0] ?? null;
}

const slots = (c) => (typeof c?.count?.count === "number" ? c.count.count : null);
const short = (c) => `${c.id}(${c.type})`;

export function diffScreens(refScreen, buildScreen, opts = {}) {
  const cfg = { ...DIFF_DEFAULTS, ...opts };
  const gaps = [];
  const add = (kind, severity, item, detail, fix) =>
    gaps.push({ kind, category: CATEGORY[kind] ?? kind, severity, item, detail, fix });

  // 1. TYPE-LEVEL presence. Box-independent, so it fires even when a component has
  //    moved so far that pairing gives up on it.
  for (const type of ABSENCE_TYPES) {
    const inRef = has(refScreen.components, type);
    const inBuild = has(buildScreen.components, type);
    if (!inRef && inBuild && provenAbsent(refScreen, type))
      add(
        "forbidden-present",
        BLOCKING,
        type,
        `the reference footage PROVED there is no ${type}; the build has one`,
        `remove the ${type} entirely`,
      );
    if (inRef && !inBuild)
      add(
        "required-absent",
        BLOCKING,
        type,
        `the reference has a ${type}; nothing in the build behaves like one`,
        `add a ${type} that behaves the way the reference's does`,
      );
  }

  // 2 + 3. Pairing, then per-pair agreement.
  const { pairs, unmatchedReference, unmatchedBuild } = matchComponents(
    refScreen.components,
    buildScreen.components,
    cfg,
  );
  for (const r of unmatchedReference) {
    const c = centre(r.box);
    add(
      "component-missing",
      BLOCKING,
      short(r),
      `reference ${r.type} at (${c.x.toFixed(3)}, ${c.y.toFixed(3)}) size ${r.box.w.toFixed(3)}x${r.box.h.toFixed(3)} has no counterpart in the build`,
      `place an element there — label it unknown if its purpose is not established`,
    );
  }
  for (const b of unmatchedBuild) {
    const c = centre(b.box);
    add(
      "component-extra",
      BLOCKING,
      short(b),
      `build ${b.type} at (${c.x.toFixed(3)}, ${c.y.toFixed(3)}) has no counterpart in the reference`,
      `remove it, or move it onto a reference component`,
    );
  }
  const matched = [];
  for (const p of pairs) {
    const d = boxDelta(p.reference.box, p.build.box);
    const item = `${p.reference.id}->${p.build.id}`;
    matched.push({ item, referenceType: p.reference.type, buildType: p.build.type, delta: d });
    if (Math.abs(d.dx) > cfg.posTol || Math.abs(d.dy) > cfg.posTol)
      add(
        "position",
        BLOCKING,
        item,
        `${p.reference.type} sits ${d.dx >= 0 ? "+" : ""}${d.dx} x / ${d.dy >= 0 ? "+" : ""}${d.dy} y from the reference (normalized)`,
        `move it ${d.dy < 0 ? "down" : "up"} ${Math.abs(d.dy).toFixed(3)} and ${d.dx < 0 ? "right" : "left"} ${Math.abs(d.dx).toFixed(3)}`,
      );
    if (Math.abs(d.dw) > cfg.sizeTol || Math.abs(d.dh) > cfg.sizeTol)
      add(
        "size",
        ADVISORY,
        item,
        `${d.dw >= 0 ? "+" : ""}${d.dw} wide / ${d.dh >= 0 ? "+" : ""}${d.dh} tall vs the reference`,
        "resize toward the reference box",
      );
    const untyped = p.reference.type === "unknown" || p.build.type === "unknown";
    if (classOf(p.reference.type) !== classOf(p.build.type))
      add(
        "type",
        untyped ? UNDETERMINED : BLOCKING,
        item,
        untyped
          ? `the analyser could not classify one side (reference ${p.reference.type}, build ${p.build.type}) — this is the instrument declining to decide, not a measured disagreement`
          : `reference behaves as ${p.reference.type}, build behaves as ${p.build.type}`,
        untyped
          ? "carried as undetermined; it neither passes nor blocks"
          : `make it behave like a ${p.reference.type}`,
      );
    const rs = slots(p.reference);
    const bs = slots(p.build);
    if (rs !== null && bs !== null && rs !== bs)
      add(
        "count",
        BLOCKING, // no tolerance: a shelf holding the wrong number is wrong wherever it is
        item,
        `holds ${bs} items; the reference holds ${rs}`,
        `change the capacity to ${rs}`,
      );
    else if (rs !== null && bs === null)
      add(
        "count",
        UNDETERMINED,
        item,
        `the reference counts ${rs} slots here; the build's was not countable (${p.build.countRejected ?? "no count recorded"})`,
        "make the slots individually visible so the count is observable",
      );
  }

  // 4. RELATIONAL order — survives a device with a different aspect ratio.
  for (const inv of orderInversions(pairs, cfg))
    add(
      "order",
      BLOCKING,
      `${inv.above.reference.id}/${inv.below.reference.id}`,
      `the reference draws ${inv.above.reference.type} ABOVE ${inv.below.reference.type}; the build has them the other way round`,
      `restack: ${inv.above.reference.type} above ${inv.below.reference.type}`,
    );

  const refMirrors = mirrorPairCount(refScreen.components);
  const bldMirrors = mirrorPairCount(buildScreen.components);
  if (refMirrors !== bldMirrors)
    add(
      "mirror-pairs",
      BLOCKING,
      "flanking pairs",
      `the reference has ${refMirrors} mirrored pair(s) flanking the centre line; the build has ${bldMirrors}`,
      `place ${refMirrors} pair(s) of elements symmetrically about the centre line at equal height`,
    );

  return { gaps, matched };
}

// SAME ANALYSER IS NOT THE SAME MEASUREMENT. Two recordings of different native
// sizes, run through identical settings, are not measured alike — and both ways that
// can happen were found the hard way here, each after several iterations of chasing
// what looked like a layout defect.
//
//   SCALE. The analyser downsamples to a fixed pixel width, so the same --width
//   over a 1080-wide capture resolves half as finely as over a 576-wide one. Our
//   build was analysed at 0.22 of capture scale against the reference's 0.42, and at
//   that resolution two elements four thousandths of a screen apart cannot be
//   separated: the score fused into the shelf, both were reported missing, and the
//   shelf measured five slots instead of four. At matched scale the same recording
//   resolves the shelf as holding FOUR. A capacity error produced by the measurement
//   is indistinguishable, in the gap list, from a capacity error in the game.
//
//   LETTERBOX. Boxes are normalized against the CROPPED frame. A capture with black
//   bars is cropped and renormalized; one without is not. Ours carried 23 rows of bar
//   at the top and 16 at the bottom against a reference with none, which shifted
//   every measured y up by about 0.046 — larger than the whole position tolerance,
//   applied uniformly to every component on the screen.
//
// Neither is visible in the gap list itself, so the diff says so out loud.
export function comparabilityWarnings(refDoc, buildDoc, { scaleTol = 0.15, barTol = 4 } = {}) {
  const out = [];
  const scale = (d) => {
    const w = d?.analysis?.analysisSize?.w;
    const cap = d?.captureSize?.w;
    return w && cap ? w / cap : null;
  };
  const rs = scale(refDoc);
  const bs = scale(buildDoc);
  if (rs && bs && Math.abs(rs - bs) / Math.max(rs, bs) > scaleTol)
    out.push(
      `analysis scale differs: reference ${rs.toFixed(3)} of capture width, build ${bs.toFixed(3)} — ` +
        `the side analysed more coarsely will lose small components and fuse close ones, which reads as a layout defect. ` +
        `Re-run the coarser side at --width ${Math.round(Math.max(rs, bs) * (bs < rs ? (buildDoc.captureSize?.w ?? 0) : (refDoc.captureSize?.w ?? 0)))}`,
    );
  const bars = (d) => {
    const b = d?.analysis?.crop?.bars ?? {};
    return (b.top ?? 0) + (b.bottom ?? 0) + (b.left ?? 0) + (b.right ?? 0);
  };
  const rb = bars(refDoc);
  const bb = bars(buildDoc);
  if (Math.abs(rb - bb) > barTol)
    out.push(
      `letterbox differs: reference cropped ${rb} bar pixel(s), build ${bb} — boxes are normalized against the CROPPED frame, ` +
        `so a bar on one side only shifts and rescales every coordinate on that side uniformly. Re-record without the bars`,
    );
  return out;
}

export function tally(gaps) {
  const byKind = {};
  const byCategory = {};
  const bySeverity = { [BLOCKING]: 0, [ADVISORY]: 0, [UNDETERMINED]: 0 };
  for (const g of gaps) {
    byKind[g.kind] = (byKind[g.kind] ?? 0) + 1;
    byCategory[g.category] = (byCategory[g.category] ?? 0) + 1;
    bySeverity[g.severity] = (bySeverity[g.severity] ?? 0) + 1;
  }
  return {
    total: gaps.length,
    blocking: bySeverity[BLOCKING],
    advisory: bySeverity[ADVISORY],
    undetermined: bySeverity[UNDETERMINED],
    byCategory,
    byKind,
  };
}

export function diffLayouts(refDoc, buildDoc, opts = {}) {
  // The threshold comes from the REFERENCE document, so every run states the
  // criterion it was scored against and two runs over the same reference are
  // comparable. An explicit posTol/sizeTol still wins, for re-scoring old runs.
  const derived = deriveTolerances(refDoc, opts.role ?? DIFF_DEFAULTS.role);
  if (!derived.ok && opts.posTol === undefined) return { ok: false, reason: derived.reason };
  const cfg = {
    ...DIFF_DEFAULTS,
    posTol: derived.ok ? derived.position : undefined,
    sizeTol: derived.ok ? derived.size : undefined,
    ...opts,
  };
  const refScreen = pickScreen(refDoc, cfg.role);
  const buildScreen = pickScreen(buildDoc, cfg.role);
  if (!refScreen) return { ok: false, reason: `the reference layout has no "${cfg.role}" screen` };
  if (!buildScreen)
    return {
      ok: false,
      reason: `the build recording produced no "${cfg.role}" screen — the clip never showed steady play, so there is nothing to compare`,
    };
  const { gaps, matched } = diffScreens(refScreen, buildScreen, cfg);
  const roles = (d) => (d?.screens ?? []).map((s) => s.role);
  // A side with no board action events has no anchor for any causal test:
  // coincidence, response and fill-after-clear are all measured AGAINST the play
  // area, so when none is found every component collapses to static-chrome or
  // unknown. Reporting the gap count without saying so would present "the analyser
  // could not see the game" as "the layout is wrong in 20 places".
  const warnings = [];
  for (const [side, sc] of [
    ["reference", refScreen],
    ["build", buildScreen],
  ])
    if ((sc.board?.actionEvents ?? 0) === 0)
      warnings.push(
        `${side}: no board action events — no play area was identified, so every behavioural type on that side is unanchored and the type gaps below may describe the analysis rather than the layout`,
      );
  warnings.push(...comparabilityWarnings(refDoc, buildDoc));
  return {
    ok: true,
    phase: "layout-diff",
    role: cfg.role,
    scope: {
      referenceScreen: refScreen.id,
      buildScreen: buildScreen.id,
      referenceComponents: refScreen.components.length,
      buildComponents: buildScreen.components.length,
      referenceSpanS: refScreen.totalS,
      buildSpanS: buildScreen.totalS,
    },
    tolerance: {
      position: cfg.posTol,
      size: cfg.sizeTol,
      derived: derived.ok ? derived : { ok: false, reason: derived.reason },
      overridden: opts.posTol !== undefined,
    },
    counts: tally(gaps),
    warnings,
    gaps,
    matched,
    context: {
      referenceScreenRoles: roles(refDoc),
      buildScreenRoles: roles(buildDoc),
      referenceBoardClears: refScreen.board?.clearEvents ?? 0,
      buildBoardClears: buildScreen.board?.clearEvents ?? 0,
    },
    comparedAt: new Date().toISOString(),
  };
}

export function formatGaps(res) {
  if (!res.ok) return `[X] ${res.reason}`;
  const c = res.counts;
  const cats = Object.entries(c.byCategory)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, n]) => `${k} ${n}`)
    .join(", ");
  const lines = [
    `[${c.blocking === 0 ? "V" : "X"}] layout-diff (${res.role}): ${c.blocking} blocking, ${c.advisory} advisory, ${c.undetermined} undetermined (${c.total} rows)`,
    `    converged when BLOCKING reaches 0. by category: ${cats || "none"}`,
    `    match threshold: position ${res.tolerance.position}, size ${res.tolerance.size}${res.tolerance.overridden ? " (OVERRIDDEN on the command line)" : ""}`,
    `      ${res.tolerance.derived.basis ?? res.tolerance.derived.reason}`,
    `      presence and count carry NO tolerance; a type gap with an unclassified side is undetermined, not a mismatch`,
    `    reference ${res.scope.referenceScreen} (${res.scope.referenceComponents} components) vs build ${res.scope.buildScreen} (${res.scope.buildComponents})`,
  ];
  for (const w of res.warnings ?? []) lines.push(`    [!] ${w}`);
  for (const g of res.gaps)
    lines.push(`    [${g.severity}] ${g.kind} ${g.item}: ${g.detail}\n        fix: ${g.fix}`);
  return lines.join("\n");
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n, d) => {
    const i = argv.indexOf(`--${n}`);
    if (i < 0) return d;
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) {
      console.error(`[X] --${n} needs a value`);
      process.exit(1);
    }
    return v;
  };
  const refPath = flag("reference");
  const buildPath = flag("build");
  for (const [name, p] of [
    ["--reference", refPath],
    ["--build", buildPath],
  ]) {
    if (!p) {
      console.error(`[X] ${name} <path> is required`);
      process.exit(1);
    }
    if (!existsSync(p)) {
      console.error(`[X] ${name}: not found: ${p}`);
      process.exit(1);
    }
  }
  const posTol = flag("pos-tol");
  const res = diffLayouts(
    JSON.parse(readFileSync(refPath, "utf8")),
    JSON.parse(readFileSync(buildPath, "utf8")),
    { role: flag("role", DIFF_DEFAULTS.role), ...(posTol ? { posTol: Number(posTol) } : {}) },
  );
  const out = flag("out");
  if (out) {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify(res, null, 2)}\n`);
  }
  console.log(formatGaps(res));
  process.exit(res.ok && res.counts.blocking === 0 ? 0 : 1);
}
