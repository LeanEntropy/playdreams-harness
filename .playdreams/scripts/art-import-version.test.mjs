// importVersion (plan 2026-11-18 §9.4, Task 11): a version and its dependencies copied from one
// source copy into a target checkout, bound to the inspected revision, with provenance; identical
// content is a no-op, differing content needs confirmOverwrite, a dependency edited since
// inspection is 409 CHANGED with nothing copied, and nothing written names another checkout.
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { resolveJobPlan } from "./art-gen-job-plan.mjs";
import { importVersion } from "./art-import-version.mjs";
import { loadIndex } from "./art-registry.mjs";
import { recordArt } from "./art-registry-record.mjs";
import { filesNaming, importScene, pid, sha } from "./lib/art-import-testkit.mjs";

const read = (root, rel) => readFileSync(join(root, rel));
const recordsAt = (root, rel) =>
  [...loadIndex(root).records.values()].filter((r) => r.file?.path === rel);

test("import copies a worktree-only version and its deps into main, with provenance", async () => {
  const s = await importScene();
  const w1 = s.root("w1");
  recordArt(w1, {
    files: [join(w1, "art/new.png")],
    origin: "generated",
    actor: { type: "agent", name: "jen", via: "mcp" },
    generator: { tool: "jen-generate", provider: "openai", model: "gpt-image-2", op: "generate" },
    prompt: { user: "a gem", sent: "a gem, pixel art" },
    label: "gem",
  });
  const rev = s.revIn("w1", "art/new.png", s.b.N);
  const req = { pathId: pid("art/new.png"), sha256: sha(s.b.N), rev };
  const out = importVersion(s.home, s.target("main"), req);
  assert.deepEqual(out.copied, ["art/new.png", "art/new.json"]);
  assert.deepEqual(out.unchanged, []);
  assert.equal(out.target, "Main project");
  assert.deepEqual(read(s.home, "art/new.png"), s.b.N);
  assert.deepEqual(read(s.home, "art/new.json"), s.b.NJ);
  const [rec] = recordsAt(s.home, "art/new.png");
  assert.equal(rec.artId, out.artId);
  assert.equal(rec.origin, "generated", "the source version's recorded provenance");
  assert.equal(rec.generator.model, "gpt-image-2");
  assert.equal(rec.prompt.user, "a gem");
  assert.equal(rec.actor.name, "jen");
  assert.equal(rec.label, "gem");
  const w1Id = s.target("w1").checkoutId;
  assert.deepEqual(rec.source, { kind: "imported", sha256: sha(s.b.N), fromCheckout: w1Id });
  for (const other of [w1, s.root("w2")])
    assert.deepEqual(filesNaming(s.home, other), [], "nothing written names another checkout");
  const again = importVersion(s.home, s.target("main"), req);
  assert.deepEqual(again.copied, [], "identical destination is a no-op");
  assert.deepEqual(again.unchanged, ["art/new.png", "art/new.json"]);
  assert.equal(again.artId, null);
  assert.equal(recordsAt(s.home, "art/new.png").length, 1, "no second record");
});

test("differing content is refused with the file list, then accepted with confirmOverwrite", async () => {
  const s = await importScene();
  const rev = s.revIn("w1", "art/hero.png", s.b.H2);
  const req = { pathId: pid("art/hero.png"), sha256: sha(s.b.H2), rev };
  const e = (() => {
    try {
      importVersion(s.home, s.target("main"), req);
    } catch (x) {
      return x;
    }
  })();
  assert.equal(e?.code, "OVERWRITE_NEEDS_CONFIRM");
  assert.equal(e.status, 409);
  assert.deepEqual(e.files, ["art/hero.png"]);
  assert.deepEqual(read(s.home, "art/hero.png"), s.b.H1, "nothing copied");
  assert.equal(existsSync(join(s.home, "art/hero.json")), false);
  const ok = importVersion(s.home, s.target("main"), { ...req, confirmOverwrite: true });
  assert.deepEqual(ok.copied, ["art/hero.png", "art/hero.json"]);
  assert.deepEqual(ok.unchanged, ["art/hero.png.import"]);
  assert.deepEqual(read(s.home, "art/hero.png"), s.b.H2);
  assert.deepEqual(read(s.home, "art/hero.json"), s.b.J2);
});

test("a dep at a different version in another copy is not mixed in: the inspected rev wins", async () => {
  const s = await importScene();
  const base = { pathId: pid("art/hero.png"), sha256: sha(s.b.H2), confirmOverwrite: true };
  const rev2 = s.revIn("w2", "art/hero.png", s.b.H2);
  assert.notEqual(rev2, s.revIn("w1", "art/hero.png", s.b.H2));
  const out = importVersion(s.home, s.target("main"), { ...base, rev: rev2 });
  assert.ok(out.copied.includes("art/hero.json"));
  assert.deepEqual(read(s.home, "art/hero.json"), s.b.J3, "w2's json with w2's rev");
});

test("a dependency edited after inspection answers 409 CHANGED and copies nothing", async () => {
  const s = await importScene();
  const rev = s.revIn("w1", "art/new.png", s.b.N);
  writeFileSync(join(s.root("w1"), "art/new.json"), '{"frames":9}\n');
  const req = { pathId: pid("art/new.png"), sha256: sha(s.b.N), rev };
  assert.throws(
    () => importVersion(s.home, s.target("main"), req),
    (e) => e.code === "CHANGED" && e.status === 409 && /^[0-9a-f]{64}$/.test(e.rev),
  );
  assert.equal(existsSync(join(s.home, "art/new.png")), false);
  assert.equal(existsSync(join(s.home, "art/new.json")), false);
});

test("a text dependency naming another checkout's folder is refused", async () => {
  const s = await importScene();
  const w1 = s.root("w1");
  writeFileSync(join(w1, "art/new.json"), JSON.stringify({ image: join(w1, "art/new.png") }));
  const rev = s.revIn("w1", "art/new.png", s.b.N);
  const req = { path: "art/new.png", sha256: sha(s.b.N), rev };
  assert.throws(
    () => importVersion(s.home, s.target("w2"), req),
    (e) => e.code === "FOREIGN_PATH" && e.files.includes("art/new.json"),
  );
  assert.equal(existsSync(join(s.root("w2"), "art/new.png")), false);
});

test("dest places the version and its deps under a folder of the target; bad input refused", async () => {
  const s = await importScene();
  const rev = s.revIn("w1", "art/new.png", s.b.N);
  const req = { path: "art/new.png", sha256: sha(s.b.N), rev, dest: "Game/imported" };
  const out = importVersion(s.home, s.target("w2"), req);
  assert.deepEqual(out.copied, ["Game/imported/new.png", "Game/imported/new.json"]);
  assert.deepEqual(read(s.root("w2"), "Game/imported/new.png"), s.b.N);
  assert.equal(existsSync(join(s.home, "Game/imported/new.png")), false, "only the target");
  const bad = (over, code) =>
    assert.throws(
      () => importVersion(s.home, s.target("w2"), { ...req, ...over }),
      (e) => e.code === code,
    );
  bad({ dest: "../out" }, "BAD_DEST");
  bad({ rev: "x" }, "BAD_ARGS");
  bad({ sha256: "0".repeat(64) }, "NOT_FOUND");
  bad({ path: "art/none.png" }, "NOT_FOUND");
  assert.throws(
    () => importVersion(s.home, null, req),
    (e) => e.code === "WORKDIR_REQUIRED",
  );
});

test("a source worktree that vanished after viewing: import and refs answer 404, nothing copied", async () => {
  const s = await importScene();
  const rev = s.revIn("w1", "art/new.png", s.b.N);
  const sel = { pathId: pid("art/new.png"), sha256: sha(s.b.N) };
  const target = s.target("w2");
  rmSync(s.root("w1"), { recursive: true, force: true }); // deleted by hand or agent cleanup
  assert.throws(
    () => importVersion(s.home, target, { ...sel, rev }),
    (e) => e.code === "NOT_FOUND" && e.status === 404,
  );
  assert.equal(existsSync(join(s.root("w2"), "art/new.png")), false);
  assert.equal(existsSync(join(s.root("w2"), "art/new.json")), false);
  const studio = { root: join(s.home, "store-unused"), repoRoot: s.home, cfg: {} };
  const args = {
    prompt: "p",
    model: "gpt-image-2.5-flare",
    out: "art/x.png",
    refs: [{ role: "style", ...sel }],
  };
  assert.throws(
    () => resolveJobPlan(args, { studio, target }),
    (e) => e.code === "NOT_FOUND",
  );
});
