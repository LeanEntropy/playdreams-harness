import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { hashContent as hash, resolveDest } from "../install-into.mjs";
import {
  advanceBase,
  markResolved,
  registerPending,
  settleOnDisk,
  settlePending,
} from "./base-advance.mjs";
import { readBaseBlob, readBaseRecord, writeBaseRecord } from "./install-base.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const put = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const F = ".playdreams/scripts/f.mjs";
const project = (files = {}, rec = {}) => {
  const root = makeTempDir("ba-proj-");
  for (const [rel, text] of Object.entries(files)) put(root, rel, text);
  writeBaseRecord(root, { version: "1", commit: "c0ffee", files: {}, ...rec });
  return root;
};

test("markResolved: source 1 — the sidecar on disk, which is removed and named when tracked", () => {
  const root = project({ [F]: "mine\n", [`${F}.harness-new`]: "theirs\n" });
  const res = markResolved(root, [F], { hash, tracked: new Set([`${F}.harness-new`]) });
  assert.deepEqual(res.resolved, [F]);
  assert.equal(readBaseRecord(root).files[F], hash("theirs\n"));
  assert.equal(readBaseBlob(root, hash("theirs\n")), "theirs\n");
  assert.ok(!existsSync(join(root, `${F}.harness-new`)));
  assert.deepEqual(res.removedTracked, [`${F}.harness-new`]);
  assert.ok(res.lines.some((l) => l.includes("TRACKED") && l.includes(`${F}.harness-new`)));
  assert.ok(res.lines.some((l) => l.includes(`marked resolved: ${F}`)));
});

test("markResolved: source 2 — the pending entry's blob", () => {
  const root = project({ [F]: "mine\n" });
  registerPending(root, F, "theirs\n", { hash });
  const res = markResolved(root, [F], { hash });
  assert.deepEqual(res.resolved, [F]);
  const rec = readBaseRecord(root);
  assert.equal(rec.files[F], hash("theirs\n"));
  assert.equal(rec.pending, undefined, "the pending entry is cleared");
});

test("markResolved: source 3 — the upstream clone, accepted only on a known stock hash", () => {
  const root = project({ [F]: "mine\n" });
  const git = (args) => {
    assert.deepEqual(args, ["show", `c0ffee:${F}`]);
    return "upstream\n";
  };
  const refusedUnknown = markResolved(root, [F], {
    hash,
    upstreamDir: "up",
    gitRunner: git,
    stockHashes: { [F]: [hash("something else")] },
  });
  assert.equal(refusedUnknown.refused.length, 1, "an unverified upstream copy is no source");
  const res = markResolved(root, [F], {
    hash,
    upstreamDir: "up",
    gitRunner: git,
    stockHashes: { [F]: [hash("upstream\n")] },
  });
  assert.deepEqual(res.resolved, [F]);
  assert.equal(readBaseRecord(root).files[F], hash("upstream\n"));
});

test("markResolved: a gameDir seed maps back to its SOURCE path, verified via seed-hashes.json", () => {
  const SEED = "autoloads/screenshot.gd";
  const DEST = resolveDest(SEED, "Game");
  assert.equal(DEST, `Game/${SEED}`, "fixture: the seed is game-facing");
  const root = project({ [DEST]: "mine\n" });
  const seen = [];
  const res = markResolved(root, [DEST], {
    hash,
    upstreamDir: "up",
    gitRunner: (args) => {
      seen.push(args[1]);
      return "seed upstream\n";
    },
    stockHashes: {},
    seedHashes: { [SEED]: [hash("seed upstream\n")] },
    gameDir: "Game",
    resolveDest,
  });
  assert.deepEqual(seen, [`c0ffee:${SEED}`]);
  assert.deepEqual(res.resolved, [DEST]);
  assert.equal(readBaseRecord(root).files[DEST], hash("seed upstream\n"));
});

test("markResolved refuses with no source, and while conflict markers remain", () => {
  const root = project({
    [F]: "mine\n",
    "g.md": "a\n<<<<<<< ours\nx\n=======\ny\n>>>>>>> theirs\n",
    "g.md.harness-new": "y\n",
  });
  const res = markResolved(root, [F, "g.md"], { hash });
  assert.deepEqual(res.resolved, []);
  assert.deepEqual(
    res.refused.map((r) => r.rel),
    [F, "g.md"],
  );
  assert.match(res.lines.join("\n"), /REFUSED \.playdreams\/scripts\/f\.mjs: no incoming version/);
  assert.match(res.lines.join("\n"), /REFUSED g\.md: .*conflict markers/);
  assert.ok(existsSync(join(root, "g.md.harness-new")), "a refused sidecar is left alone");
  assert.deepEqual(readBaseRecord(root).files, {});
});

test("settlePending: settle a gone sidecar, keep a present one, drop a gone file", () => {
  const rec = { files: { a: "0", b: "0", c: "0" }, pending: { a: "A", b: "B", c: "C" } };
  const res = settlePending(rec, {
    sidecarExists: (r) => r === "b",
    fileExists: (r) => r !== "c",
  });
  assert.deepEqual(res.settled, ["a"]);
  assert.deepEqual(res.dropped, ["c"]);
  assert.deepEqual(res.record.files, { a: "A", b: "0", c: "0" }, "a gone file's base is untouched");
  assert.deepEqual(res.record.pending, { b: "B" });
});

test("A and B pending: resolve A, round-trip the record, delete B's sidecar, settle B", () => {
  const B = ".playdreams/scripts/b.mjs";
  const root = project({
    [F]: "mine a\n",
    [`${F}.harness-new`]: "theirs a\n",
    [B]: "mine b\n",
    [`${B}.harness-new`]: "theirs b\n",
  });
  registerPending(root, F, "theirs a\n", { hash });
  registerPending(root, B, "theirs b\n", { hash });
  markResolved(root, [F], { hash });
  const mid = readBaseRecord(root);
  assert.deepEqual(Object.keys(mid.pending), [B], "B's pending entry survives A's resolution");
  writeBaseRecord(root, mid); // round trip
  rmSync(join(root, `${B}.harness-new`));
  assert.deepEqual(settleOnDisk(root).settled, [B]);
  const rec = readBaseRecord(root);
  assert.equal(rec.files[B], hash("theirs b\n"), "B's base equals its incoming bytes");
  assert.equal(rec.files[F], hash("theirs a\n"));
  assert.equal(readBaseBlob(root, hash("theirs b\n")), "theirs b\n");
});

test("advanceBase: base := hash(theirs); blob kept unless the file on disk IS theirs", () => {
  const root = makeTempDir("ba-adv-");
  writeBaseRecord(root, { version: "1", commit: null, files: { "x.md": hash("old\n") } });
  advanceBase(
    root,
    [
      { rel: "x.md", theirs: "new x\n", onDisk: "new x\n" },
      { rel: "y.md", theirs: "new y\n", onDisk: "mine y\n" },
    ],
    { hash },
  );
  const rec = readBaseRecord(root);
  assert.equal(rec.files["x.md"], hash("new x\n"));
  assert.equal(rec.files["y.md"], hash("new y\n"));
  assert.equal(readBaseBlob(root, hash("new x\n")), null, "the file is its own base: no blob");
  assert.equal(readBaseBlob(root, hash("new y\n")), "new y\n");
});
