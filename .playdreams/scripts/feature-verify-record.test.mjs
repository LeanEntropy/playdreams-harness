import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  LOCK_WAIT_MS,
  lockPathFor,
  ProvenanceError,
  readFeatureId,
  SECTIONS,
  stampFreshness,
  stampProvenance,
  verifyPathFor,
  writeVerifyRecord,
} from "./feature-verify-record.mjs";
import { gameDirRel, readConfig } from "./game-dir.mjs";
import { codeRevision } from "./lib/proof-freshness.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { FEATURE_VERIFY, STATE_DIR } from "./paths.mjs";
import { sourceRevision } from "./source-fingerprint.mjs";
import {
  acquireLock as acquireStoreLock,
  releaseLock as releaseStoreLock,
} from "./sprite-studio-lock.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MODULE_URL = pathToFileURL(path.join(HERE, "feature-verify-record.mjs")).href;

function tempRoot() {
  const root = makeTempDir("pd-fvr-");
  mkdirSync(path.join(root, STATE_DIR), { recursive: true });
  return root;
}
const readVerify = (root) => JSON.parse(readFileSync(path.join(root, FEATURE_VERIFY), "utf8"));

test("stampFreshness binds a record to the feature + the run time", () => {
  const r = stampFreshness(
    { ok: true, exitCode: 0 },
    { featureId: "F-7", now: () => new Date("2026-07-13T10:00:00.000Z") },
  );
  assert.deepEqual(r, {
    ok: true,
    exitCode: 0,
    featureId: "F-7",
    ranAt: "2026-07-13T10:00:00.000Z",
  });
});

test("stampFreshness with no feature writes featureId:null (tool-authored, just unbound)", () => {
  const r = stampFreshness({ ok: true }, { now: () => new Date("2026-07-13T10:00:00.000Z") });
  assert.equal(r.featureId, null);
  assert.equal(r.ranAt, "2026-07-13T10:00:00.000Z");
});

// ── terra R1 (plan Task 1.7): a runner record carries the SOURCE REVISION it was produced against,
// so freshness is reachable on real runs (before this, only hand-authored fixtures had provenance). ──
function provProject() {
  const root = makeTempDir("pd-prov-");
  mkdirSync(path.join(root, "Game"), { recursive: true });
  mkdirSync(path.join(root, ".playdreams"), { recursive: true });
  writeFileSync(
    path.join(root, ".playdreams", "config.json"),
    JSON.stringify({ engine: "godot", gameDir: "Game", gameDirMode: "subdir" }),
  );
  writeFileSync(path.join(root, "Game", "main.gd"), "extends Node2D\n");
  return root;
}

test("stampProvenance stamps the engine-aware source revision onto a record", () => {
  const root = provProject();
  try {
    const rev = sourceRevision({ root, engine: "godot", gameDir: "Game" }).revision;
    const rec = stampProvenance({ ok: true }, { root, engine: "godot", gameDir: "Game" });
    assert.equal(rec.provenance.revision, rev, "the record's revision IS the current tree's");
    assert.equal(rec.provenance.engine, "godot");
    assert.equal(typeof rec.provenance.capturedAt, "string");
    // engine/gameDir default to the project's own config, so a runner passes only { root }.
    assert.equal(stampProvenance({ ok: true }, { root }).provenance.revision, rev);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("stampProvenance saves the code-only revision beside revision, which keeps its value", () => {
  const root = provProject();
  const args = { root, engine: "godot", gameDir: "Game" };
  const { provenance } = stampProvenance({ ok: true }, args);
  assert.equal(provenance.revision, sourceRevision(args).revision);
  assert.equal(provenance.codeRevision, codeRevision(args).revision);
  mkdirSync(path.join(root, "docs"));
  writeFileSync(path.join(root, "docs", "GDD.md"), "# design\n");
  const after = stampProvenance({ ok: true }, args).provenance;
  assert.notEqual(after.revision, provenance.revision, "revision still covers docs");
  assert.equal(after.codeRevision, provenance.codeRevision, "a design edit is not a code edit");
});

test("stampProvenance throws ProvenanceError when the tree changed during the run (before != after)", () => {
  const root = provProject();
  try {
    const before = { revision: "deadbeefdeadbeef" }; // a revision that no longer matches the tree
    assert.throws(
      () => stampProvenance({ ok: true }, { root, engine: "godot", gameDir: "Game", before }),
      ProvenanceError,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("stampProvenance fails OPEN on an unresolvable engine — no provenance, never a throw", () => {
  const root = provProject();
  try {
    const rec = stampProvenance({ ok: true }, { root, engine: "unreal", gameDir: "Game" });
    assert.equal(rec.provenance, undefined, "a record writer must never trap the runner");
    assert.equal(rec.ok, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("stampFreshness with { root } stamps provenance too — the exact runner record shape", () => {
  const root = provProject();
  try {
    const rev = sourceRevision({
      root,
      engine: "godot",
      gameDir: gameDirRel(readConfig(root)),
    }).revision;
    const rec = stampFreshness(
      { ok: true },
      { featureId: "F-1", now: () => new Date("2026-07-13T10:00:00.000Z"), root },
    );
    assert.equal(rec.featureId, "F-1");
    assert.equal(rec.ranAt, "2026-07-13T10:00:00.000Z");
    assert.equal(rec.provenance.revision, rev, "the runner path binds the record to the source");
    // No root => no provenance (backward compatible with every existing caller).
    assert.equal(stampFreshness({ ok: true }, { featureId: "F-1" }).provenance, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("writeVerifyRecord round-trips and MERGES (a capture write preserves an existing smoke)", () => {
  const root = tempRoot();
  try {
    const a = writeVerifyRecord("smoke", { ok: true, status: "ran" }, { root });
    assert.equal(a.ok, true);
    assert.equal(a.path, verifyPathFor(root));
    const b = writeVerifyRecord("capture", { pngPath: "/x/shot.png" }, { root });
    assert.equal(b.ok, true);
    const state = readVerify(root);
    assert.deepEqual(state.smoke, { ok: true, status: "ran" }, "the earlier section survives");
    assert.deepEqual(state.capture, { pngPath: "/x/shot.png" });
    // and a third section merges alongside both
    writeVerifyRecord("tests", { ok: false, exitCode: 1 }, { root });
    const s2 = readVerify(root);
    assert.deepEqual(Object.keys(s2).sort(), ["capture", "smoke", "tests"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("writeVerifyRecord leaves no temp or lock files behind", () => {
  const root = tempRoot();
  try {
    writeVerifyRecord("smoke", { ok: true }, { root });
    writeVerifyRecord("capture", { pngPath: "p.png" }, { root });
    const stray = readdirSync(path.join(root, STATE_DIR)).filter(
      (f) => f.includes(".tmp.") || /.w?lock$|.break$/.test(f),
    );
    assert.deepEqual(stray, [], "temp files renamed away; the advisory lock is released");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("writeVerifyRecord creates the state dir and tolerates a corrupt existing file", () => {
  const root = makeTempDir("pd-fvr-");
  try {
    const r = writeVerifyRecord("smoke", { ok: true }, { root }); // no state dir yet
    assert.equal(r.ok, true);
    assert.equal(existsSync(verifyPathFor(root)), true);
    // clobber it with junk; the next write must not throw and must land the section
    execFileSync(
      process.execPath,
      [
        "-e",
        `require("node:fs").writeFileSync(${JSON.stringify(verifyPathFor(root))}, "{not json")`,
      ],
      { windowsHide: true },
    );
    const r2 = writeVerifyRecord("capture", { pngPath: "p.png" }, { root });
    assert.equal(r2.ok, true);
    assert.deepEqual(readVerify(root).capture, { pngPath: "p.png" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("writeVerifyRecord throws on an unknown section (never a silent no-op)", () => {
  const root = tempRoot();
  try {
    assert.throws(() => writeVerifyRecord("bogus", { ok: true }, { root }), TypeError);
    // playerDriven / artWired are FOOTAGE-DERIVED (required only on a validated reference intake);
    // controlsWitness (D10, Task 1.10) is the section an engine's controls-witness producer writes.
    assert.deepEqual(SECTIONS, [
      "smoke",
      "tests",
      "capture",
      "playerDriven",
      "artWired",
      "controlsWitness",
      "art",
      "featureChecks", // feature-checks.mjs (Stage 4), owed only when the contract has required checks
      "toolchain", // Stop gate availability, kept separate from runner evidence
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// terra #8: the writer never merges UNLOCKED. A held lock times out into a write FAILURE that leaves
// the record untouched; an expired lock is broken by exactly one breaker; a holder that lost its lock
// can never delete the lock that replaced it (owner token).
test("lock timeout is a write failure — no unlocked merge, the record is untouched", () => {
  const root = tempRoot();
  try {
    writeVerifyRecord("smoke", { ok: true }, { root });
    const held = acquireStoreLock(lockPathFor(root));
    const r = writeVerifyRecord(
      "art",
      { verdict: "accepted" },
      { root, warn: () => {}, lockOpts: { waitMs: 60 } },
    );
    assert.equal(r.ok, false);
    assert.match(r.error, /held/);
    assert.deepEqual(Object.keys(readVerify(root)), ["smoke"], "nothing merged without the lock");
    assert.equal(releaseStoreLock(held, { log: () => {} }), "released");
    assert.equal(writeVerifyRecord("art", { verdict: "accepted" }, { root }).ok, true);
    assert.ok(LOCK_WAIT_MS > 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("stale lock reclaim: an expired lock is broken, and its old holder cannot release the new one", () => {
  const root = tempRoot();
  try {
    const stale = acquireStoreLock(lockPathFor(root), { now: () => 1_000 });
    const late = { now: () => Date.now() + 10 * 60_000, log: () => {} };
    let other = null;
    const r = writeVerifyRecord(
      "capture",
      { pngPath: "p.png" },
      {
        root,
        warn: () => {},
        lockOpts: {
          ...late,
          onStale: () => {},
        },
      },
    );
    assert.equal(r.ok, true, "the expired lock was reclaimed and the write landed");
    other = acquireStoreLock(lockPathFor(root), { log: () => {} });
    assert.equal(
      releaseStoreLock(stale, { log: () => {} }),
      "not-owner",
      "the reclaimed holder cannot delete it",
    );
    assert.equal(releaseStoreLock(other), "released");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("readFeatureId reads scope-state.feature.id; absent/corrupt ledger reads as null", () => {
  const root = tempRoot();
  try {
    assert.equal(readFeatureId(root), null, "no ledger");
    execFileSync(
      process.execPath,
      [
        "-e",
        `require("node:fs").writeFileSync(${JSON.stringify(path.join(root, STATE_DIR, "scope-state.json"))}, JSON.stringify({feature:{id:"F-9"}}))`,
      ],
      { windowsHide: true },
    );
    assert.equal(readFeatureId(root), "F-9");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The reason the lock + unique temp names exist: Phase 0 fans this writer out to five callers.
// Truly overlapping processes (a smoke and a capture) must BOTH survive the merge — with the
// old shared `<target>.tmp` + unlocked read->merge->rename, one section could be lost.
test("concurrent writers from separate processes: every section survives (no lost update)", async () => {
  const root = tempRoot();
  try {
    const child = (section, record) =>
      new Promise((resolve, reject) => {
        execFile(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            `import { writeVerifyRecord } from ${JSON.stringify(MODULE_URL)};
             const r = writeVerifyRecord(${JSON.stringify(section)}, ${JSON.stringify(record)}, { root: ${JSON.stringify(root)} });
             if (!r.ok) { console.error(r.error); process.exit(1); }`,
          ],
          { windowsHide: true },
          (err) => (err ? reject(err) : resolve()),
        );
      });
    // All six run at once — their read->merge->rename windows genuinely overlap.
    await Promise.all([
      child("smoke", { ok: true, status: "ran" }),
      child("capture", { pngPath: "/x/a.png" }),
      child("tests", { ok: true, exitCode: 0 }),
      child("smoke", { ok: true, status: "ran", pass: 2 }),
      child("capture", { pngPath: "/x/b.png" }),
      child("tests", { ok: true, exitCode: 0, pass: 2 }),
    ]);
    const state = readVerify(root);
    assert.deepEqual(
      Object.keys(state).sort(),
      ["capture", "smoke", "tests"],
      "no section was lost to a concurrent merge",
    );
    assert.equal(state.smoke.ok, true);
    assert.equal(state.tests.ok, true);
    assert.match(state.capture.pngPath, /[ab]\.png$/);
    const stray = readdirSync(path.join(root, STATE_DIR)).filter(
      (f) => f.includes(".tmp.") || /.w?lock$|.break$/.test(f),
    );
    assert.deepEqual(stray, [], "unique temp names never collide and are all cleaned up");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── B12 (I037): the `art` section — Jen's recorded verdict — merges like every other section. ──
test("writeVerifyRecord(art) merges without dropping smoke, tests or capture", () => {
  const root = tempRoot();
  try {
    writeVerifyRecord("smoke", { ok: true }, { root });
    writeVerifyRecord("tests", { ok: true, exitCode: 0 }, { root });
    writeVerifyRecord("capture", { pngPath: "/x/a.png" }, { root });
    const art = { verdict: "accepted", pngPath: "/x/a.png", uiDigest: "d", reviewer: "jen" };
    assert.equal(writeVerifyRecord("art", art, { root }).ok, true);
    const s = readVerify(root);
    assert.deepEqual(Object.keys(s).sort(), ["art", "capture", "smoke", "tests"]);
    assert.deepEqual(s.art, art);
    assert.deepEqual(s.capture, { pngPath: "/x/a.png" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("concurrent smoke + capture + art writers (real processes): all three survive, freshness-stamped", async () => {
  const root = tempRoot();
  try {
    const child = (section, record) =>
      new Promise((resolve, reject) => {
        execFile(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            `import { stampFreshness, writeVerifyRecord } from ${JSON.stringify(MODULE_URL)};
             const rec = stampFreshness(${JSON.stringify(record)}, { featureId: "F-12" });
             const r = writeVerifyRecord(${JSON.stringify(section)}, rec, { root: ${JSON.stringify(root)} });
             if (!r.ok) { console.error(r.error); process.exit(1); }`,
          ],
          { windowsHide: true },
          (err) => (err ? reject(err) : resolve()),
        );
      });
    const art = { verdict: "accepted", pngPath: "/x/a.png", uiDigest: "d", reviewer: "jen" };
    await Promise.all([
      child("smoke", { ok: true, status: "ran" }),
      child("capture", { pngPath: "/x/a.png" }),
      child("art", art),
      child("smoke", { ok: true, status: "ran", pass: 2 }),
      child("capture", { pngPath: "/x/a.png", pass: 2 }),
      child("art", { ...art, pass: 2 }),
    ]);
    const state = readVerify(root);
    assert.deepEqual(Object.keys(state).sort(), ["art", "capture", "smoke"]);
    for (const k of ["art", "capture", "smoke"]) {
      assert.equal(state[k].featureId, "F-12", `${k} carries its feature stamp`);
      assert.ok(Number.isFinite(Date.parse(state[k].ranAt)), `${k} carries a valid ranAt`);
    }
    assert.equal(state.art.verdict, "accepted");
    const stray = readdirSync(path.join(root, STATE_DIR)).filter(
      (f) => f.includes(".tmp.") || /.w?lock$|.break$/.test(f),
    );
    assert.deepEqual(stray, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
