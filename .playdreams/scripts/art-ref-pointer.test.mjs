// Refs that are project files (plan 2026-11-20 §6.9, task P1b): a ref whose bytes are a committed
// project file is recorded as a pointer { path, sha256, gitId } and never copied into refs/; it
// resolves from the path, then from git by blob id once the file is edited or deleted. Anything
// else (an outside upload, a file under .playdreams/var, an uncommitted file) is copied as before.
// The migration turns a refs/ copy that duplicates a committed file into a pointer stub.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { migrateRefs, REFS_REL, refPath, resolveRef } from "./art-refs.mjs";
import { loadIndex, registryPaths } from "./art-registry.mjs";
import { recordArt } from "./art-registry-record.mjs";
import { HARNESS_GITATTRIBUTES_LINES, HARNESS_GITIGNORE_LINES } from "./install-into.mjs";
import { call, png } from "./lib/art-gallery-testkit.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { PORT, TOKEN } from "./lib/sprite-studio-api-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");
const put = (root, rel, buf) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), buf);
};
const refsOf = (root) => {
  try {
    return readdirSync(join(root, REFS_REL)).sort();
  } catch {
    return [];
  }
};
const blobAbs = (root, d) => join(registryPaths(root).blobs, `${d}.png`);
const g = (cwd, ...args) =>
  execFileSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

function gitRepo(t) {
  const base = makeTempDir("p1b-");
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, "repo");
  mkdirSync(root);
  g(root, "init", "-q", "-b", "main");
  g(root, "config", "user.email", "t@example.com");
  g(root, "config", "user.name", "T");
  put(root, ".gitignore", Buffer.from(`${HARNESS_GITIGNORE_LINES.join("\n")}\n`));
  put(root, ".gitattributes", Buffer.from(`${HARNESS_GITATTRIBUTES_LINES.join("\n")}\n`));
  put(root, ".playdreams/config.json", Buffer.from(JSON.stringify({ gameDir: "Game" })));
  put(root, "Game/art/ref.png", png(60, 3, 3));
  g(root, "add", "-A");
  g(root, "commit", "-q", "-m", "init");
  return root;
}

const record = (root, ref, out = "Game/art/out.png") => {
  put(root, out, png(61));
  const res = recordArt(root, {
    files: [join(root, out)],
    origin: "generated",
    generator: { tool: "jen-generate", provider: "openai", model: "m" },
    prompt: { user: "a hero", sent: "a hero" },
    refs: [{ role: "style", mimeType: "image/png", ...ref }],
  });
  assert.ok(res.artId);
  return loadIndex(root).records.get(res.artId).refs[0];
};

test("a committed project PNG is a pointer: nothing in refs/, resolves from the path, then git", (t) => {
  const root = gitRepo(t);
  const bytes = png(60, 3, 3);
  const d = sha(bytes);
  const r = record(root, { path: join(root, "Game/art/ref.png"), bytes });
  assert.equal(r.path, "Game/art/ref.png");
  assert.equal(r.sha256, d);
  assert.equal(r.gitId, g(root, "rev-parse", "HEAD:Game/art/ref.png"));
  assert.equal(r.project, true);
  assert.deepEqual(refsOf(root), [], "no copy of a project file in refs/");
  const at = () => resolveRef(root, d, "png", { pointer: r });
  assert.equal(at().where, "project");
  assert.ok(at().bytes.equals(bytes));
  // Edited: the path no longer matches; with the blobs/ cache gone, git serves the exact bytes once.
  put(root, "Game/art/ref.png", png(62, 3, 3));
  rmSync(registryPaths(root).blobs, { recursive: true, force: true });
  const viaGit = at();
  assert.equal(viaGit.where, "git");
  assert.ok(viaGit.bytes.equals(bytes));
  assert.ok(existsSync(blobAbs(root, d)), "git's bytes are cached in the ignored blobs/");
  assert.equal(at().where, "blobs", "git runs once per ref");
  // Deleted: the same.
  unlinkSync(join(root, "Game/art/ref.png"));
  rmSync(registryPaths(root).blobs, { recursive: true, force: true });
  assert.equal(at().where, "git");
  assert.ok(at().bytes.equals(bytes));
});

test("not a committed project file: an upload, a .playdreams/var file and an uncommitted file are copied", (t) => {
  const root = gitRepo(t);
  const upload = png(63);
  const a = record(root, { bytes: upload });
  assert.equal(a.project, undefined);
  assert.equal(a.gitId, undefined);
  const varBytes = png(64);
  put(root, ".playdreams/var/art/tmp/mid.png", varBytes);
  const b = record(root, { path: join(root, ".playdreams/var/art/tmp/mid.png"), bytes: varBytes });
  assert.equal(b.project, undefined);
  const loose = png(65);
  put(root, "Game/art/loose.png", loose);
  const c = record(root, { path: join(root, "Game/art/loose.png"), bytes: loose });
  assert.equal(c.project, undefined, "uncommitted: copied so it survives");
  assert.deepEqual(refsOf(root), [upload, varBytes, loose].map((x) => `${sha(x)}.png`).sort());
  // A committed path whose bytes differ from the ref is not a pointer either.
  const other = png(66, 3, 3);
  const e = record(root, { path: join(root, "Game/art/ref.png"), bytes: other });
  assert.equal(e.project, undefined);
  assert.ok(existsSync(refPath(root, sha(other), "png")));
});

test("migration never copies a pointer and dedupes a refs/ copy of a committed file", (t) => {
  const root = gitRepo(t);
  const bytes = png(60, 3, 3);
  const d = sha(bytes);
  record(root, { path: join(root, "Game/art/ref.png"), bytes });
  const upload = png(67);
  record(root, { bytes: upload });
  // Recorded while uncommitted (so copied into refs/), committed later: a duplicate copy.
  const legacyBytes = png(68, 3, 3);
  put(root, "Game/art/legacy.png", legacyBytes);
  const legacy = record(root, { path: join(root, "Game/art/legacy.png"), bytes: legacyBytes });
  assert.equal(legacy.project, undefined);
  assert.ok(existsSync(refPath(root, sha(legacyBytes), "png")));
  g(root, "add", "Game/art/legacy.png");
  g(root, "commit", "-q", "-m", "legacy");
  const first = migrateRefs(root);
  assert.equal(first.deduped, 1);
  assert.equal(first.pointed, 1, "the pointer ref is never copied");
  assert.ok(!existsSync(refPath(root, sha(legacyBytes), "png")), "the duplicate copy is gone");
  assert.ok(existsSync(refPath(root, sha(upload), "png")), "an upload's copy is kept");
  assert.ok(!existsSync(refPath(root, d, "png")));
  const hit = resolveRef(root, sha(legacyBytes), "png");
  assert.equal(hit.where, "project");
  assert.ok(hit.bytes.equals(legacyBytes));
  unlinkSync(join(root, "Game/art/legacy.png"));
  rmSync(registryPaths(root).blobs, { recursive: true, force: true });
  assert.ok(resolveRef(root, sha(legacyBytes), "png").bytes.equals(legacyBytes), "via git");
  const second = migrateRefs(root);
  assert.equal(second.copied, 0);
  assert.equal(second.deduped, 0, "idempotent");
});

test("the ref info route and the item's refs say where a ref lives", async (t) => {
  const root = gitRepo(t);
  const bytes = png(60, 3, 3);
  record(root, { path: join(root, "Game/art/ref.png"), bytes });
  const upload = png(69);
  record(root, { bytes: upload }, "Game/art/out2.png");
  const ctx = { repoRoot: root, port: PORT, token: TOKEN };
  const p = await call(ctx, "GET", `gallery/ref/${sha(bytes)}/info`);
  assert.equal(p.status, 200);
  assert.equal(p.json.lives, "project");
  assert.equal(p.json.label, "project file: Game/art/ref.png");
  assert.equal(p.json.available, true);
  const s = await call(ctx, "GET", `gallery/ref/${sha(upload)}/info`);
  assert.equal(s.json.lives, "stored");
  assert.equal(s.json.label, "stored copy");
  const bad = await call(ctx, "GET", `gallery/ref/${sha(upload)}/nope`);
  assert.equal(bad.status, 404);
  const served = await call(ctx, "GET", `gallery/ref/${sha(bytes)}`);
  assert.equal(served.status, 200);
  assert.ok(Buffer.from(served.body).equals(bytes));
  const rec = [...loadIndex(root).records.values()].find(
    (x) => x.file?.path === "Game/art/out.png",
  );
  const got = await call(ctx, "GET", `gallery/item/${rec.artId}`);
  assert.equal(got.json.record.refs[0].lives, "project file: Game/art/ref.png");
});
