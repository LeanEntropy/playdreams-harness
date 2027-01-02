import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  featureVerdict,
  freshnessProblem,
  judgeFramesFile,
  readArtifacts,
} from "./verify-feature.mjs";

const sha256File = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");

// The capture check now RE-JUDGES the recorded PNG (a path that points at a blank/missing frame
// is not a pass). The judge is injected so this file stays I/O-free.
const PASSES = { judgeFn: () => ({ ok: true, reason: "ok" }) };
const BLANK = { judgeFn: () => ({ ok: false, reason: "near-empty frame: 0 non-transparent px" }) };
const GREEN = {
  smoke: { ok: true },
  tests: { ok: true },
  capture: { pngPath: "x.png" },
};

test("missing smoke result fails the verdict", () => {
  const v = featureVerdict({ ...GREEN, smoke: null }, PASSES);
  assert.equal(v.ok, false);
  assert.match(v.missing.join(","), /smoke/);
  assert.match(v.reason, /the runner never wrote one/);
});

test("all artifacts present + ok = pass", () => {
  const v = featureVerdict(GREEN, PASSES);
  assert.equal(v.ok, true);
  assert.deepEqual(v.missing, []);
});

test("a present-but-failed artifact also fails the verdict", () => {
  const v = featureVerdict({ ...GREEN, smoke: { ok: false } }, PASSES);
  assert.equal(v.ok, false);
  assert.match(v.missing.join(","), /smoke/);
});

test("docs-only context (no feature claimed) short-circuits to ok with reason", () => {
  const v = featureVerdict({ featureClaimed: false });
  assert.equal(v.ok, true);
  assert.match(v.reason, /no visible feature/i);
});

test("readArtifacts builds the verdict shape from injected fs fns (no real disk)", () => {
  const files = { "smoke.json": JSON.stringify({ ok: true }), "shot.png": "PNG" };
  const a = readArtifacts({
    smokePath: "smoke.json",
    capturePath: "shot.png",
    tests: { ok: true },
    existsFn: (p) => p in files,
    readFileFn: (p) => files[p],
  });
  assert.equal(a.smoke.ok, true);
  assert.equal(a.capture.pngPath, "shot.png");
  assert.equal(a.tests.ok, true);
  // missing capture file → capture is null
  const b = readArtifacts({
    smokePath: "smoke.json",
    capturePath: "nope.png",
    tests: { ok: true },
    existsFn: (p) => p in files,
    readFileFn: (p) => files[p],
  });
  assert.equal(b.capture, null);
});

// ── G1: the capture is RE-JUDGED, not just present ──

test("a recorded PNG that is now blank/missing FAILS the gate (present-only was the hole)", () => {
  const v = featureVerdict(GREEN, BLANK);
  assert.equal(v.ok, false);
  assert.deepEqual(v.missing, ["capture"]);
  assert.match(v.reason, /no longer passes the pixel floor/);
});

test("a capture record with no pngPath fails", () => {
  const v = featureVerdict({ ...GREEN, capture: { label: "hud" } }, PASSES);
  assert.equal(v.ok, false);
  assert.match(v.reason, /no pngPath/);
});

// ── G1: freshness — bound to the feature AND the current verify epoch ──

test("backward compat: with no scopeFeatureId/featureStartedAt, freshness is not enforced", () => {
  const stale = {
    smoke: { ok: true, featureId: "OLD", ranAt: "2020-01-01T00:00:00.000Z" },
    tests: { ok: true, featureId: "OLD", ranAt: "2020-01-01T00:00:00.000Z" },
    capture: { pngPath: "x.png", featureId: "OLD", ranAt: "2020-01-01T00:00:00.000Z" },
  };
  assert.equal(featureVerdict(stale, PASSES).ok, true, "old behavior preserved");
});

test("a record from a PREVIOUS feature no longer satisfies the gate", () => {
  const rec = (id) => ({ featureId: id, ranAt: "2026-07-13T10:00:00.000Z" });
  const v = featureVerdict(
    {
      smoke: { ok: true, ...rec("F-1") },
      tests: { ok: true, ...rec("F-2") },
      capture: { pngPath: "x.png", ...rec("F-2") },
    },
    { ...PASSES, scopeFeatureId: "F-2" },
  );
  assert.equal(v.ok, false);
  assert.deepEqual(v.missing, ["smoke"], "only the stale-feature section fails");
  assert.match(v.reason, /recorded for feature F-1, not the active F-2/);
});

test("FIX EPOCH (M1): a record from before the reviewed->fixed re-stamp is stale, id match or not", () => {
  const startedAt = "2026-07-13T12:00:00.000Z"; // re-stamped when the feature went reviewed->fixed
  const before = { featureId: "F-2", ranAt: "2026-07-13T11:59:00.000Z" };
  const after = { featureId: "F-2", ranAt: "2026-07-13T12:05:00.000Z" };
  const v = featureVerdict(
    {
      smoke: { ok: true, ...before }, // ran before the fix — the fix would ship UNVERIFIED
      tests: { ok: true, ...after },
      capture: { pngPath: "x.png", ...after },
    },
    { ...PASSES, scopeFeatureId: "F-2", featureStartedAt: startedAt },
  );
  assert.equal(v.ok, false);
  assert.deepEqual(v.missing, ["smoke"]);
  assert.match(v.reason, /before the current verify epoch/);

  const allFresh = featureVerdict(
    {
      smoke: { ok: true, ...after },
      tests: { ok: true, ...after },
      capture: { pngPath: "x.png", ...after },
    },
    { ...PASSES, scopeFeatureId: "F-2", featureStartedAt: startedAt },
  );
  assert.equal(allFresh.ok, true, "re-running the gate after the fix clears it");
});

test("freshnessProblem: a missing ranAt fails CLOSED once an epoch exists", () => {
  assert.equal(freshnessProblem({ featureId: "F" }, {}), null, "no constraint -> no problem");
  assert.match(
    freshnessProblem({ featureId: "F" }, { featureStartedAt: "2026-07-13T12:00:00.000Z" }),
    /no ranAt stamp/,
  );
});

// ── G5 at the gate: a hollow smoke can never satisfy a `done` claim ──

test("a tool-authored smoke.ok:true with stateDelta:false is HOLLOW and fails the gate", () => {
  const v = featureVerdict(
    {
      ...GREEN,
      smoke: { ok: true, progress: { found: true, screens: 1, stateDelta: false } },
    },
    PASSES,
  );
  assert.equal(v.ok, false);
  assert.deepEqual(v.missing, ["smoke"]);
  assert.match(v.reason, /hollow/i);
});

test("a smoke record with NO progress block (web/unity/legacy) is not blocked by the floor", () => {
  const v = featureVerdict({ ...GREEN, smoke: { ok: true, url: "http://x" } }, PASSES);
  assert.equal(v.ok, true, "the Godot-only floor never traps the other lanes");
});

test("a smoke that DID prove a delta passes the floor", () => {
  const v = featureVerdict(
    { ...GREEN, smoke: { ok: true, progress: { found: true, screens: 4, stateDelta: true } } },
    PASSES,
  );
  assert.equal(v.ok, true);
});

// ── The footage-derived gates (player-driven / art-wired) ────────────────────
// Scoped: required ONLY when scope-state records a validated reference intake. An ordinary
// project's turn-end verdict must be byte-identical to what it was before these existed.

const ok3 = {
  smoke: { ok: true },
  tests: { ok: true },
  capture: { pngPath: "shot.png" },
};
const judgeFn = () => ({ ok: true });
// playerDriven is now RE-JUDGED from the recorded frame burst, so a green record has to carry
// real frame paths and the frame judge is injected (this file stays I/O-free).
const framesJudgeFn = () => ({ ok: true, verdict: "player-driven" });
const FRAMES = ["f0.png", "f1.png", "f2.png"];

test("footage gates are NOT required by default — no existing project is trapped", () => {
  const v = featureVerdict(ok3, { judgeFn });
  assert.equal(v.ok, true);
});

test("a footage-derived build BLOCKS when the two records are absent", () => {
  const v = featureVerdict(ok3, { judgeFn, requireFootageGates: true });
  assert.equal(v.ok, false);
  assert.deepEqual(v.missing, ["playerDriven", "artWired"]);
  assert.match(v.reason, /no record/);
});

test("a recorded self-playing verdict BLOCKS, however green the other three are", () => {
  const v = featureVerdict(
    {
      ...ok3,
      playerDriven: { ok: false, verdict: "self-driving", reason: "it played itself" },
      artWired: { ok: true },
    },
    { judgeFn, requireFootageGates: true },
  );
  assert.equal(v.ok, false);
  assert.deepEqual(v.missing, ["playerDriven"]);
  assert.match(v.reason, /self-driving/);
});

test("a recorded unwired-art verdict BLOCKS", () => {
  const v = featureVerdict(
    {
      ...ok3,
      playerDriven: { ok: true, pngPaths: FRAMES },
      artWired: { ok: false, wired: 0, imageSlots: 18, reason: "art NOT wired" },
    },
    { judgeFn, framesJudgeFn, requireFootageGates: true },
  );
  assert.equal(v.ok, false);
  assert.deepEqual(v.missing, ["artWired"]);
  assert.match(v.reason, /art NOT wired/);
});

test("both recorded green passes", () => {
  const v = featureVerdict(
    {
      ...ok3,
      playerDriven: { ok: true, pngPaths: FRAMES },
      artWired: { ok: true, wired: 18, imageSlots: 18, wiredFraction: 1 },
    },
    { judgeFn, framesJudgeFn, requireFootageGates: true },
  );
  assert.equal(v.ok, true);
});

// ── I076: re-judging is the norm; trust-as-written is declared, never silent ──

test("playerDriven ok:true with NO frames is refused — nothing was left to re-judge", () => {
  const v = featureVerdict(
    { ...ok3, playerDriven: { ok: true }, artWired: { ok: true } },
    { judgeFn, framesJudgeFn, requireFootageGates: true },
  );
  assert.equal(v.ok, false);
  assert.deepEqual(v.missing, ["playerDriven"]);
  assert.match(v.reason, /no pngPaths/);
});

test("the `--frames a.png a.png` fake is refused: a repeated frame is not a burst", () => {
  const v = featureVerdict(
    { ...ok3, playerDriven: { ok: true, pngPaths: ["a.png", "a.png"] }, artWired: { ok: true } },
    { judgeFn, framesJudgeFn, requireFootageGates: true },
  );
  assert.equal(v.ok, false);
  assert.match(v.reason, /only 1 distinct file/);
});

test("playerDriven frames that no longer re-judge as player-driven BLOCK", () => {
  const v = featureVerdict(
    { ...ok3, playerDriven: { ok: true, pngPaths: FRAMES }, artWired: { ok: true } },
    {
      judgeFn,
      framesJudgeFn: () => ({ ok: false, verdict: "self-driving", reason: "it played itself" }),
      requireFootageGates: true,
    },
  );
  assert.equal(v.ok, false);
  assert.deepEqual(v.missing, ["playerDriven"]);
  assert.match(v.reason, /no longer re-judge/);
});

test("artWired ok:true is re-derived from its own counts — a self-contradicting record BLOCKS", () => {
  const v = featureVerdict(
    {
      ...ok3,
      playerDriven: { ok: true, pngPaths: FRAMES },
      artWired: { ok: true, wired: 12, imageSlots: 18 },
    },
    { judgeFn, framesJudgeFn, requireFootageGates: true },
  );
  assert.equal(v.ok, false);
  assert.deepEqual(v.missing, ["artWired"]);
  assert.match(v.reason, /contradicts itself/);
});

test("artWired ok:true whose wiredFraction disagrees with its counts BLOCKS", () => {
  const v = featureVerdict(
    {
      ...ok3,
      playerDriven: { ok: true, pngPaths: FRAMES },
      artWired: { ok: true, wired: 18, imageSlots: 18, wiredFraction: 0.5 },
    },
    { judgeFn, framesJudgeFn, requireFootageGates: true },
  );
  assert.equal(v.ok, false);
  assert.match(v.reason, /wiredFraction/);
});

test("smoke ok:true over a nonzero errorCount BLOCKS (re-derived from the record's own numbers)", () => {
  const v = featureVerdict({ ...GREEN, smoke: { ok: true, errorCount: 3 } }, PASSES);
  assert.equal(v.ok, false);
  assert.deepEqual(v.missing, ["smoke"]);
  assert.match(v.reason, /3 runtime error/);
});

test("smoke ok:true over a nonzero exit code BLOCKS", () => {
  const v = featureVerdict({ ...GREEN, smoke: { ok: true, exitCode: 1 } }, PASSES);
  assert.equal(v.ok, false);
  assert.match(v.reason, /exit code 1/);
});

test("tests ok:true over zero collected tests BLOCKS (vacuous pass)", () => {
  const v = featureVerdict(
    { ...GREEN, tests: { ok: true, exitCode: 0, collected: { scripts: 4, tests: 0 } } },
    PASSES,
  );
  assert.equal(v.ok, false);
  assert.deepEqual(v.missing, ["tests"]);
  assert.match(v.reason, /vacuous pass/);
});

test("tests ok:true over failing tests BLOCKS", () => {
  const v = featureVerdict(
    { ...GREEN, tests: { ok: true, collected: { scripts: 4, tests: 20, failing: 2 } } },
    PASSES,
  );
  assert.equal(v.ok, false);
  assert.match(v.reason, /2 failing test/);
});

test("a green record with real counts is re-derived, not trusted", () => {
  const v = featureVerdict(
    {
      ...GREEN,
      smoke: { ok: true, exitCode: 0, errorCount: 0 },
      tests: { ok: true, exitCode: 0, collected: { scripts: 4, tests: 20, failing: 0 } },
    },
    PASSES,
  );
  assert.equal(v.ok, true);
  assert.deepEqual(v.basis, { smoke: "re-derived", tests: "re-derived", capture: "re-judged" });
  assert.deepEqual(v.trusted, []);
});

test("a bare ok:true record still passes but is NAMED as trusted-as-written", () => {
  const v = featureVerdict(GREEN, PASSES);
  assert.equal(v.ok, true);
  assert.deepEqual(v.basis, { smoke: "as-written", tests: "as-written", capture: "re-judged" });
  assert.deepEqual(v.trusted, ["smoke", "tests"]);
  assert.match(v.reason, /trusted as written, not re-judged: smoke, tests/);
});

// ── I050 follow-up: a boot-only smoke is NOT a full smoke ──

test("REGRESSION: a boot_only smoke record cannot satisfy the gate as though it were full", () => {
  // run-smoke's no-GUT fallback records ok:true / status:"boot_only" / mode:"boot_only" /
  // full:false and carries NO progress block — so the G5 hollow floor never fires on it. Read
  // as a full smoke it certifies a feature over a run that executed no test, walked no screen
  // and proved no state progression.
  const v = featureVerdict(
    {
      ...GREEN,
      smoke: {
        ok: true,
        status: "boot_only",
        mode: "boot_only",
        full: false,
        exitCode: 0,
        errorCount: 0,
      },
    },
    PASSES,
  );
  assert.equal(v.ok, false);
  assert.deepEqual(v.missing, ["smoke"]);
  assert.match(v.reason, /boot-only/i);
  assert.match(v.reason, /addons\/gut/);
});

test("a full GUT smoke record is untouched by the boot-only refusal", () => {
  const v = featureVerdict(
    {
      ...GREEN,
      smoke: {
        ok: true,
        status: "ran",
        mode: "gut",
        full: true,
        exitCode: 0,
        errorCount: 0,
        progress: { found: true, screens: 4, stateDelta: true },
      },
    },
    PASSES,
  );
  assert.equal(v.ok, true);
});

test("judgeFramesFile re-decodes the recorded frames and reports an unreadable burst", () => {
  const v = judgeFramesFile(["nope-a.png", "nope-b.png"], {
    readFileFn: () => {
      throw new Error("ENOENT");
    },
  });
  assert.equal(v.ok, false);
  assert.match(v.reason, /cannot re-read the frames/);
});

// ── Task 1.7: the capture is BOUND to the tree that rendered it ──────────────────────────────────
test("capture provenance: a swapped PNG or a revision that differs from the smoke's is refused", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vf-cap-"));
  try {
    const png = path.join(dir, "cap.png");
    const other = path.join(dir, "other.png");
    writeFileSync(png, Buffer.from("the-real-capture-bytes"));
    writeFileSync(other, Buffer.from("a-completely-different-frame"));
    const sha = sha256File(png);
    const judgeFn = () => ({ ok: true }); // bypass the pixel floor; the BOND is what is under test
    const rec = (capRev, smokeRev, pngSha) => ({
      smoke: { ok: true, exitCode: 0, provenance: { revision: smokeRev } },
      tests: { ok: true },
      capture: { pngPath: png, provenance: { revision: capRev, pngSha256: pngSha } },
    });
    // fresh + matching bytes + agreeing revisions => verified
    assert.equal(featureVerdict(rec("r1", "r1", sha), { judgeFn }).ok, true);
    // the bytes were swapped after the record: the re-hash no longer matches the recorded pngSha256
    writeFileSync(png, readFileSync(other));
    assert.match(featureVerdict(rec("r1", "r1", sha), { judgeFn }).reason, /pngSha256/);
    // the capture's revision disagrees with the smoke's — the two artifacts describe different trees
    assert.match(featureVerdict(rec("r1", "r2", sha256File(png)), { judgeFn }).reason, /revision/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
