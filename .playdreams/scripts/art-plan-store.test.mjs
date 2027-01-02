// Stored plans (plan "Approvals bound to resolved content"): content-addressed, write-once, inside
// the project's studio store, each ref's bytes snapshotted as a registry blob; a tampered plan file
// is refused. No network, no spend.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { blobPath, canonicalJson, freezePlan, planDigestOf, readPlan } from "./art-plan-store.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { escapesDir } from "./lib/win-cmd.mjs";
import { STORE_REL } from "./sprite-studio-paths.mjs";

function project() {
  const repoRoot = makeTempDir("art-plan-");
  const root = join(repoRoot, STORE_REL);
  mkdirSync(root, { recursive: true });
  const ref = join(repoRoot, "src.png");
  writeFileSync(ref, Buffer.from("png-bytes-1"));
  return { repoRoot, root, ref };
}
const PLAN = (ref) => ({
  v: 1,
  prompt: "a goblin",
  model: "m1",
  refs: [{ role: "character", imageId: "i-001", path: ref }],
});
const sha = (b) => createHash("sha256").update(b).digest("hex");

test("freezePlan writes the canonical plan once under <store>/plans/<digest>.json", () => {
  const { repoRoot, root, ref } = project();
  const a = freezePlan(root, PLAN(ref), { repoRoot });
  assert.match(a.planDigest, /^[0-9a-f]{64}$/);
  assert.equal(a.path, join(root, "plans", `${a.planDigest}.json`));
  assert.ok(!escapesDir(relative(repoRoot, a.path)), "the plan lives inside the project");
  assert.equal(planDigestOf(a.plan), a.planDigest);
  assert.equal(readFileSync(a.path, "utf8"), canonicalJson(a.plan));
  const b = freezePlan(root, PLAN(ref), { repoRoot });
  assert.equal(b.planDigest, a.planDigest, "the same content is the same plan");
});

test("each ref is pinned by its bytes: sha256 + registry blob, never the live path", () => {
  const { repoRoot, root, ref } = project();
  const { plan } = freezePlan(root, PLAN(ref), { repoRoot });
  const [r] = plan.refs;
  assert.equal(r.role, "character");
  assert.equal(r.imageId, "i-001");
  assert.equal(r.sha256, sha(Buffer.from("png-bytes-1")));
  assert.equal(r.path, undefined, "the plan does not point at the live file");
  assert.equal(readFileSync(blobPath(repoRoot, r)).toString(), "png-bytes-1");
});

test("changing a ref's bytes changes the plan digest", () => {
  const { repoRoot, root, ref } = project();
  const a = freezePlan(root, PLAN(ref), { repoRoot });
  writeFileSync(ref, Buffer.from("png-bytes-2"));
  const b = freezePlan(root, PLAN(ref), { repoRoot });
  assert.notEqual(b.planDigest, a.planDigest);
  assert.ok(existsSync(a.path), "the first plan stays as it was");
});

test("an art-direction file is pinned the same way, with the 8-char fingerprint", () => {
  const { repoRoot, root, ref } = project();
  const ad = join(repoRoot, "ad.json");
  writeFileSync(ad, '{"palette":["#fff"]}');
  const { plan } = freezePlan(root, { ...PLAN(ref), artDirection: { path: ad } }, { repoRoot });
  assert.equal(plan.artDirection.sha256, sha(readFileSync(ad)));
  assert.equal(plan.artDirection.fingerprint, plan.artDirection.sha256.slice(0, 8));
  assert.equal(readFileSync(blobPath(repoRoot, plan.artDirection), "utf8"), '{"palette":["#fff"]}');
});

test("readPlan returns the stored plan and refuses a tampered file or a bad digest", () => {
  const { repoRoot, root, ref } = project();
  const a = freezePlan(root, PLAN(ref), { repoRoot });
  assert.deepEqual(readPlan(root, a.planDigest), a.plan);
  writeFileSync(a.path, canonicalJson({ ...a.plan, prompt: "something else" }));
  assert.throws(
    () => readPlan(root, a.planDigest),
    (e) => e.code === "PLAN_TAMPERED",
  );
  assert.throws(
    () => readPlan(root, "../x"),
    (e) => e.code === "BAD_PLAN_DIGEST",
  );
});

test("a blob whose bytes no longer match its sha256 is refused", () => {
  const { repoRoot, root, ref } = project();
  const { plan } = freezePlan(root, PLAN(ref), { repoRoot });
  writeFileSync(blobPath(repoRoot, plan.refs[0], { verify: false }), "swapped");
  assert.throws(
    () => blobPath(repoRoot, plan.refs[0]),
    (e) => e.code === "PLAN_TAMPERED",
  );
});
