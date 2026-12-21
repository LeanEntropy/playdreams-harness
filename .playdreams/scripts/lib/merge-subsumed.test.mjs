import assert from "node:assert/strict";
import { test } from "node:test";
import { DIFF_CELL_CAP } from "./line-diff.mjs";
import { containsTheirs, duplicatedBlocks } from "./merge-subsumed.mjs";

// A false "already merged" silently drops an upstream change, so every case below that is not
// provably "ours holds theirs at its location" must fail.
const txt = (lines) => `${lines.join("\n")}\n`;

const BASE = [
  "export function alpha() {",
  "  const a = load();",
  "  return a;",
  "}",
  "",
  "export function beta() {",
  "  const b = fetchIt();",
  "  return b;",
  "}",
  "",
  "export function gamma() {",
  "  return 3;",
  "}",
];

// theirs: an added line in alpha, an edited line in beta, a deleted line in gamma's neighbour.
const THEIRS = [
  "export function alpha() {",
  "  const a = load();",
  "  audit(a);",
  "  return a;",
  "}",
  "",
  "export function beta() {",
  "  const b = fetchIt({ retry: true });",
  "  return b;",
  "}",
  "",
  "export function gamma() {",
  "  return 3;",
  "}",
];

test("pass: a stale base plus local patches, upstream's change present at its location", () => {
  const ours = [
    "// project header",
    ...THEIRS.slice(0, 11),
    "  log('gamma');",
    ...THEIRS.slice(11),
    "export function delta() {",
    "  return 4;",
    "}",
  ];
  const r = containsTheirs({ ours: txt(ours), base: txt(BASE), theirs: txt(THEIRS) });
  assert.equal(r.ok, true, r.why);
  assert.equal(r.hunks, 2);
});

test("pass: CRLF ours is compared LF-normalised", () => {
  const ours = txt(THEIRS).replace(/\n/g, "\r\n");
  assert.equal(containsTheirs({ ours, base: txt(BASE), theirs: txt(THEIRS) }).ok, true);
});

test("pass: an upstream deletion that ours also made", () => {
  const theirs = BASE.filter((l) => l !== "  const b = fetchIt();");
  const ours = [...theirs, "// local tail"];
  assert.equal(containsTheirs({ ours: txt(ours), base: txt(BASE), theirs: txt(theirs) }).ok, true);
});

test("fail: no upstream change at all (zero hunks)", () => {
  const r = containsTheirs({ ours: txt(BASE), base: txt(BASE), theirs: txt(BASE) });
  assert.equal(r.ok, false);
});

test("fail: a real new upstream line ours does not have", () => {
  const ours = [...BASE.slice(0, 6), "  const b = fetchIt({ retry: true });", ...BASE.slice(7)];
  const r = containsTheirs({ ours: txt(ours), base: txt(BASE), theirs: txt(THEIRS) });
  assert.equal(r.ok, false);
  assert.match(r.why, /hunk/);
});

test("fail: upstream deleted a line ours still has", () => {
  const theirs = BASE.filter((l) => l !== "  const b = fetchIt();");
  const ours = [...BASE, "// local tail"];
  assert.equal(containsTheirs({ ours: txt(ours), base: txt(BASE), theirs: txt(theirs) }).ok, false);
});

test("fail: the two-function case (upstream adds beta's block to alpha, project edits beta)", () => {
  const base = [
    "function alpha() {",
    "  start();",
    "}",
    "function beta() {",
    "  if (!ready) {",
    "    warmUp();",
    "  }",
    "  start();",
    "}",
  ];
  const theirs = [
    "function alpha() {",
    "  if (!ready) {",
    "    warmUp();",
    "  }",
    "  start();",
    "}",
    ...base.slice(3),
  ];
  const ours = [...base.slice(0, 7), "  startFast();", "}"];
  // A naive search finds every added line in ours (inside beta) — the anchored check must not.
  for (const l of theirs) assert.ok(ours.includes(l) || l === "  start();");
  const r = containsTheirs({ ours: txt(ours), base: txt(base), theirs: txt(theirs) });
  assert.equal(r.ok, false);
  // Control: once alpha really holds the block, the same beta edit no longer blocks the pass.
  const merged = [...theirs.slice(0, 10), "  startFast();", "}"];
  assert.equal(
    containsTheirs({ ours: txt(merged), base: txt(base), theirs: txt(theirs) }).ok,
    true,
  );
});

test("fail: a lone `}` addition, even when ours has one in the same place", () => {
  const base = ["function f() {", "  if (x) {", "    go();", "  stop();", "}"];
  const theirs = ["function f() {", "  if (x) {", "    go();", "  }", "  stop();", "}"];
  const elsewhere = ["function f() {", "  if (x) {", "    go();", "  stop();", "}", "}"];
  for (const ours of [elsewhere, theirs]) {
    const r = containsTheirs({ ours: txt(ours), base: txt(base), theirs: txt(theirs) });
    assert.equal(r.ok, false, JSON.stringify(ours));
  }
});

test("fail: an anchor line edited locally", () => {
  // The hunk in alpha is anchored by "  const a = load();" — ours rewrote that line.
  const ours = [...THEIRS];
  ours[1] = "  const a = loadCached();";
  const r = containsTheirs({ ours: txt(ours), base: txt(BASE), theirs: txt(THEIRS) });
  assert.equal(r.ok, false);
  assert.match(r.why, /anchor/);
});

test("fail: a trivial anchor not pinned to a real line in ours", () => {
  // The hunk's anchors are a blank line and "}", and ours put a local line between them and
  // their real neighbours, so the blank and "}" could be any blank and "}".
  const base = ["a();", "}", "", "b();"];
  const theirs = ["a();", "}", "added();", "", "b();"];
  const ours = ["a();", "x();", "}", "added();", "", "y();", "b();"];
  const r = containsTheirs({ ours: txt(ours), base: txt(base), theirs: txt(theirs) });
  assert.equal(r.ok, false);
  assert.match(r.why, /anchor/);
});

test("fail: over-cap input", () => {
  const n = Math.ceil(Math.sqrt(DIFF_CELL_CAP)) + 1;
  const base = Array.from({ length: n }, (_, i) => `a${i}`);
  const theirs = Array.from({ length: n }, (_, i) => `b${i}`);
  const r = containsTheirs({ ours: txt(theirs), base: txt(base), theirs: txt(theirs) });
  assert.equal(r.ok, false);
  assert.match(r.why, /cap/);
});

const BLOCK = Array.from({ length: 9 }, (_, i) => `  wireStudioPanel(${i});`);

test("duplicatedBlocks: the studio.js case (one block applied twice) is flagged", () => {
  const head = ["function init() {", "  boot();"];
  const tail = ["  ready();", "}", "function later() {", "  return 1;", "}"];
  const ours = [...head, ...BLOCK, ...tail]; // the project hand-applied the block
  const theirs = [...head, ...tail.slice(0, 2), "function later() {", ...BLOCK, "  return 1;", "}"];
  const merged = [...head, ...BLOCK, ...tail.slice(0, 3), ...BLOCK, "  return 1;", "}"];
  const out = duplicatedBlocks({ merged: txt(merged), ours: txt(ours), theirs: txt(theirs) });
  assert.equal(out.length, 1);
  assert.equal(out[0].merged, 2);
  assert.deepEqual(out[0].lines, BLOCK);
});

test("duplicatedBlocks: identical independent additions to two functions are flagged (pinned)", () => {
  // Accepted fail-closed cost: legitimate parallel identical additions go to manual review.
  const base = ["function f() {", "}", "function g() {", "}"];
  const ours = [base[0], ...BLOCK, ...base.slice(1)];
  const theirs = [...base.slice(0, 3), ...BLOCK, base[3]];
  const merged = [base[0], ...BLOCK, base[1], base[2], ...BLOCK, base[3]];
  const out = duplicatedBlocks({ merged: txt(merged), ours: txt(ours), theirs: txt(theirs) });
  assert.equal(out.length, 1);
});

test("duplicatedBlocks: a clean merge without duplication, and short repeats, are not flagged", () => {
  const ours = ["a", ...BLOCK, "b"];
  const theirs = ["a", ...BLOCK, "b", "c"];
  assert.deepEqual(
    duplicatedBlocks({ merged: txt([...ours, "c"]), ours: txt(ours), theirs: txt(theirs) }),
    [],
  );
  const short = BLOCK.slice(0, 7);
  const merged = ["a", ...short, "b", ...short];
  assert.deepEqual(
    duplicatedBlocks({ merged: txt(merged), ours: txt(["a", ...short, "b"]), theirs: txt(["b"]) }),
    [],
  );
});

test("duplicatedBlocks: a block already repeated in an input is not new duplication", () => {
  const ours = ["a", ...BLOCK, "b", ...BLOCK];
  assert.deepEqual(
    duplicatedBlocks({ merged: txt([...ours, "c"]), ours: txt(ours), theirs: txt(["a", "c"]) }),
    [],
  );
});
