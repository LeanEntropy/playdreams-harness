#!/usr/bin/env node
// reference-absence — the ABSENCE LIST and the COVERAGE ARGUMENTS, as a gate.
//
//   node .playdreams/scripts/reference-absence.mjs --file <absence-list.json> [--json <out>]
//                                                  [--no-further-footage]
//   node .playdreams/scripts/reference-absence.mjs --template            # print an empty one
//
// THE TWO FAILURES THIS EXISTS FOR.
//
//  1. THE ABSENCE LIST WAS NEVER A DELIVERABLE. The first footage-derived build
//     invented tray capacity, full-tray behaviour, the termination rules, the level
//     layout and the combo window, because the one supplied video never showed them.
//     That was a COVERAGE failure, not a method failure — and the fix is not "look
//     harder", it is "say what is missing, classify why, and ask for the shot BEFORE
//     production starts". A coverage limit is answered by new footage and by nothing
//     else, which makes the absence list a deliverable equal in value to the
//     extractions: it is the shot list for the next recording.
//
//  2. "NOT FOUND" WAS TREATED AS "NOT THERE". A tile must be uncovered to be tapped,
//     and a completed level means every tile was tapped, therefore every face was
//     fully visible on camera at some moment. That argument converted a search into a
//     guarantee. Without one, "we looked and did not find it" is an unproven claim
//     wearing a fact's clothes. DERIVING the argument is judgement and is not
//     automatable. REQUIRING one is, and that is what this script does.
//
// THE FOUR LIMIT KINDS. Only the first two are fixed by looking harder or by filming:
//   resolution    — better pixels fix it (sharpen the analysis, a closer clip)
//   coverage      — the frames sampled could never have contained it; NEW FOOTAGE, and
//                   nothing else, closes it. These are the shot list.
//   unfilmed      — the element exists but this recording never showed it; it is
//                   carried as `unknown-unfilmed` and filled at a stated lower rung
//   observability — no footage at ANY length or quality settles it (absolute world
//                   scale, collision shapes, absolute mass, solver configuration,
//                   skeleton topology). These must NEVER enter the shot list, because
//                   there is no shot. Research with a cited source, or `[assumed]`.
//
// WHAT THIS DOES NOT DO. It does not decide whether a coverage argument is SOUND —
// that is judgement, and a plausible-sounding wrong argument passes every check here.
// It asserts that one was written, that it names a rule and a discharging event, and
// that its citation is unambiguous. Read the arguments; do not trust the exit code to
// have read them for you.
import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";

export const SCHEMA_VERSION = 1;

// Where the list lives. Owned here, beside the validator, because three modules now read
// it and a fourth copy of the string is how two of them end up reading different files.
export const ABSENCE_LIST = ".playdreams/var/reference/absence-list.json";

// Canonical, from reference-vocabulary.mjs — re-exported so callers keep one import.
export { DISPOSITIONS, LIMIT_KINDS } from "./reference-vocabulary.mjs";

import { DISPOSITIONS, LIMIT_KINDS } from "./reference-vocabulary.mjs";

// TWO SEPARATE STATES, because conflating them is how "production halts on unresolved
// coverage" became untrue while reading as true.
//
//   productionMayStart — false while any LOAD-BEARING coverage gap is unresolved
//   mayClaimComplete   — false while any gap is anything but `supplied`
//
// The first version of this file blocked only `disposition: "open"`, so `requested`
// unlocked production — asking for a clip and then building anyway, which is the
// original failure with an extra step. ASKING IS NOT ANSWERING. Only footage actually
// arriving resolves a coverage gap; the two ways out that are not footage
// (`declined-by-user`, `no-further-footage-possible`) require an explicit, recorded
// SCOPE REDUCTION naming the claims or features being dropped — because a build that
// proceeds without the evidence must proceed without the thing the evidence was for.
export const RESOLVING_DISPOSITIONS = ["supplied"];
export const SCOPE_REDUCIBLE_DISPOSITIONS = ["declined-by-user", "no-further-footage-possible"];

// Is this coverage gap resolved for the purpose of STARTING production?
export function coverageResolved(g) {
  if (RESOLVING_DISPOSITIONS.includes(g?.disposition)) return true;
  if (!SCOPE_REDUCIBLE_DISPOSITIONS.includes(g?.disposition)) return false;
  const sr = g?.scopeReduction;
  return typeof sr === "string" && sr.trim().length > 0;
}

class AbsenceError extends Error {}

// ── the citation contract (A8) ───────────────────────────────────────────────
// A frame reference is (clip, index, extraction, fps) and is AMBIGUOUS without all
// four. Two extractions of one clip using the same `f_####` names put a supervisor and
// a builder on different images while both citations read as correct, and the builder
// then published a confident, wrong causal story that survived a round of review. A
// bare `f_0040` is not a weak citation; it is not a citation.
export function citationProblems(c, where) {
  const p = [];
  if (!c || typeof c !== "object") return [`${where}: no frame citation`];
  for (const k of ["clip", "frame", "extraction", "fps"])
    if (c[k] === undefined || c[k] === null || c[k] === "")
      p.push(
        `${where}: citation is missing "${k}" — a frame reference is (clip, frame, extraction, fps) and is ambiguous without all four`,
      );
  return p;
}

// ── the absence-rate lint (A3) ───────────────────────────────────────────────
// "Absent" always means "absent AT THE SWEEP RATE". A 1 fps dump once concluded there
// was no title screen; it is 1.96 s long. The whole inter-level transition is one
// frame. So a claim of absence must carry the rate it was measured at, in its own text.
const ABSENCE_RE =
  /\b(absent|never appears?|never seen|not present|does not appear|no .{0,24}anywhere|nowhere in the footage)\b/i;
const RATE_RE = /\b(\d+(\.\d+)?\s*fps|native rate|native-rate|at the sweep rate)\b/i;

export function absenceRateProblems(text, where) {
  if (typeof text !== "string" || !ABSENCE_RE.test(text)) return [];
  if (RATE_RE.test(text)) return [];
  return [
    `${where}: claims absence without a rate qualifier — "absent" always means "absent at the sweep rate". Write the rate into the claim (e.g. "absent at 30 fps over the native-rate extraction").`,
  ];
}

// An `observability` gap may not carry a shot request — no footage settles it, so there is no
// shot to ask for. But the citation contract simultaneously REQUIRES a remedy to name the clip it
// looked at, and a bare `\bclips?\b` matches the identifier `clip-01` (the hyphen is a word
// boundary), so the two rules contradicted each other: on a real run six remedies were rewritten
// to dodge a ban that was firing on the citation, not on the request. Clip IDENTIFIERS are
// stripped before the ban is applied — naming where you looked is evidence, asking for new
// footage is the thing being banned.
const CLIP_ID_RE = /\bclips?[-_ ]?\d+[a-z]*\b/gi;
const SHOT_REQUEST_RE = /\bre-?films?\b|\bfilm\b|\bclips?\b|\brecord\b|\bshots?\b/i;

export function asksForAShot(remedy) {
  return SHOT_REQUEST_RE.test(String(remedy ?? "").replace(CLIP_ID_RE, " "));
}

// ── the verdict ──────────────────────────────────────────────────────────────
export function absenceVerdict(doc, ctx = {}) {
  const problems = [];
  const blockers = [];
  const notes = [];
  if (!doc || typeof doc !== "object")
    return {
      ok: false,
      productionMayStart: false,
      mayClaimComplete: false,
      problems: ["no absence list — production may not start without one"],
      blockers: [],
      notes,
      counts: {},
    };

  // C3 — ASSERT THE ENUMERATION BEFORE THE PROPERTY. Without this a check reports
  // success in proportion to how badly its discovery broke: an empty screens list and
  // an empty families list would sail through every per-item rule below.
  const screens = Array.isArray(doc.screens) ? doc.screens : [];
  const families = Array.isArray(doc.families) ? doc.families : [];
  const gaps = Array.isArray(doc.gaps) ? doc.gaps : [];
  if (!screens.length)
    problems.push(
      "screens[] is empty — the screen inventory is the enumeration every absence claim is made against, and a check over an empty set passes vacuously",
    );
  if (!families.length)
    problems.push(
      "families[] is empty — every element family the build will produce art for needs a row, or the coverage-argument requirement measures nothing",
    );

  if (!doc.sweepFps)
    problems.push(
      "sweepFps is not recorded — every absence claim in this document inherits it, and without it none of them mean anything",
    );
  if (!doc.extraction)
    problems.push(
      "extraction is not recorded — two frame sets with the same f_#### naming are indistinguishable, and that has already put two agents on different images",
    );

  for (const [i, s] of screens.entries()) {
    const where = `screens[${i}]${s?.id ? ` (${s.id})` : ""}`;
    if (!s?.id) problems.push(`${where}: no id`);
    problems.push(...citationProblems(s?.citation, where));
    problems.push(...absenceRateProblems(s?.note ?? "", where));
  }

  const byKind = Object.fromEntries(LIMIT_KINDS.map((k) => [k, 0]));
  for (const [i, g] of gaps.entries()) {
    const where = `gaps[${i}]${g?.id ? ` (${g.id})` : ""}`;
    if (!g?.id) problems.push(`${where}: no id`);
    if (!g?.question) problems.push(`${where}: no question — a gap with no question is a mood`);
    if (!LIMIT_KINDS.includes(g?.limitKind)) {
      problems.push(
        `${where}: limitKind must be one of ${LIMIT_KINDS.join(" | ")} — classifying it is what decides whether looking harder, filming, or neither can close it`,
      );
    } else byKind[g.limitKind]++;
    if (!DISPOSITIONS.includes(g?.disposition))
      problems.push(`${where}: disposition must be one of ${DISPOSITIONS.join(" | ")}`);
    if (!g?.remedy)
      problems.push(`${where}: no remedy — a gap report that names no remedy is a complaint`);
    problems.push(...absenceRateProblems(`${g?.question ?? ""} ${g?.remedy ?? ""}`, where));

    // A COVERAGE gap defaults to load-bearing: fail closed. Marking one otherwise is
    // allowed and must carry its reason, so "this one does not matter" is a recorded
    // decision rather than an omission.
    if (g?.limitKind === "coverage") {
      const loadBearing = g.loadBearing !== false;
      if (!loadBearing && !g.notLoadBearingBecause)
        problems.push(
          `${where}: marked loadBearing:false with no notLoadBearingBecause — say why this gap cannot affect the build, or leave it load-bearing`,
        );
      if (loadBearing && !coverageResolved(g))
        blockers.push(
          `${where}: coverage gap "${g.id}" is ${g.disposition ?? "unrecorded"} — production may not start. ` +
            (g.disposition === "requested"
              ? "ASKING IS NOT ANSWERING: this unblocks when the footage actually arrives (disposition: supplied)."
              : SCOPE_REDUCIBLE_DISPOSITIONS.includes(g.disposition)
                ? "To build without it, record `scopeReduction` naming the claims or features you are dropping — the build proceeds without the thing the evidence was for."
                : "New footage, and nothing else, closes a coverage gap. Request the shot before production starts.") +
            ` Remedy: ${g.remedy ?? "(none recorded)"}`,
        );
    }
    if (g?.limitKind === "observability" && asksForAShot(g?.remedy ?? ""))
      problems.push(
        `${where}: an OBSERVABILITY-limited gap must NOT carry a shot request — no footage at any length settles it. The two honest routes are research with a cited source, or an [assumed] declaration with its consequence written beside it.`,
      );
  }

  for (const [i, f] of families.entries()) {
    const where = `families[${i}]${f?.id ? ` (${f.id})` : ""}`;
    if (!f?.id) problems.push(`${where}: no id`);
    const arg = f?.coverageArgument;
    const none = f?.noArgument;
    if (!arg && !none) {
      problems.push(
        `${where}: neither a coverageArgument NOR an explicit noArgument. State the rule the game's own mechanics enforce that guarantees the camera saw this family (e.g. "a tile must be uncovered to be tapped, and a completed level means every tile was tapped"), name the event that discharges it, and cite the frame — or record noArgument saying plainly that none exists, in which case "not found" stays unproven rather than becoming a fact.`,
      );
      continue;
    }
    if (arg && none)
      problems.push(`${where}: has BOTH a coverageArgument and a noArgument — pick one`);
    if (!arg) continue;
    if (!arg.rule)
      problems.push(
        `${where}: coverageArgument.rule missing — which of the game's OWN rules forces the camera to have seen this?`,
      );
    if (!arg.dischargingEvent)
      problems.push(
        `${where}: coverageArgument.dischargingEvent missing — which observed event discharges the argument (a cleared level, a completed run, an emptied inventory)?`,
      );
    problems.push(...citationProblems(arg.citation, `${where}.coverageArgument`));
  }

  if (ctx.footageObtainable === false && byKind.coverage)
    notes.push(
      `${byKind.coverage} coverage-limited gap(s) and no further footage is obtainable — every one of them is PERMANENT. mayClaimComplete stays false for the life of this project; lead the intake report with that rather than burying it.`,
    );

  const ok = problems.length === 0;
  return {
    ok,
    // A well-formed document is necessary and NOT sufficient: production also needs
    // every load-bearing coverage gap resolved.
    productionMayStart: ok && blockers.length === 0,
    // Only footage actually supplied lets a project claim completeness. Everything
    // else — declined, unobtainable, unfilmed, unobservable — is a permanent hole in
    // what this build can honestly say about itself.
    mayClaimComplete: ok && gaps.every((g) => g?.disposition === "supplied"),
    problems,
    blockers,
    notes,
    counts: {
      screens: screens.length,
      families: families.length,
      gaps: gaps.length,
      byLimitKind: byKind,
      unresolvedCoverage: gaps.filter(
        (g) => g?.limitKind === "coverage" && g.loadBearing !== false && !coverageResolved(g),
      ).length,
      scopeReductions: gaps.filter(
        (g) => typeof g?.scopeReduction === "string" && g.scopeReduction.trim(),
      ).length,
      coverageArguments: families.filter((f) => f?.coverageArgument).length,
      familiesWithoutArgument: families.filter((f) => f?.noArgument).length,
    },
  };
}

export const TEMPLATE = {
  schemaVersion: SCHEMA_VERSION,
  sweepFps: null,
  extraction: null,
  screens: [
    {
      id: "gameplay",
      citation: { clip: null, frame: null, extraction: null, fps: null },
      note: "",
    },
  ],
  gaps: [
    {
      id: "example-gap",
      question: "what does the game do when the holding row is full?",
      limitKind: "coverage",
      remedy: "film the limiting resource hitting its limit and what the game does next",
      disposition: "open",
    },
  ],
  families: [
    {
      id: "example-family",
      coverageArgument: {
        rule: "",
        dischargingEvent: "",
        citation: { clip: null, frame: null, extraction: null, fps: null },
      },
    },
  ],
};

export function readAbsenceList(path) {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new AbsenceError(`${path} is not valid JSON: ${e.message}`);
  }
}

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
  const path = flag("file") ?? ABSENCE_LIST;
  try {
    const doc = readAbsenceList(path);
    const ctx = { footageObtainable: argv.includes("--no-further-footage") ? false : undefined };
    const v = { ...absenceVerdict(doc, ctx), file: path };
    const out = flag("json");
    if (out) {
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, JSON.stringify(v, null, 2) + "\n");
    }
    if (v.problems.length) {
      console.error(`[absence] [X] ${v.problems.length} problem(s) in ${path}:`);
      for (const p of v.problems) console.error(`  - ${p}`);
    }
    if (v.blockers.length) {
      console.error(
        `[absence] [X] production may NOT start — ${v.blockers.length} unresolved load-bearing coverage gap(s):`,
      );
      for (const b of v.blockers) console.error(`  - ${b}`);
    }
    if (v.productionMayStart) {
      console.log(
        `[absence] [V] ${v.counts.screens} screen(s), ${v.counts.gaps} gap(s), ${v.counts.families} family/families — ${v.counts.coverageArguments} coverage argument(s), ${v.counts.familiesWithoutArgument} family/families recorded as having NONE`,
      );
      console.log(
        `[absence]     by limit kind: ${LIMIT_KINDS.map((k) => `${k}=${v.counts.byLimitKind[k]}`).join(" ")}` +
          (v.counts.scopeReductions ? ` · ${v.counts.scopeReductions} scope reduction(s)` : ""),
      );
      console.log(
        `[absence]     productionMayStart: PASS · mayClaimComplete: ${v.mayClaimComplete ? "true" : "FALSE"} — the list is complete and every load-bearing coverage gap is resolved; it makes NO claim that any argument is SOUND`,
      );
    }
    for (const n of v.notes) console.error(`[absence] NOTE: ${n}`);
    process.exit(v.productionMayStart ? 0 : 1);
  } catch (e) {
    console.error(`[X] ${e.message}`);
    process.exit(1);
  }
}
