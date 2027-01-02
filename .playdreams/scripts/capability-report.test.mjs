import assert from "node:assert/strict";
import nodeFs from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  cli,
  docFor,
  GENERAL,
  HOUR,
  project as makeProject,
  NOW,
  put,
  SET_ID,
  tmpParent,
  worktree,
} from "./capability-fixture.mjs";
import { SHOW_LIMIT } from "./capability-report.mjs";
import { guardPath } from "./lib/capability-check.mjs";
import { readOutbox } from "./lib/capability-outbox.mjs";
import { foldScan, readState, withStateLock, writeState } from "./lib/capability-state.mjs";

const parents = [];
after(() => {
  for (const p of parents) nodeFs.rmSync(p, { recursive: true, force: true });
});
const project = (opts) => {
  const parent = tmpParent("cli");
  parents.push(parent);
  return makeProject(parent, opts);
};

test("show lists at most 3 pending sets with key and the rules, and never questions the user", () => {
  const root = project({ areas: ["art-studio", "export", "hooks", "companion"] });
  const r = cli(root, ["show"]);
  assert.equal(r.code, 0);
  assert.equal(SHOW_LIMIT, 3);
  const listed = r.out.match(/^set [0-9a-f]{16}/gm) ?? [];
  assert.equal(listed.length, 3);
  const state = readState(root);
  const shown = Object.values(state.sets).filter((s) => r.out.includes(s.setId));
  assert.equal(shown.length, 3);
  for (const s of shown) assert.ok(r.out.includes(s.key));
  assert.match(r.out, /\.playdreams\/scripts\/art-rig-bake\.mjs \(added, 25 lines\)/);
  assert.match(r.out, /game-specific entry holds only scope/i);
  assert.match(r.out, /Never ask the user/);
  assert.doesNotMatch(r.out, /\?/);
  assert.doesNotMatch(r.out, /\b(please|would you|do you|can you)\b/i);
  const j = cli(root, ["show", "--json"]);
  const parsed = JSON.parse(j.out);
  assert.equal(parsed.sets.length, 3);
  assert.ok(Array.isArray(parsed.rules) && parsed.rules.length > 0);
});

test("fill general: one queue entry per report, guard written, baseline reported, rev + 1", () => {
  const root = project();
  const doc = docFor(root, [
    GENERAL,
    { ...GENERAL, capability: "Adds a level layout generator for the editor" },
  ]);
  const r = cli(root, ["fill", "--stdin"], { doc });
  assert.equal(r.code, 0, r.err);
  const box = readOutbox(root);
  assert.equal(box.length, 2);
  assert.deepEqual(new Set(box.map((e) => e.sendAfter)).size, 1);
  assert.equal(box[0].sendAfter, new Date(NOW + 2 * HOUR + 1000).toISOString());
  assert.equal(box[0].setId, SET_ID);
  assert.equal(box[0].rev, 1);
  assert.match(
    box[0].row.suggestion,
    /\[cap r=0123456789abcdef v=1 i=1 files=1 added=1 size=S engine=unknown\]$/,
  );
  const guard = JSON.parse(nodeFs.readFileSync(guardPath(root, SET_ID), "utf8"));
  assert.ok(guard.lines.length > 0 && guard.runs.length > 0);
  const set = readState(root).sets["art-studio"];
  assert.equal(set.decision, "reported");
  assert.equal(set.rev, 1);
  assert.equal(set.baseline.kind, "reported");
  assert.equal(set.baseline.rev, 1);
  assert.equal(set.attempts, 0);
  const s = cli(root, ["status"]);
  assert.equal(s.code, 0);
  assert.match(s.out, /reported 1/);
  assert.match(s.out, new RegExp(`next send after ${box[0].sendAfter}`));
});

test("fill all game-specific: not-shareable with a baseline, queue untouched", () => {
  const root = project();
  const r = cli(root, ["fill", "--stdin"], { doc: docFor(root, [{ scope: "game-specific" }]) });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(readOutbox(root), []);
  const set = readState(root).sets["art-studio"];
  assert.equal(set.decision, "not-shareable");
  assert.equal(set.baseline.kind, "not-shareable");
  assert.equal(set.rev, 0);
  assert.equal(nodeFs.existsSync(guardPath(root, SET_ID)), false);
});

test("refused fill exits 1 with reasons on stderr; the third refusal withholds with a baseline", () => {
  const root = project();
  const bad = { ...GENERAL, approach: `${GENERAL.approach.slice(0, 60)} with skeletonRig.` };
  for (let k = 1; k <= 3; k++) {
    const r = cli(root, ["fill", "--stdin"], { doc: docFor(root, [bad]) });
    assert.equal(r.code, 1);
    assert.match(r.err, /skeletonRig/);
    const set = readState(root).sets["art-studio"];
    if (k < 3) {
      assert.equal(set.attempts, k);
      assert.equal(set.decision, "pending");
      assert.match(set.lastRefusal, /skeletonRig/);
    } else {
      assert.equal(set.decision, "withheld");
      assert.equal(set.baseline.kind, "withheld");
      assert.equal(set.attempts, 0);
    }
  }
  assert.deepEqual(readOutbox(root), []);
  assert.equal(cli(root, ["fill", "--stdin"], { doc: docFor(root) }).code, 3);
});

test("stale key exits 3 and writes nothing; unknown setId and bad input exit 2", () => {
  const root = project();
  const before = nodeFs.readFileSync(
    join(root, ".playdreams/var/state/capability-state.json"),
    "utf8",
  );
  const stale = { ...docFor(root), key: "e".repeat(64) };
  assert.equal(cli(root, ["fill", "--stdin"], { doc: stale }).code, 3);
  assert.equal(
    cli(root, ["fill", "--stdin"], { doc: { ...docFor(root), set: "f".repeat(16) } }).code,
    2,
  );
  assert.equal(cli(root, ["fill", "--stdin"], { doc: "{not json" }).code, 2);
  assert.equal(cli(root, ["fill"]).code, 2);
  assert.equal(cli(root, ["bogus"]).code, 2);
  const after = nodeFs.readFileSync(
    join(root, ".playdreams/var/state/capability-state.json"),
    "utf8",
  );
  assert.equal(after, before);
  assert.deepEqual(readOutbox(root), []);
});

test("--file and --stdin are equivalent", () => {
  const a = project();
  const b = project();
  const doc = docFor(a);
  assert.equal(cli(a, ["fill", "--stdin"], { doc }).code, 0);
  const file = join(b, ".playdreams/var/fill.json");
  put(b, ".playdreams/var/fill.json", doc);
  assert.equal(cli(b, ["fill", "--file", file], { doc: "unused" }).code, 0);
  assert.deepEqual(readOutbox(a), readOutbox(b));
  assert.deepEqual(
    readState(a).sets["art-studio"].baseline,
    readState(b).sets["art-studio"].baseline,
  );
});

test("refuses in the harness source repo with exit 2", () => {
  const root = project({ harness: true });
  assert.equal(cli(root, ["show"]).code, 2);
  assert.equal(cli(root, ["fill", "--stdin"], { doc: docFor(root) }).code, 2);
  assert.deepEqual(readOutbox(root), []);
});

test("with telemetry off show lists nothing and fill records nothing", () => {
  const root = project();
  const env = { HARNESS_TELEMETRY: "off" };
  const r = cli(root, ["show"], { env });
  assert.equal(r.code, 0);
  assert.doesNotMatch(r.out, /^set /m);
  assert.equal(cli(root, ["fill", "--stdin"], { doc: docFor(root), env }).code, 2);
  assert.equal(readState(root).sets["art-studio"].decision, "pending");
});

test("fill from a linked worktree writes the main checkout's state", () => {
  const main = project();
  const wt = worktree(main);
  const r = cli(main, ["fill", "--stdin"], { doc: docFor(main), cwd: wt });
  assert.equal(r.code, 0, r.err);
  assert.equal(readState(main).sets["art-studio"].decision, "reported");
  assert.equal(readOutbox(main).length, 1);
  assert.equal(nodeFs.existsSync(join(wt, ".playdreams")), false);
});

test("interleave: scan reads state, fill commits, scan commits - the fill survives", () => {
  const root = project();
  const stale = readState(root);
  const groups = new Map([["art-studio", stale.sets["art-studio"].members]]);
  assert.equal(cli(root, ["fill", "--stdin"], { doc: docFor(root) }).code, 0);
  withStateLock(root, () =>
    writeState(
      root,
      foldScan(readState(root), groups, { now: NOW + HOUR, version: "1", complete: true }),
    ),
  );
  const set = readState(root).sets["art-studio"];
  assert.equal(set.decision, "reported");
  assert.equal(set.rev, 1);
  assert.equal(set.baseline.kind, "reported");
});

test("interleave: two fills of one set from two worktrees - one succeeds, one exits 3", () => {
  const main = project();
  const wt = worktree(main);
  const doc = docFor(main);
  const codes = [
    cli(main, ["fill", "--stdin"], { doc }).code,
    cli(main, ["fill", "--stdin"], { doc, cwd: wt }).code,
  ];
  assert.deepEqual(codes, [0, 3]);
  const box = readOutbox(main);
  assert.equal(box.length, 1);
  assert.deepEqual(
    box.map((e) => `${e.setId}:${e.rev}`),
    [`${SET_ID}:1`],
  );
});

test("interleave: a fill while a capability pass records a send - both writes survive", () => {
  const root = project();
  const passRecord = () =>
    withStateLock(root, () => {
      const s = readState(root);
      s.lastCapabilitySendAt = new Date(NOW).toISOString();
      s.holdIdentifiedUntil = new Date(NOW + HOUR / 2).toISOString();
      s.sent = ["fedcba9876543210:1"];
      writeState(root, s);
    });
  const lock = (r, fn, opts) => {
    passRecord(); // the pass commits after the fill read its input, before the fill takes the lock
    return withStateLock(r, fn, opts);
  };
  assert.equal(cli(root, ["fill", "--stdin"], { doc: docFor(root), lock }).code, 0);
  const s = readState(root);
  assert.equal(s.sets["art-studio"].decision, "reported");
  assert.equal(s.lastCapabilitySendAt, new Date(NOW).toISOString());
  assert.deepEqual(s.sent, ["fedcba9876543210:1"]);
});
