// The immutable review snapshot (codex integration plan §2.7, Phase 3 acceptance): the reviewed
// bytes match the manifest hashes, a ref moved after capture changes nothing captured, and a --live
// input edited mid-run is reported stale. Real git, in throwaway repositories; no codex anywhere.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  captureSnapshot,
  hashLive,
  REVIEW_DIR,
  readInside,
  repoRel,
  sha256,
  staleInputs,
  verifySnapshot,
} from "./codex-snapshot.mjs";
import { execFileSync } from "./env-child.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const git = (root, ...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
const write = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const commit = (root, msg) => {
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", msg);
  return git(root, "rev-parse", "HEAD").trim();
};

/** main: a.txt, lib/b.txt  ->  feature: a.txt changed, c.txt added, lib/b.txt deleted. */
export function fixtureRepo() {
  const root = makeTempDir("codex-snap-repo-");
  git(root, "init", "-q", "-b", "main");
  for (const [k, v] of [
    ["user.email", "t@example.invalid"],
    ["user.name", "t"],
    ["core.autocrlf", "false"],
    ["core.hooksPath", ".no-hooks"],
    ["commit.gpgsign", "false"],
  ])
    git(root, "config", k, v);
  write(root, "a.txt", "alpha\n");
  write(root, "lib/b.txt", "bravo\n");
  const mainSha = commit(root, "base");
  git(root, "checkout", "-q", "-b", "feature");
  write(root, "a.txt", "alpha changed\n");
  write(root, "c.txt", "charlie\n");
  git(root, "rm", "-q", "lib/b.txt");
  const headSha = commit(root, "change");
  return {
    root,
    mainSha,
    headSha,
    git: (...a) => git(root, ...a),
    write: (r, t) => write(root, r, t),
    commit: (m) => commit(root, m),
  };
}

const snapDir = () => join(makeTempDir("codex-snap-out-"), "snapshot");

test("--base: the reviewed bytes are the head blobs and match the manifest hashes", () => {
  const f = fixtureRepo();
  const s = captureSnapshot({ root: f.root, snapDir: snapDir(), base: "main" });
  assert.deepEqual(Object.keys(s.manifest.files).sort(), ["a.txt", "c.txt"]);
  assert.deepEqual(s.manifest.refs, {
    head: { ref: "HEAD", sha: f.headSha },
    base: { ref: "main", sha: f.mainSha },
  });
  for (const file of s.files) {
    const bytes = readFileSync(file.abs);
    assert.equal(sha256(bytes), s.manifest.files[file.rel].sha256, file.rel);
    assert.equal(bytes.toString("utf8"), f.git("show", `${f.headSha}:${file.rel}`), file.rel);
  }
  const patch = readFileSync(s.patchPath);
  assert.equal(sha256(patch), s.manifest.patch.sha256);
  assert.equal(patch.toString("utf8"), f.git("diff", `${f.mainSha}...${f.headSha}`));
  assert.equal(sha256(readFileSync(s.manifestPath)), s.manifestHash);
  assert.deepEqual(verifySnapshot(s.snapDir, s.manifest, s.manifestHash), []);
});

test("moving the refs after capture does not change the reviewed patch or files", () => {
  const f = fixtureRepo();
  const s = captureSnapshot({ root: f.root, snapDir: snapDir(), base: "main" });
  const patchBefore = readFileSync(s.patchPath, "utf8");
  // Both refs move: a new commit on HEAD, and the base branch reset elsewhere.
  f.write("a.txt", "alpha moved on\n");
  f.write("d.txt", "delta\n");
  f.commit("later");
  f.git("branch", "-f", "main", f.headSha);
  assert.deepEqual(verifySnapshot(s.snapDir, s.manifest, s.manifestHash), []);
  assert.equal(readFileSync(s.patchPath, "utf8"), patchBefore);
  assert.equal(readFileSync(join(s.snapDir, "a.txt"), "utf8"), "alpha changed\n");
  // Not vacuous: a capture taken NOW sees the moved refs.
  const again = captureSnapshot({ root: f.root, snapDir: snapDir(), base: "main" });
  assert.notEqual(again.manifest.refs.base.sha, s.manifest.refs.base.sha);
  assert.notEqual(again.manifestHash, s.manifestHash);
});

test("--uncommitted captures the current bytes of changed and untracked files", () => {
  const f = fixtureRepo();
  f.write("a.txt", "dirty edit\n");
  f.write("new/untracked.txt", "fresh\n");
  const s = captureSnapshot({ root: f.root, snapDir: snapDir(), uncommitted: true });
  assert.deepEqual(Object.keys(s.manifest.files).sort(), ["a.txt", "new/untracked.txt"]);
  assert.equal(readFileSync(join(s.snapDir, "a.txt"), "utf8"), "dirty edit\n");
  assert.equal(readFileSync(s.patchPath, "utf8"), f.git("diff", "HEAD"));
  assert.equal(s.manifest.refs.base, undefined);
});

test("--target and --context are copied with their roles; a directory context is expanded", () => {
  const f = fixtureRepo();
  f.write("docs/plan.md", "# plan\n");
  f.write("ctx/one.txt", "1\n");
  f.write("ctx/deep/two.txt", "2\n");
  const s = captureSnapshot({
    root: f.root,
    snapDir: snapDir(),
    targets: ["docs/plan.md"],
    contexts: ["ctx"],
  });
  const roles = Object.fromEntries(Object.entries(s.manifest.files).map(([k, v]) => [k, v.role]));
  assert.deepEqual(roles, {
    "docs/plan.md": "target",
    "ctx/one.txt": "context",
    "ctx/deep/two.txt": "context",
  });
  assert.equal(s.patchPath, null);
});

test("a tampered snapshot file, patch or manifest is reported by verifySnapshot", () => {
  const f = fixtureRepo();
  const s = captureSnapshot({ root: f.root, snapDir: snapDir(), base: "main" });
  writeFileSync(join(s.snapDir, "c.txt"), "rewritten by the reviewer\n");
  writeFileSync(s.patchPath, "");
  assert.deepEqual(verifySnapshot(s.snapDir, s.manifest, s.manifestHash).sort(), [
    `${REVIEW_DIR}/patch.diff`,
    "c.txt",
  ]);
  writeFileSync(s.manifestPath, "{}");
  assert.ok(
    verifySnapshot(s.snapDir, s.manifest, s.manifestHash).includes(`${REVIEW_DIR}/manifest.json`),
  );
});

test("containment: an input outside the repository, or one colliding with the review dir, is refused", () => {
  const f = fixtureRepo();
  const outside = join(makeTempDir("codex-snap-outside-"), "x.txt");
  writeFileSync(outside, "x");
  assert.throws(() => repoRel(f.root, outside), /outside the repository/);
  assert.throws(() => repoRel(f.root, "../x.txt"), /outside the repository/);
  assert.throws(
    () => captureSnapshot({ root: f.root, snapDir: snapDir(), targets: [outside] }),
    /outside the repository/,
  );
  f.write(`${REVIEW_DIR}/evil.txt`, "x");
  assert.throws(
    () =>
      captureSnapshot({ root: f.root, snapDir: snapDir(), targets: [`${REVIEW_DIR}/evil.txt`] }),
    /collides/,
  );
});

test("--live: an input edited after the launch-time hash is reported stale, an untouched one is not", () => {
  const f = fixtureRepo();
  f.write("docs/plan.md", "# plan v1\n");
  const before = hashLive({ root: f.root, base: "main", targets: ["docs/plan.md"] });
  assert.deepEqual(Object.keys(before.files).sort(), ["a.txt", "c.txt", "docs/plan.md"]);
  assert.deepEqual(staleInputs(f.root, before), []);
  f.write("docs/plan.md", "# plan v2\n");
  assert.deepEqual(staleInputs(f.root, before), ["docs/plan.md"]);
});

/** Make a link, or return null when this box does not permit it (unprivileged Windows). */
function tryLink(target, path, type) {
  try {
    symlinkSync(target, path, type);
    return path;
  } catch {
    return null;
  }
}

test("a symlinked file or directory pointing outside the repository is never dereferenced", (t) => {
  const f = fixtureRepo();
  const secretDir = makeTempDir("codex-snap-secret-");
  writeFileSync(join(secretDir, "auth.json"), "SECRET-TOKEN-BYTES");
  mkdirSync(join(f.root, "ctx"), { recursive: true });
  const fileLink = tryLink(
    join(secretDir, "auth.json"),
    join(f.root, "ctx", "auth-link.json"),
    "file",
  );
  // A junction needs no privilege on Windows; elsewhere "junction" is ignored and a dir link is made.
  const dirLink = tryLink(secretDir, join(f.root, "ctx", "home-link"), "junction");
  if (!fileLink && !dirLink) return t.skip("this box permits neither symlinks nor junctions");
  f.write("ctx/real.txt", "real\n");
  const s = captureSnapshot({ root: f.root, snapDir: snapDir(), contexts: ["ctx"] });
  for (const file of s.files)
    assert.doesNotMatch(readFileSync(file.abs, "utf8"), /SECRET-TOKEN-BYTES/, file.rel);
  assert.equal(readFileSync(join(s.snapDir, "ctx/real.txt"), "utf8"), "real\n");
  if (fileLink) {
    assert.equal(s.manifest.files["ctx/auth-link.json"].link, true, "captured as a link");
    assert.match(readFileSync(join(s.snapDir, "ctx/auth-link.json"), "utf8"), /auth\.json$/);
  }
  if (dirLink) {
    assert.equal(s.manifest.files["ctx/home-link"].link, true, "a directory link is not descended");
    assert.equal(s.manifest.files["ctx/home-link/auth.json"], undefined);
  }
  // A path whose PARENT directory is a link out of the repo is skipped and recorded, never read.
  if (dirLink) {
    const live = hashLive({ root: f.root, uncommitted: true });
    assert.equal(live.files["ctx/home-link/auth.json"], undefined);
    const got = readInside(f.root, "ctx/home-link/auth.json");
    assert.equal(got.skip, "resolves outside the repository");
    assert.equal(got.buf, undefined);
  }
  // A target that IS a link out of the repository is refused outright.
  if (fileLink)
    assert.throws(() => repoRel(f.root, "ctx/auth-link.json"), /outside the repository/);
});
