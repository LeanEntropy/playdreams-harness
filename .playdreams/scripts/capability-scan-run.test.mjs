import assert from "node:assert/strict";
import cp from "node:child_process";
import nodeFs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  cli,
  docFor,
  fileText,
  GENERAL,
  gameProject,
  HOUR,
  put,
  tmpParent,
} from "./capability-fixture.mjs";
import { runScanIfDue } from "./capability-scan.mjs";
import { hashContent } from "./install-into.mjs";
import { guardPath } from "./lib/capability-check.mjs";
import { capabilityBannerLine, readState } from "./lib/capability-state.mjs";

const parents = [];
after(() => {
  for (const p of parents) nodeFs.rmSync(p, { recursive: true, force: true });
});
const STOCK = (i) => `.playdreams/scripts/stock-${i}.mjs`;
const ADDED = ".playdreams/scripts/art-rig-bake.mjs";

/** A game project with stock files (non-members), one added art-studio file, and scan inputs. */
function scanProject({ stock = 6, verifiable = true } = {}) {
  const parent = tmpParent("scanrun");
  parents.push(parent);
  const root = gameProject(parent);
  const hashes = {};
  for (let i = 0; i < stock; i++) {
    const text = `export const stock${i} = ${i};\n`;
    put(root, STOCK(i), text);
    hashes[STOCK(i)] = [hashContent(text)];
  }
  put(root, ADDED, fileText("rig"));
  if (verifiable) put(root, ".playdreams/stock-hashes.json", hashes);
  put(root, ".playdreams/template-manifest.json", { managed: { files: [] } });
  return root;
}
const counting = () => {
  const reads = [];
  const readFileSync = (p, ...a) => {
    reads.push(String(p).replace(/\\/g, "/"));
    return nodeFs.readFileSync(p, ...a);
  };
  return { reads, fsLike: { ...nodeFs, readFileSync } };
};
const T = Date.now() + 10_000;

test("a timed-out scan is not retried the same day and resumes warm in the next window", () => {
  const root = scanProject();
  let tick = 0;
  const clock = () => (tick += 1000);
  const r1 = runScanIfDue(root, { now: T, version: "1", clock, budgetMs: 3500 });
  assert.deepEqual(r1, { ran: true, complete: false });
  const s1 = readState(root);
  assert.equal(s1.attemptAt, new Date(T).toISOString());
  assert.equal(s1.scannedAt, undefined);
  assert.deepEqual(s1.sets, {});
  const r2 = runScanIfDue(root, { now: T + 2 * HOUR, version: "1" });
  assert.deepEqual(r2, { ran: false, reason: "not due" });
  const { reads, fsLike } = counting();
  const r3 = runScanIfDue(root, { now: T + 25 * HOUR, version: "1", fsLike });
  assert.deepEqual(r3, { ran: true, complete: true });
  const stockReads = reads.filter((p) => /scripts\/stock-\d\.mjs$/.test(p));
  assert.ok(
    stockReads.length < 6,
    `the warm cache skipped hashed files (${stockReads.length} read)`,
  );
  assert.ok(readState(root).sets["art-studio"], "the added file is a member");
});

test("the scan commit keeps a fill made while the scan ran", () => {
  const root = scanProject();
  assert.equal(runScanIfDue(root, { now: T, version: "1" }).complete, true);
  assert.equal(runScanIfDue(root, { now: T + 25 * HOUR, version: "1" }).complete, true);
  const fillAt = T + 50 * HOUR;
  let filled = null;
  const onScanned = () => {
    filled = cli(root, ["fill", "--stdin"], { doc: docFor(root, [GENERAL]), now: fillAt });
  };
  assert.equal(runScanIfDue(root, { now: fillAt, version: "1", onScanned }).complete, true);
  assert.equal(filled.code, 0, filled.err);
  const set = readState(root).sets["art-studio"];
  assert.equal(set.decision, "reported");
  assert.equal(set.rev, 1);
  assert.equal(set.baseline.kind, "reported");
});

test("a set that loses every member is dropped with its copy guard", () => {
  const root = scanProject();
  runScanIfDue(root, { now: T, version: "1" });
  runScanIfDue(root, { now: T + 25 * HOUR, version: "1" });
  const doc = docFor(root, [GENERAL]);
  assert.equal(cli(root, ["fill", "--stdin"], { doc, now: T + 26 * HOUR }).code, 0);
  assert.ok(nodeFs.existsSync(guardPath(root, doc.set)));
  nodeFs.rmSync(join(root, ADDED));
  runScanIfDue(root, { now: T + 50 * HOUR, version: "1" });
  assert.deepEqual(readState(root).sets, {});
  assert.equal(nodeFs.existsSync(guardPath(root, doc.set)), false);
});

test("missing stock hashes record an unverifiable attempt: no sets, no banner line", () => {
  const root = scanProject({ verifiable: false });
  const r = runScanIfDue(root, { now: T, version: "1" });
  assert.equal(r.ran, true);
  assert.match(r.reason, /stock-hashes/);
  const s = readState(root);
  assert.equal(s.verifiable, false);
  assert.match(s.reason, /stock-hashes/);
  assert.equal(capabilityBannerLine(root, { env: {} }), null);
  assert.deepEqual(runScanIfDue(root, { now: T + HOUR, version: "1" }), {
    ran: false,
    reason: "not due",
  });
});

test("runScanIfDue never spawns a process", () => {
  const names = ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"];
  const saved = Object.fromEntries(names.map((k) => [k, cp[k]]));
  for (const k of names)
    cp[k] = () => {
      throw new Error(`spawned via ${k}`);
    };
  syncBuiltinESMExports();
  try {
    const root = scanProject();
    assert.equal(runScanIfDue(root, { now: T, version: "1" }).complete, true);
  } finally {
    Object.assign(cp, saved);
    syncBuiltinESMExports();
  }
});
