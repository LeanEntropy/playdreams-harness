// Reference images travel with the project (plan 2026-11-20 §6.9, task P1): a ref's bytes land in
// the committed refs/ of the record's own checkout (and the local blobs/ cache), resolve refs/ →
// blobs/ → the home's copies, stay local above the size cap, migrate from blobs/ by copy only, and
// survive a clean clone and a removed worktree (one real-git test).
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  cacheRefInHome,
  migrateRefs,
  REFS_REL,
  refCapBytes,
  refPath,
  resolveRef,
} from "./art-refs.mjs";
import { loadIndex, registryPaths } from "./art-registry.mjs";
import { recordArt } from "./art-registry-record.mjs";
import { main as artStudio } from "./art-studio.mjs";
import { HARNESS_GITATTRIBUTES_LINES, HARNESS_GITIGNORE_LINES } from "./install-into.mjs";
import { call, makeRepo, png } from "./lib/art-gallery-testkit.mjs";
import { worktreeLayout } from "./lib/art-write-testkit.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { PORT, TOKEN } from "./lib/sprite-studio-api-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");
const ZERO = { copied: 0, present: 0, missing: 0, corrupt: 0, overCap: 0, pointed: 0, deduped: 0 };
const put = (root, rel, buf) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), buf);
};
const config = (extra = {}) =>
  Buffer.from(JSON.stringify({ gameDir: "Game", gameDirMode: "subdir", ...extra }));
const blobAbs = (root, digest, ext = "png") =>
  join(registryPaths(root).dir, "blobs", `${digest}.${ext}`);
const withRef = (root, rel, refBytes, fill = 1) => {
  put(root, rel, png(fill));
  return recordArt(root, {
    files: [join(root, rel)],
    origin: "generated",
    generator: { tool: "jen-generate", provider: "openai", model: "m" },
    prompt: { user: "a hero", sent: "a hero" },
    refs: [{ role: "style", bytes: refBytes, mimeType: "image/png" }],
  });
};
const refsRecorded = (root, artId) => loadIndex(root).records.get(artId).refs;
const refsOf = (root) => {
  try {
    return readdirSync(join(root, REFS_REL)).sort();
  } catch {
    return [];
  }
};

test("a new record's ref lands in refs/ of its own checkout and nowhere else", () => {
  const L = worktreeLayout("p1-own-");
  for (const r of [L.main, L.a, L.b]) put(r, ".playdreams/config.json", config());
  const ref = png(40, 3, 3);
  const res = withRef(L.a, "art/hero.png", ref);
  assert.ok(res.artId);
  const name = `${sha(ref)}.png`;
  assert.deepEqual(refsOf(L.a), [name]);
  assert.ok(readFileSync(refPath(L.a, sha(ref), "png")).equals(ref));
  assert.ok(existsSync(blobAbs(L.a, sha(ref))), "the local blobs/ cache is still written");
  assert.deepEqual(refsOf(L.main), [], "the home's committed refs/ is untouched");
  assert.deepEqual(refsOf(L.b), []);
  assert.ok(existsSync(blobAbs(L.main, sha(ref))), "harvest caches the bytes in the home's blobs/");
  const [r] = refsRecorded(L.a, res.artId);
  assert.equal(r.blob, `blobs/${name}`, "the event's blob field is unchanged");
  assert.equal(r.committed, undefined, "a committed ref carries no flag");
});

test("resolve order: the checkout's refs/, its blobs/, then the home's refs/ and blobs/", () => {
  const L = worktreeLayout("p1-order-");
  const bytes = png(41);
  const d = sha(bytes);
  put(L.a, `${REFS_REL}/${d}.png`, bytes);
  put(registryPaths(L.a).dir, `blobs/${d}.png`, bytes);
  put(L.main, `${REFS_REL}/${d}.png`, bytes);
  put(registryPaths(L.main).dir, `blobs/${d}.png`, bytes);
  const where = () => resolveRef(L.a, d, "png", { home: L.main })?.where ?? null;
  assert.equal(where(), "refs");
  unlinkSync(refPath(L.a, d, "png"));
  assert.equal(where(), "blobs");
  unlinkSync(blobAbs(L.a, d));
  assert.equal(where(), "home-refs");
  unlinkSync(refPath(L.main, d, "png"));
  assert.equal(where(), "home-blobs");
  assert.ok(resolveRef(L.a, d, "png", { home: L.main }).bytes.equals(bytes));
  unlinkSync(blobAbs(L.main, d));
  assert.equal(where(), null, "bytes nowhere on this machine: null, never a guess");
  // A corrupt copy is skipped, the next good one is served.
  put(L.a, `${REFS_REL}/${d}.png`, png(9));
  put(registryPaths(L.a).dir, `blobs/${d}.png`, bytes);
  assert.equal(where(), "blobs");
  assert.equal(resolveRef(L.a, "../../x", "png"), null, "a non-sha name is refused");
  assert.equal(resolveRef(L.a, d, "p/../g"), null, "a bad extension is refused");
});

test("a ref over the cap stays in blobs/ with committed: false", () => {
  const { repoRoot } = makeRepo("p1-cap-");
  put(repoRoot, ".playdreams/config.json", config({ artStudio: { refMaxCommitMB: 0.0001 } }));
  assert.equal(refCapBytes(repoRoot), Math.floor(0.0001 * 1024 * 1024));
  const big = randomBytes(4096);
  assert.ok(big.length > refCapBytes(repoRoot));
  const res = withRef(repoRoot, "Game/art/a.png", big);
  assert.equal(refsRecorded(repoRoot, res.artId)[0].committed, false);
  assert.deepEqual(refsOf(repoRoot), [], "nothing above the cap is committed");
  assert.ok(existsSync(blobAbs(repoRoot, sha(big))));
  put(repoRoot, ".playdreams/config.json", config());
  assert.equal(refCapBytes(repoRoot), 20 * 1024 * 1024, "default 20 MB");
});

test("migration copies and verifies, skips a corrupt blob, never deletes, and is idempotent", () => {
  const { repoRoot } = makeRepo("p1-mig-");
  const good = png(43);
  const bad = png(44);
  const big = randomBytes(4096);
  for (const [b, fill] of [
    [good, 1],
    [bad, 2],
    [big, 3],
  ])
    withRef(repoRoot, `Game/art/${fill}.png`, b, fill);
  // An older harness: only blobs/ held the bytes.
  rmSync(join(repoRoot, REFS_REL), { recursive: true, force: true });
  writeFileSync(blobAbs(repoRoot, sha(bad)), png(99)); // no longer hashes to its name
  const before = readdirSync(registryPaths(repoRoot).blobs).sort();
  const capBytes = big.length - 1;
  const first = migrateRefs(repoRoot, { capBytes });
  assert.deepEqual(first, { ...ZERO, copied: 1, corrupt: 1, overCap: 1 });
  assert.deepEqual(refsOf(repoRoot), [`${sha(good)}.png`]);
  assert.ok(readFileSync(refPath(repoRoot, sha(good), "png")).equals(good));
  assert.deepEqual(readdirSync(registryPaths(repoRoot).blobs).sort(), before, "blobs/ untouched");
  const second = migrateRefs(repoRoot, { capBytes });
  assert.deepEqual(second, { ...ZERO, present: 1, corrupt: 1, overCap: 1 });
  assert.deepEqual(refsOf(repoRoot), [`${sha(good)}.png`]);
  // The CLI runs the same migration in the cwd's checkout.
  rmSync(join(repoRoot, REFS_REL), { recursive: true, force: true });
  const out = [];
  const code = artStudio(["refs", "migrate"], {
    cwd: repoRoot,
    stdout: (s) => out.push(s),
    stderr: () => {},
  });
  assert.equal(code, 0);
  assert.equal(JSON.parse(out.join("")).copied, 2, "the default cap admits the big ref too");
});

test("the home's blobs/ cache is filled from a checkout's refs/ when its blobs/ is gone", () => {
  const L = worktreeLayout("p1-cache-");
  const bytes = png(46);
  const d = sha(bytes);
  put(L.a, `${REFS_REL}/${d}.png`, bytes);
  assert.equal(cacheRefInHome(L.a, L.main, `blobs/${d}.png`), true);
  assert.ok(readFileSync(blobAbs(L.main, d)).equals(bytes));
  assert.deepEqual(refsOf(L.main), [], "never into the home's committed refs/");
  put(L.a, `${REFS_REL}/${"e".repeat(64)}.png`, bytes);
  assert.equal(cacheRefInHome(L.a, L.main, `blobs/${"e".repeat(64)}.png`), false, "wrong hash");
});

test("gitattributes marks refs/ binary", () => {
  assert.ok(HARNESS_GITATTRIBUTES_LINES.includes(".playdreams/var/art/refs/** binary"));
});

test("real git: worktree refs stay in their branch; a clean clone serves committed refs", async () => {
  const base = makeTempDir("p1-git-");
  try {
    const g = (cwd, ...args) =>
      execFileSync("git", ["-c", "commit.gpgsign=false", ...args], {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }).trim();
    const home = join(base, "main");
    mkdirSync(home);
    g(home, "init", "-q", "-b", "main");
    g(home, "config", "user.email", "t@example.com");
    g(home, "config", "user.name", "T");
    put(home, ".gitignore", Buffer.from(`${HARNESS_GITIGNORE_LINES.join("\n")}\n`));
    put(home, ".gitattributes", Buffer.from(`${HARNESS_GITATTRIBUTES_LINES.join("\n")}\n`));
    put(home, ".playdreams/config.json", config());
    g(home, "add", "-A");
    g(home, "commit", "-q", "-m", "init");
    const wt = join(base, "wt-b");
    g(home, "worktree", "add", "-q", "-b", "agent-b", wt);
    const refB = png(47, 3, 3);
    assert.ok(withRef(wt, "art/b.png", refB).artId);
    assert.deepEqual(refsOf(wt), [`${sha(refB)}.png`]);
    assert.deepEqual(refsOf(home), [], "the home's refs/ is unchanged");
    assert.ok(existsSync(blobAbs(home, sha(refB))), "the home's blobs/ cache has the bytes");
    g(home, "worktree", "remove", "--force", wt);
    assert.equal(existsSync(wt), false);
    assert.ok(resolveRef(home, sha(refB), "png").bytes.equals(refB), "renders after removal");
    assert.deepEqual(refsOf(home), []);
    // A ref recorded in the home is committed with the registry log; a clean clone serves it.
    const refH = png(48, 3, 3);
    assert.ok(withRef(home, "Game/art/h.png", refH, 5).artId);
    assert.equal(g(home, "status", "--porcelain", "--", REFS_REL).includes(REFS_REL), true);
    g(home, "add", "-A");
    g(home, "commit", "-q", "-m", "art");
    const clone = join(base, "clone");
    g(base, "clone", "-q", home, clone);
    assert.deepEqual(refsOf(clone), [`${sha(refH)}.png`]);
    assert.equal(existsSync(registryPaths(clone).blobs), false, "blobs/ never travels");
    const ctx = { repoRoot: clone, port: PORT, token: TOKEN };
    const got = await call(ctx, "GET", `gallery/ref/${sha(refH)}`);
    assert.equal(got.status, 200);
    assert.ok(Buffer.from(got.body).equals(refH));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
