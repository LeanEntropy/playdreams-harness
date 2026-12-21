#!/usr/bin/env node
// gdd-provenance — every mechanics claim in a footage-derived design document carries
// the channel it came from, or the document does not ship.
//
//   node .playdreams/scripts/gdd-provenance.mjs [--docs docs] [--sections "<regex>"]
//                                               [--forbid "<regex>"] [--json <out>]
//                                               [--measurements <measurements.json>]
//
// THE FAILURE THIS EXISTS FOR. The first footage-derived build's `docs/GDD.md` described a
// DIFFERENT GAME: it carried recovered claims about free-tile feedback and mechanics that
// the running game did not have, while the level topology, the win condition, the tile art
// and the whole power-up model had changed underneath it. Design-doc reconciliation was
// omitted from the first plan entirely and had to be added after review. A design document
// that nobody can tell apart from a plausible one is not a design document.
//
// THE FOUR CHANNELS, and why the distinction is the whole point:
//   [observed]         seen in the footage, with a citation behind it
//   [inferred]         reasoned from what was observed. AN INFERENCE IS NEVER PROMOTED TO A
//                      RULE — the combo reset trigger rested on ONE inferred instance while
//                      time decay and shuffle were refuted, and it is documented as
//                      unresolved rather than written down as behaviour
//   [user-specified]   the director stated it; their words are the evidence
//   [unknown-unfilmed] the footage does not contain it. CARRIED, NEVER QUIETLY FILLED — an
//                      unfilmed element filled to make a document read complete is the exact
//                      failure this lane exists to prevent
//
// WHY IT ASSERTS THE ENUMERATION FIRST. A lint over sections discovered by a heading regex
// reports success in proportion to how badly its discovery broke: rename the headings and a
// document with no provenance anywhere passes with nothing to say. So finding ZERO mechanics
// sections is a FAILURE, not a clean run.
//
// WHAT IT DOES NOT CHECK. Whether a claim is TRUE, whether its citation supports it, or
// whether an [observed] tag is honest. A confidently-cited wrong claim passes every rule
// here. This asserts the channel was declared; reading them is still somebody's job.
import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { ID_IN_TEXT, RULE_REACH, validIds } from "./reference-measurements.mjs";
import { recordsById } from "./reference-measurements-lookup.mjs";

export const SCHEMA_VERSION = 1;

// Canonical, from reference-vocabulary.mjs.
export { PROVENANCE_TAGS as TAGS } from "./reference-vocabulary.mjs";

import { PROVENANCE_TAGS as TAGS } from "./reference-vocabulary.mjs";

// Headings whose content makes claims about MOTION — a transition, an animation, a gesture. A claim
// under one of these (or self-tagged `[observed M-x motion]`) cannot rest on a still frame. ONE list
// so the section vocabulary and the motion test never drift.
export const MOTION_SECTIONS = "animation|transition|motion|gesture";

// Headings whose content makes claims ABOUT THE REFERENCE GAME'S BEHAVIOUR. Overridable,
// because a GDD's headings are the designer's, not ours — but the default list is the one
// that would have caught the real defect. It INCLUDES the motion sections, so a motion heading is
// both audited for provenance and obligated to behavioural/temporal evidence.
export const DEFAULT_SECTIONS = `mechanic|core loop|gameplay|rule|scoring|score|progression|economy|win|loss|lose|fail|control|input|power-?up|booster|state|level|difficulty|physics|camera|${MOTION_SECTIONS}`;

// The measurement id may sit INSIDE the bracket — `[observed M-014]` — the form the failure message
// tells people to write; and a claim may self-declare MOTION with a trailing token — `[observed M-014
// motion]`. The matcher accepts all of `[observed]`, `[observed M-014]`, `[observed M-014 motion]`.
const TAG_RE = new RegExp(`\\[(${TAGS.join("|")})(?:\\s+M-\\d{3,})?(?:\\s+motion)?\\]`, "i");

// A claim is a MOTION claim when it sits under a motion heading OR its own tag carries the `motion`
// token. `tagMatch` is the whole `[observed M-x motion]` substring.
export function isMotionClaim({ heading = "", tagMatch = "", motionRe = null } = {}) {
  return (!!motionRe && motionRe.test(heading)) || /\bmotion\]/i.test(tagMatch);
}
const ANY_TAG_RE = /\[([a-z][a-z-]{2,24})(?:\s+M-\d{3,})?\]/i;
// A claim line: a bullet or a numbered item. Prose paragraphs, tables, code fences and
// headings are deliberately out of scope — a rule that fires on every sentence is a rule
// somebody switches off within a week, and a switched-off lint protects nothing.
const CLAIM_RE = /^\s{0,6}([-*+]|\d+\.)\s+\S/;

export function markdownFiles(root) {
  const out = [];
  const walk = (d) => {
    if (!existsSync(d)) return;
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.toLowerCase().endsWith(".md")) out.push(p);
    }
  };
  if (existsSync(root) && statSync(root).isFile()) out.push(root);
  else walk(root);
  return out.sort();
}

// Split a markdown file into { heading, lines: [{n, text}] } sections.
export function sections(md) {
  const out = [];
  let cur = { heading: "", level: 0, lines: [] };
  let fenced = false;
  md.split(/\r?\n/).forEach((text, i) => {
    if (/^\s*```/.test(text)) fenced = !fenced;
    const h = !fenced && /^(#{1,6})\s+(.*)$/.exec(text);
    if (h) {
      out.push(cur);
      cur = { heading: h[2].trim(), level: h[1].length, lines: [] };
      return;
    }
    cur.lines.push({ n: i + 1, text, fenced });
  });
  out.push(cur);
  return out.filter((s) => s.heading || s.lines.some((l) => l.text.trim()));
}

export function auditMarkdown(
  md,
  file,
  {
    sectionRe,
    forbidRe = null,
    knownIds = null,
    requireLedger = false,
    records = null,
    motionRe = null,
  } = {},
) {
  const problems = [];
  const counts = { sections: 0, claims: 0, tagged: 0, byTag: {}, unknownUnfilmed: 0 };
  for (const t of TAGS) counts.byTag[t] = 0;

  for (const s of sections(md)) {
    if (!sectionRe.test(s.heading)) continue;
    counts.sections++;
    for (const { n, text, fenced } of s.lines) {
      if (fenced || !CLAIM_RE.test(text)) continue;
      counts.claims++;
      const m = TAG_RE.exec(text);
      if (!m) {
        const stray = ANY_TAG_RE.exec(text);
        problems.push(
          `${file}:${n} — mechanics claim under "${s.heading}" carries no provenance tag${
            stray ? ` (found [${stray[1]}], which is not one of them)` : ""
          }. Tag it [${TAGS.join("] / [")}]: ${text.trim().slice(0, 90)}`,
        );
        continue;
      }
      const tag = m[1].toLowerCase();
      // AN [observed] CLAIM MUST NAME THE MEASUREMENT IT RESTS ON. `[observed]` alone
      // asserts "we saw this in the footage" and is unfalsifiable — the first build's
      // GDD carried recovered claims about mechanics the running game did not have, each
      // reading exactly like a measured one. A record id makes the claim traceable to a
      // four-part frame citation, and an id naming nothing is worse than no id at all.
      //
      // requireLedger (reference lane): the design checkpoint ALWAYS supplies the ledger, so
      // "no measurements record on disk" is not the un-engaged null it is for a legacy 2D project —
      // it means the evidence was never normalised before the brief, which is a problem, not a pass.
      if (tag === "observed" && !knownIds && requireLedger) {
        problems.push(
          `${file}:${n} — [observed] with no measurement ledger at .playdreams/var/reference/measurements.json — normalise evidence before the brief: ${text.trim().slice(0, 80)}`,
        );
      } else if (tag === "observed" && knownIds) {
        const cited = text.match(ID_IN_TEXT) ?? [];
        if (!cited.length)
          problems.push(
            `${file}:${n} — [observed] with no measurement id. Cite the record that backs it, e.g. [observed M-014]: ${text.trim().slice(0, 80)}`,
          );
        else {
          const missing = cited.filter((id) => !knownIds.has(id));
          if (missing.length)
            problems.push(
              `${file}:${n} — cites ${missing.join(", ")}, which the measurement record does not contain (or does not validate). An id naming nothing is worse than no id: ${text.trim().slice(0, 70)}`,
            );
          // D5: a MOTION claim (a motion section OR a `[observed M-x motion]` self-tag) must cite a
          // record with a behavioural block or a temporal property — a still frame cannot establish a
          // transition. Engaged only when the records map is supplied (legacy callers skip it).
          if (records && isMotionClaim({ heading: s.heading, tagMatch: m[0], motionRe }))
            for (const id of cited) {
              const rec = records.get(id);
              if (rec && !(RULE_REACH.behavioural(rec) || RULE_REACH.temporal(rec)))
                problems.push(
                  `${file}:${n} — "${text.trim().slice(0, 60)}" is a MOTION claim (section "${s.heading}" / motion token) citing ${id}, which carries no behavioural block and no temporal property — a still frame cannot establish a transition`,
                );
            }
        }
      }
      counts.tagged++;
      counts.byTag[tag]++;
      if (tag === "unknown-unfilmed") counts.unknownUnfilmed++;
    }
  }

  if (forbidRe)
    md.split(/\r?\n/).forEach((text, i) => {
      const hit = forbidRe.exec(text);
      if (hit)
        problems.push(
          `${file}:${i + 1} — forbidden residue vocabulary "${hit[0]}" — a doc describing a game this build is not: ${text.trim().slice(0, 90)}`,
        );
    });

  return { problems, counts };
}

export function auditDocs(root = "docs", opts = {}) {
  const sectionRe = new RegExp(opts.sections ?? DEFAULT_SECTIONS, "i");
  const forbidRe = opts.forbid ? new RegExp(opts.forbid, "i") : null;
  // `null` means the binding is not engaged (no measurement record supplied), so an
  // existing 2D project is not retro-blocked. Supplying the record ENGAGES it.
  const knownIds = opts.measurements ? new Set(validIds(opts.measurements)) : null;
  // The by-id record map engages the D5 motion rule; the section regex it tests against is shared.
  const records = opts.measurements ? recordsById(opts.measurements) : null;
  const motionRe = new RegExp(MOTION_SECTIONS, "i");
  const files = markdownFiles(root);
  const problems = [];
  const counts = {
    files: files.length,
    sections: 0,
    claims: 0,
    tagged: 0,
    unknownUnfilmed: 0,
    byTag: {},
  };
  for (const t of TAGS) counts.byTag[t] = 0;

  if (!files.length)
    return {
      ok: false,
      problems: [
        `no markdown found under ${root} — the GDD is the terminus of every route into a project, and there is nothing here to be the terminus of`,
      ],
      counts,
      files,
    };

  for (const f of files) {
    const r = auditMarkdown(readFileSync(f, "utf8"), f, {
      sectionRe,
      forbidRe,
      knownIds,
      requireLedger: opts.requireLedger === true,
      records,
      motionRe,
    });
    problems.push(...r.problems);
    counts.sections += r.counts.sections;
    counts.claims += r.counts.claims;
    counts.tagged += r.counts.tagged;
    counts.unknownUnfilmed += r.counts.unknownUnfilmed;
    for (const t of Object.keys(counts.byTag)) counts.byTag[t] += r.counts.byTag[t];
  }

  // THE NON-VACUITY ASSERTION, and it runs LAST so its message is the one that stands out.
  // Zero mechanics sections means the discovery broke, not that the document is clean.
  if (counts.sections === 0)
    problems.push(
      `no mechanics section matched /${sectionRe.source}/i across ${files.length} file(s) — a provenance lint that found nothing to check has not checked anything. Either the GDD has no mechanics section (write one) or its headings differ (pass --sections "<regex>").`,
    );
  else if (counts.claims === 0)
    problems.push(
      `${counts.sections} mechanics section(s) matched but they contain NO claim lines (bullets or numbered items) — a mechanics section written entirely as prose is untaggable and unverifiable.`,
    );

  return { ok: problems.length === 0, problems, counts, files };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const r = auditDocs(flag("docs") ?? "docs", {
    sections: flag("sections"),
    forbid: flag("forbid"),
    measurements: flag("measurements"),
  });
  const out = flag("json");
  if (out) {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, JSON.stringify({ schemaVersion: SCHEMA_VERSION, ...r }, null, 2) + "\n");
  }
  if (r.ok) {
    console.log(
      `[gdd-provenance] [V] ${r.counts.tagged}/${r.counts.claims} mechanics claim(s) tagged across ${r.counts.sections} section(s) in ${r.counts.files} file(s)`,
    );
    console.log(
      `[gdd-provenance]     ${Object.entries(r.counts.byTag)
        .filter(([, v]) => v)
        .map(([k, v]) => `${k}=${v}`)
        .join(" ")}`,
    );
    if (r.counts.unknownUnfilmed)
      console.log(
        `[gdd-provenance]     ${r.counts.unknownUnfilmed} claim(s) carried as unknown-unfilmed — REPORTED, not hidden; each is filled at a stated lower rung or not at all`,
      );
    console.log(
      "[gdd-provenance]     gddProvenance: PASS — every mechanics claim declares its CHANNEL; no claim about whether any of them is TRUE",
    );
  } else {
    console.error(`[gdd-provenance] [X] ${r.problems.length} problem(s):`);
    for (const p of r.problems) console.error(`  - ${p}`);
  }
  process.exit(r.ok ? 0 : 1);
}
