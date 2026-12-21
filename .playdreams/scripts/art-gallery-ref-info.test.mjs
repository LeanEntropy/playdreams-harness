// P2: GET gallery/ref/<sha256>/info (plan 2026-11-20 §6.9): the details strip under a reference —
// sha256, bytes, dimensions, type, where it lives, committed, and every record that used it.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { REFS_REL } from "./art-refs.mjs";
import { registryPaths } from "./art-registry.mjs";
import { recordArt } from "./art-registry-record.mjs";
import { assertNoAbsPath, call, makeRepo, png } from "./lib/art-gallery-testkit.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");
const record = (root, rel, refs) =>
  recordArt(root, {
    files: [join(root, rel)],
    origin: "generated",
    actor: { type: "agent", name: "jen" },
    refs,
  }).artId;

function scene() {
  const ref = png(6, 5, 3);
  const r = makeRepo("p2-info-", { "Game/a.png": png(1), "Game/b.png": png(2) });
  const a = record(r.repoRoot, "Game/a.png", [
    { role: "style", bytes: ref, mimeType: "image/png" },
  ]);
  const b = record(r.repoRoot, "Game/b.png", [{ role: "pose", bytes: ref, mimeType: "image/png" }]);
  return { ...r, ref, a, b };
}

test("ref/<sha>/info: bytes, dimensions, type, committed and every record that used it", async () => {
  const s = scene();
  const r = await call(s.ctx, "GET", `gallery/ref/${sha(s.ref)}/info`);
  assert.equal(r.status, 200);
  const info = r.json;
  assert.equal(info.sha256, sha(s.ref));
  assert.equal(info.available, true);
  assert.equal(info.bytes, s.ref.length);
  assert.deepEqual([info.w, info.h], [5, 3]);
  assert.equal(info.type, "image/png");
  assert.equal(info.committed, true, "a stored copy in the committed refs/");
  assert.equal(info.lives, "stored");
  assert.deepEqual(
    info.usedBy.map((u) => [u.artId, u.path, u.role]).sort(),
    [
      [s.a, "Game/a.png", "style"],
      [s.b, "Game/b.png", "pose"],
    ].sort(),
  );
  assertNoAbsPath(r, s.repoRoot);
});

test("ref/<sha>/info 404s an unknown sha; a ref with no bytes here says so", async () => {
  const s = scene();
  assert.equal((await call(s.ctx, "GET", `gallery/ref/${"0".repeat(64)}/info`)).status, 404);
  assert.equal((await call(s.ctx, "GET", `gallery/ref/${sha(s.ref)}/nope`)).status, 404);
  rmSync(join(s.repoRoot, REFS_REL, `${sha(s.ref)}.png`), { force: true });
  rmSync(join(registryPaths(s.repoRoot).blobs, `${sha(s.ref)}.png`), { force: true });
  const gone = (await call(s.ctx, "GET", `gallery/ref/${sha(s.ref)}/info`)).json;
  assert.equal(gone.available, false);
  assert.equal(gone.committed, false);
  assert.equal(gone.bytes, null);
  assert.equal(gone.usedBy.length, 2, "who used it is known without the bytes");
  const item = (await call(s.ctx, "GET", `gallery/item/${s.a}`)).json;
  assert.equal(item.record.refs[0].available, false, "the drawer renders the placeholder");
});
