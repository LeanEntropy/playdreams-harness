// An approved art-gen job sends the generator the FROZEN blob of every ref (what the plan digest
// covers), never the live file: a ref edited or deleted after planning cannot change what is sent.
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { EXIT, run } from "./art-gen.mjs";
import { frozenRef } from "./art-gen-job-plan.mjs";
import { freezePlan } from "./art-plan-store.mjs";
import { JEN, jobRig, scenePng } from "./lib/art-gen-job-testkit.mjs";

const GPT25 = ["--model", "gpt-image-2.5-flare", "--quality", "low"];
const refArg = (argv) => argv[argv.indexOf("--ref") + 1];

test("the spawned CLI gets the ref's frozen blob path, not the live file", async () => {
  const r = jobRig();
  const ref = r.file("art/refs/style.png", scenePng(8, 8));
  const out = await run(["generate", "--prompt", "a lobby", ...GPT25, "--ref", `style:${ref}`], {
    env: JEN,
    ...r.deps(),
  });
  assert.equal(out.code, EXIT.OK, JSON.stringify(out.out));
  const sent = refArg(r.seen[0].argv);
  assert.match(
    sent.replaceAll("\\", "/"),
    /\/\.playdreams\/var\/art\/registry\/blobs\/[0-9a-f]{64}\.png$/,
  );
  assert.ok(!sent.replaceAll("\\", "/").endsWith(ref), "never the live path");
});

test("a live ref changed or deleted after planning: the frozen bytes are still what is sent", () => {
  const r = jobRig();
  const rel = "art/refs/style.png";
  const original = scenePng(8, 8);
  r.file(rel, original);
  const live = join(r.repoRoot, rel);
  const { plan } = freezePlan(
    r.studio.root,
    { v: 1, refs: [{ role: "style", rel, item: 0, path: live }] },
    { repoRoot: r.repoRoot },
  );
  const pinned = plan.refs[0];
  writeFileSync(live, scenePng(16, 16)); // edited after the plan froze
  const a = frozenRef(r.repoRoot, pinned);
  assert.deepEqual(readFileSync(a.path), original, "the approved bytes");
  assert.deepEqual({ rel: a.rel, sha256: a.sha256 }, { rel, sha256: pinned.sha256 }, "provenance");
  rmSync(live); // deleted: a valid approved run is not blocked
  assert.deepEqual(readFileSync(frozenRef(r.repoRoot, pinned).path), original);
  // The stored blob itself missing or altered is refused.
  writeFileSync(a.path, scenePng(4, 4));
  assert.throws(
    () => frozenRef(r.repoRoot, pinned),
    (e) => e.code === "PLAN_TAMPERED",
  );
  rmSync(a.path);
  assert.throws(
    () => frozenRef(r.repoRoot, pinned),
    (e) => e.code === "PLAN_TAMPERED",
  );
});
