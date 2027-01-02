import assertNode from "node:assert";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  auditDocs,
  auditMarkdown,
  DEFAULT_SECTIONS,
  MOTION_SECTIONS,
  sections,
  TAGS,
} from "./gdd-provenance.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const RE = new RegExp(DEFAULT_SECTIONS, "i");
const md = (s) => auditMarkdown(s, "GDD.md", { sectionRe: RE });

// THE FROZEN BAD DOCUMENT, in the shape the first footage-derived build actually left it:
// a mechanics section whose claims are indistinguishable from plausible invention, plus the
// template's own vocabulary describing a game this build is not.
const BAD = `# GDD

## Core loop

- A tapped tile needs its own free slot before any match is looked for.
- The combo resets when the player makes a rejected tap.
- Power-ups start at 3 charges and persist across a level change.

## Art direction

- The palette is warm greens.
`;

const GOOD = `# GDD

## Core loop

- A tapped tile needs its own free slot before any match is looked for. [observed]
- The combo reset trigger is unresolved. [inferred]
- Behaviour at zero charges. [unknown-unfilmed]
- The target device class. [user-specified]

## Art direction

- The palette is warm greens.
`;

test("the frozen bad GDD FAILS, naming every untagged mechanics claim", () => {
  const r = md(BAD);
  assert.equal(r.problems.length, 3);
  assert.equal(r.counts.claims, 3, "only the mechanics section's claims are in scope");
  assert.equal(r.counts.tagged, 0);
  for (const p of r.problems) assert.match(p, /carries no provenance tag/);
  assert.match(r.problems[0], /GDD\.md:5/, "the problem cites its line");
});

test("the fixed GDD PASSES, and each channel is counted separately", () => {
  const r = md(GOOD);
  assert.deepEqual(r.problems, []);
  assert.equal(r.counts.claims, 4);
  assert.equal(r.counts.tagged, 4);
  assert.equal(r.counts.byTag.observed, 1);
  assert.equal(r.counts.byTag.inferred, 1);
  assert.equal(r.counts.byTag["unknown-unfilmed"], 1);
  assert.equal(r.counts.byTag["user-specified"], 1);
  assert.equal(r.counts.unknownUnfilmed, 1, "carried entries are REPORTED, never hidden");
});

test("a non-mechanics section is out of scope — a lint that fires everywhere gets switched off", () => {
  assert.equal(md("## Art direction\n\n- warm greens\n").counts.claims, 0);
  assert.equal(md("## Marketing\n\n- a trailer\n").counts.sections, 0);
});

test("a stray bracket tag is reported as what it is, not accepted as provenance", () => {
  const r = md("## Rules\n\n- The board auto-scales. [measured]\n");
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0], /found \[measured\], which is not one of them/);
});

test("code fences and headings are never claims", () => {
  const r = md("## Rules\n\n```\n- not a claim\n```\n\n- a claim [observed]\n");
  assert.equal(r.counts.claims, 1);
  assert.deepEqual(r.problems, []);
});

test("forbidden residue vocabulary is reported with its line", () => {
  const r = auditMarkdown("## Rules\n\n- 144 tiles per board [observed]\n", "GDD.md", {
    sectionRe: RE,
    forbidRe: /144 tiles|match_time|garden|temple|dragon/i,
  });
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0], /forbidden residue vocabulary "144 tiles"/);
});

// C3 — assert the ENUMERATION before the property. Rename the headings and a document with
// no provenance anywhere would otherwise pass with nothing to say.
test("finding ZERO mechanics sections is a FAILURE, not a clean run", () => {
  const dir = makeTempDir("gdd-prov-");
  writeFileSync(join(dir, "GDD.md"), "# GDD\n\n## Vibes\n\n- it feels nice\n");
  const r = auditDocs(dir);
  assert.equal(r.ok, false);
  assert.match(r.problems.at(-1), /has not checked anything/);
  // ...and a custom --sections regex reaches it
  const r2 = auditDocs(dir, { sections: "vibes" });
  assert.equal(r2.counts.sections, 1);
  assert.match(r2.problems[0], /carries no provenance tag/);
});

test("a mechanics section written entirely as prose is reported as untaggable", () => {
  const dir = makeTempDir("gdd-prov-");
  writeFileSync(
    join(dir, "GDD.md"),
    "## Core loop\n\nThe player taps a tile and it goes to the tray.\n",
  );
  const r = auditDocs(dir);
  assert.equal(r.ok, false);
  assert.match(r.problems.at(-1), /NO claim lines/);
});

test("an ABSENT docs tree is blocked, never all-clear", () => {
  const r = auditDocs(join(tmpdir(), "no-such-docs-tree-" + Date.now()));
  assert.equal(r.ok, false);
  assert.match(r.problems[0], /nothing here to be the terminus of/);
});

test("it walks docs/features/ as well as the GDD", () => {
  const dir = makeTempDir("gdd-prov-");
  writeFileSync(join(dir, "GDD.md"), GOOD);
  mkdirSync(join(dir, "features"));
  writeFileSync(join(dir, "features", "powerups.md"), "## Power-ups\n\n- three charges\n");
  const r = auditDocs(dir);
  assert.equal(r.ok, false);
  assert.equal(r.counts.files, 2);
  assert.match(r.problems[0], /powerups\.md:3/);
});

test("the channels are the ones the method names (+ extracted, from a reference teardown)", () => {
  assert.deepEqual(TAGS, [
    "observed",
    "inferred",
    "user-specified",
    "unknown-unfilmed",
    "extracted",
  ]);
  assertNode.ok(sections("# A\n\n## B\n\nx\n").some((s) => s.heading === "B"));
});

// ── constants bind to measurement records (2026-08-11) ───────────────────────
// `[observed]` alone is unfalsifiable: the first build's GDD carried recovered claims
// about mechanics the running game did not have, each reading exactly like a measured
// one. A record id makes the claim traceable to a four-part frame citation.

const MEAS = (dir, ids) => {
  const p = join(dir, "measurements.json");
  writeFileSync(
    p,
    JSON.stringify({
      measurements: ids.map((id) => ({
        id,
        what: "a measured thing",
        value: 1,
        kind: "count",
        citation: { clip: "clip1", frame: 2661, extraction: "clip1-native-30fps", fps: 30 },
        evidenceImage: `evidence/${id}.png`,
      })),
    }),
  );
  return p;
};

test("FIRES: [observed] with no measurement id, once the record is supplied", () => {
  const dir = makeTempDir("gdd-bind-");
  writeFileSync(join(dir, "GDD.md"), "## Core loop\n\n- The tray holds four tiles. [observed]\n");
  const meas = MEAS(dir, ["M-001"]);
  assert.equal(
    auditDocs(dir).ok,
    true,
    "the id rule is OFF until a record is supplied — no project is retro-blocked",
  );
  const r = auditDocs(dir, { measurements: meas });
  assert.equal(r.ok, false);
  assert.match(r.problems[0], /\[observed\] with no measurement id/);
  assert.match(r.problems[0], /e\.g\. \[observed M-014\]/);
});

test("FIRES: an id the record does not contain is worse than no id", () => {
  const dir = makeTempDir("gdd-bind-");
  writeFileSync(
    join(dir, "GDD.md"),
    "## Core loop\n\n- The tray holds four tiles. [observed M-999]\n",
  );
  const r = auditDocs(dir, { measurements: MEAS(dir, ["M-001"]) });
  assert.equal(r.ok, false);
  assert.match(r.problems[0], /cites M-999, which the measurement record does not contain/);
});

test("PASSES: a cited id that exists and validates", () => {
  const dir = makeTempDir("gdd-bind-");
  writeFileSync(
    join(dir, "GDD.md"),
    "## Core loop\n\n- The tray holds four tiles. [observed M-001]\n",
  );
  const r = auditDocs(dir, { measurements: MEAS(dir, ["M-001"]) });
  assert.deepEqual(r.problems, []);
  assert.equal(r.ok, true);
});

test("the binding applies to [observed] only — the other channels are not measurements", () => {
  const dir = makeTempDir("gdd-bind-");
  writeFileSync(
    join(dir, "GDD.md"),
    "## Core loop\n\n- Reset is unresolved. [inferred]\n- Device class. [user-specified]\n- Zero charges. [unknown-unfilmed]\n",
  );
  assert.equal(auditDocs(dir, { measurements: MEAS(dir, ["M-001"]) }).ok, true);
});

test("[extracted] (a reference-teardown finding) is an accepted channel, counted like the others", () => {
  const dir = makeTempDir("gdd-extracted-");
  writeFileSync(join(dir, "GDD.md"), "## Core loop\n\n- The tray holds four slots. [extracted]\n");
  const r = auditDocs(dir, { measurements: MEAS(dir, ["M-001"]) });
  assert.deepEqual(r.problems, []);
  assert.equal(r.counts.byTag.extracted, 1);
});

test("a malformed measurement record backs NOTHING, so every [observed] fails", () => {
  const dir = makeTempDir("gdd-bind-");
  writeFileSync(join(dir, "GDD.md"), "## Core loop\n\n- The tray holds four. [observed M-001]\n");
  const p = join(dir, "measurements.json");
  writeFileSync(p, JSON.stringify({ measurements: [{ id: "M-001" }] })); // invalid record
  const r = auditDocs(dir, { measurements: p });
  assert.equal(r.ok, false);
  assert.match(r.problems[0], /does not contain \(or does not validate\)/);
});

// ── Task 1.8 (D5): a MOTION claim needs behavioural or temporal evidence ──────────────────────────
test("motion claims (dedicated section OR `motion` token) need a behavioural/temporal record; static claims under Controls do not", () => {
  const records = new Map([
    ["M-001", { kind: "layout" }],
    ["M-002", { kind: "layout", behavioural: { claim: "x" } }],
    ["M-003", { kind: "structure", temporalProperty: "depth" }],
  ]);
  const opts = {
    sectionRe: new RegExp(DEFAULT_SECTIONS, "i"),
    knownIds: new Set(records.keys()),
    records,
    motionRe: new RegExp(MOTION_SECTIONS, "i"),
  };
  const anim = auditMarkdown(
    "# Animation\n- the piece slides into the column over 300 ms [observed M-001]\n- the column collapses [observed M-002]\n",
    "GDD.md",
    opts,
  );
  assert.equal(anim.problems.length, 1);
  assert.match(anim.problems[0], /MOTION claim.*M-001.*no behavioural block/);
  const ctrl = auditMarkdown(
    "# Controls\n- the tray sits at the bottom, 7 slots wide [observed M-001]\n- a tap moves the piece [observed M-001 motion]\n- levels are 3 ranks deep [observed M-003]\n",
    "GDD.md",
    opts,
  );
  assert.equal(ctrl.problems.length, 1, "only the claim that declared itself motion is obligated");
  assert.match(ctrl.problems[0], /M-001/);
  assert.equal(
    auditMarkdown("# Transition\n- x [observed M-003]\n", "GDD.md", opts).problems.length,
    0,
    "a temporal record satisfies a motion claim",
  );
});
