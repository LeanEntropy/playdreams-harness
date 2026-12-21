import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  assertStoreIgnored,
  IGNORE_RULE,
  paths,
  STORE_REL,
  storeRoot,
} from "./sprite-studio-paths.mjs";

function freshRoot(prefix) {
  const root = makeTempDir(prefix);
  mkdirSync(join(root, STORE_REL), { recursive: true });
  return root;
}

test("STORE_REL is the documented store location", () => {
  assert.equal(STORE_REL, ".playdreams/var/jen/sprite-studio");
  // A non-git root is resolved (studioHome), so "/proj" gains the drive letter on Windows.
  assert.equal(storeRoot("/proj"), join(resolve("/proj"), STORE_REL));
});

test("paths derives every store file from validated ids", () => {
  const root = freshRoot("ss-paths-");
  const p = paths(storeRoot(root));
  assert.ok(p.library.endsWith(join("sprite-studio", "library.json")));
  assert.ok(p.ledgerEvents.endsWith(join("ledger", "events.jsonl")));
  assert.ok(p.ledgerLock.endsWith(join("ledger", "ledger.lock")));
  assert.ok(p.sessionToken.endsWith("session-token"));
  assert.ok(p.storeLockFor("goblin").endsWith(join("goblin", "store.lock")));
  assert.ok(p.spriteSet("goblin").endsWith(join("goblin", "sprite-set.json")));
  assert.ok(p.actionDir("goblin", "idle").endsWith(join("actions", "idle")));
  assert.ok(p.idemFile("sk_9f3c").endsWith(join("idem", "sk_9f3c.json")));
});

test("paths refuses a bad id before any filesystem access", () => {
  const root = freshRoot("ss-paths-bad-");
  const p = paths(storeRoot(root));
  assert.throws(
    () => p.spriteSet("../etc"),
    (e) => e.code === "BAD_ID",
  );
  assert.throws(
    () => p.spriteSet("Goblin"),
    (e) => e.code === "BAD_ID",
  );
  assert.throws(
    () => p.actionDir("goblin", "nul"),
    (e) => e.code === "BAD_ID",
  );
  assert.throws(
    () => p.idemFile("../../escape"),
    (e) => e.code === "BAD_ID",
  );
});

test("assertStoreIgnored throws STORE_NOT_IGNORED when git check-ignore does not match", () => {
  const root = freshRoot("ss-paths-ign-");
  assert.throws(
    () => assertStoreIgnored(storeRoot(root), { exec: () => ({ status: 1 }) }),
    (e) =>
      e.code === "STORE_NOT_IGNORED" && e.message.includes("**/.playdreams/var/jen/sprite-studio/"),
  );
  assert.doesNotThrow(() => assertStoreIgnored(storeRoot(root), { exec: () => ({ status: 0 }) }));
});

test("the real repo ignores the real store root", () => {
  // The rule must be LIVE in .gitignore, not merely planned.
  assert.doesNotThrow(() => assertStoreIgnored(storeRoot(process.cwd())));
});

test("the collection and job paths are contained, and the four per-character paths are gone", () => {
  const root = freshRoot("ss-paths-images-");
  const p = paths(storeRoot(root));
  assert.equal(basename(p.imagesIndex), "images.json");
  assert.equal(basename(p.imagesLock), "images.lock");
  assert.ok(p.imagesDir.endsWith(join("sprite-studio", "images")));
  assert.equal(basename(p.imageFile("i-012", "goblin-scout")), "i-012-goblin-scout.png");
  assert.equal(basename(p.imageFile("i-012", "")), "i-012.png");
  assert.ok(p.jobsDir.endsWith(join("sprite-studio", "jobs")));
  assert.equal(basename(p.jobFile("i-012")), "i-012.json");
  assert.equal(basename(p.jobLockFor("i-012")), "i-012.lock");
  for (const gone of ["referencesDir", "referenceFile", "requestsDir", "requestFile"])
    assert.equal(p[gone], undefined, `${gone} must not survive the move to the collection`);
});

test("imageFile re-validates BOTH halves, so a hand-edited record cannot become a path", () => {
  const p = paths(storeRoot(freshRoot("ss-paths-imgbad-")));
  for (const badId of ["i-12", "i-0012", "../i-012", "i-012/x", "i-000", ""])
    assert.throws(
      () => p.imageFile(badId, "ok"),
      (e) => e.code === "BAD_ID",
      `${JSON.stringify(badId)} must not become a path`,
    );
  for (const badSlug of ["../evil", "a/b", "UPPER", "con", "-lead", "x".repeat(49)])
    assert.throws(
      () => p.imageFile("i-012", badSlug),
      (e) => e.code === "BAD_ID",
      `${JSON.stringify(badSlug)} must not become a path`,
    );
  // The job paths take the id alone, and it is canonical there too.
  for (const badId of ["i-12", "nul", "../x"]) {
    assert.throws(
      () => p.jobFile(badId),
      (e) => e.code === "BAD_ID",
    );
    assert.throws(
      () => p.jobLockFor(badId),
      (e) => e.code === "BAD_ID",
    );
  }
});

// A03: in a repo whose .gitignore has a CRLF blank line, `check-ignore --no-index "<dir>/"` reports
// ANY directory as ignored, so the store (holding the session token) passed while not ignored.
function crlfRepo(prefix, lines) {
  const dir = join(makeTempDir(prefix), "repo");
  mkdirSync(dir, { recursive: true });
  assert.equal(spawnSync("git", ["init", "-q", dir], { windowsHide: true }).status, 0);
  writeFileSync(join(dir, ".gitignore"), lines.map((l) => `${l}\r\n`).join(""));
  return dir;
}

test("assertStoreIgnored refuses an unignored store in a CRLF .gitignore with a blank line", () => {
  const repo = crlfRepo("ss-ign-none-", ["node_modules/", "", "*.log"]);
  assert.throws(
    () => assertStoreIgnored(storeRoot(repo), { cwd: repo }),
    (e) => e.code === "STORE_NOT_IGNORED",
  );
});

test("assertStoreIgnored accepts the dir-only rule before the store exists", () => {
  const repo = crlfRepo("ss-ign-rule-", ["node_modules/", "", IGNORE_RULE]);
  assert.doesNotThrow(() => assertStoreIgnored(storeRoot(repo), { cwd: repo }));
});

// A worktree launch derives the PRIMARY tree's store while its cwd is the worktree: git must be
// asked in the store's own repository, or the ignored store reads as "outside repository".
test("assertStoreIgnored asks git in the store's own repo, not the caller's cwd", () => {
  const repo = crlfRepo("ss-ign-own-", [IGNORE_RULE]);
  const other = crlfRepo("ss-ign-other-", []);
  assert.doesNotThrow(() => assertStoreIgnored(storeRoot(repo), { cwd: other }));
  assert.doesNotThrow(() => assertStoreIgnored(storeRoot(repo)));
});

// Fix round, finding 1: a negation rule can re-include the secret while a probe file stays
// ignored (`sprite-studio/*` + `!sprite-studio/session-token`). The real secret leaves are checked.
test("assertStoreIgnored refuses a store whose session-token is re-included by a negation", () => {
  const repo = crlfRepo("ss-ign-neg-", [
    "**/.playdreams/var/jen/sprite-studio/*",
    "!**/.playdreams/var/jen/sprite-studio/session-token",
  ]);
  assert.throws(
    () => assertStoreIgnored(storeRoot(repo), { cwd: repo }),
    (e) => e.code === "STORE_NOT_IGNORED" && /session-token/.test(e.message),
  );
});

test("assertStoreIgnored refuses a store whose tmp/ staging dir is re-included", () => {
  const repo = crlfRepo("ss-ign-negtmp-", [
    "**/.playdreams/var/jen/sprite-studio/*",
    "!**/.playdreams/var/jen/sprite-studio/tmp/",
  ]);
  assert.throws(
    () => assertStoreIgnored(storeRoot(repo), { cwd: repo }),
    (e) => e.code === "STORE_NOT_IGNORED" && /tmp/.test(e.message),
  );
});

// Fix round, finding 2: the outer repo's ignore rule does not protect a store that is (or sits
// inside) a nested repo, or whose root is a symlink into somewhere else.
test("assertStoreIgnored refuses a nested git repo at or above the store root", () => {
  const inStore = crlfRepo("ss-nested-", [IGNORE_RULE]);
  mkdirSync(storeRoot(inStore), { recursive: true });
  assert.equal(
    spawnSync("git", ["init", "-q", storeRoot(inStore)], { windowsHide: true }).status,
    0,
  );
  assert.throws(
    () => assertStoreIgnored(storeRoot(inStore), { cwd: inStore }),
    (e) => e.code === "STORE_UNSAFE_ROOT" && /nested git/.test(e.message),
  );
  // A gitlink FILE (a worktree or submodule) on the way down counts the same.
  const gitlink = crlfRepo("ss-gitlink-", [IGNORE_RULE]);
  mkdirSync(join(gitlink, ".playdreams", "var"), { recursive: true });
  writeFileSync(join(gitlink, ".playdreams", "var", ".git"), "gitdir: ../elsewhere\n");
  assert.throws(
    () => assertStoreIgnored(storeRoot(gitlink), { cwd: gitlink }),
    (e) => e.code === "STORE_UNSAFE_ROOT",
  );
});

test("assertStoreIgnored refuses a store root that is a symlink into another repo", (t) => {
  const repo = crlfRepo("ss-link-", [IGNORE_RULE]);
  const other = crlfRepo("ss-link-other-", []);
  mkdirSync(join(other, "store"), { recursive: true });
  mkdirSync(join(repo, ".playdreams", "var", "jen"), { recursive: true });
  try {
    // A junction needs no privilege on Windows; elsewhere a plain directory symlink.
    symlinkSync(
      join(other, "store"),
      storeRoot(repo),
      process.platform === "win32" ? "junction" : "dir",
    );
  } catch (e) {
    t.skip(`symlink creation not permitted here (${e.code})`);
    return;
  }
  assert.throws(
    () => assertStoreIgnored(storeRoot(repo), { cwd: repo }),
    (e) => e.code === "STORE_UNSAFE_ROOT" && /symlink/.test(e.message),
  );
});

test("assertStoreIgnored: a `..name` store root is inside its repository; `..` is not", () => {
  const repo = makeTempDir("ss-dotdot-");
  const exec = () => ({ status: 0 });
  assert.doesNotThrow(() => assertStoreIgnored(join(repo, "..store"), { cwd: repo, exec }));
  assert.throws(
    () => assertStoreIgnored(join(repo, "..", "store"), { cwd: repo, exec }),
    (e) => e.code === "STORE_UNSAFE_ROOT" && /outside its repository/.test(e.message),
  );
});
