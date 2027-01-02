// The Keys page write primitives: a failed write leaves no temp file, a no-clobber create
// never overwrites a file that appeared first, posix modes hold, and errors carry no content.
import assert from "node:assert/strict";
import nodeFs, { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  assertIgnored,
  createNoClobber,
  createVersioner,
  replaceFile,
  withFileLock,
} from "./env-file-commit.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const CANARY = "pdcanary_commit_7f3a";
const temps = (dir) => readdirSync(dir).filter((n) => n.includes(".pd-tmp-"));

test("replaceFile swaps the content and keeps the posix mode", () => {
  const dir = makeTempDir("env-commit-");
  const f = join(dir, ".env");
  writeFileSync(f, "A=1\n", { mode: 0o640 });
  replaceFile(f, `A=${CANARY}\n`);
  assert.equal(readFileSync(f, "utf8"), `A=${CANARY}\n`);
  if (process.platform !== "win32") assert.equal(statSync(f).mode & 0o777, 0o640);
  assert.deepEqual(temps(dir), []);
});

test("an injected rename failure removes the temp file and names no content", () => {
  const dir = makeTempDir("env-commit-fail-");
  const f = join(dir, ".env");
  writeFileSync(f, "A=1\n");
  const fs = {
    ...nodeFs,
    renameSync: () => {
      throw Object.assign(new Error("boom"), { code: "EIO" });
    },
  };
  assert.throws(
    () => replaceFile(f, `A=${CANARY}\n`, { fs }),
    (e) => e.code === "WRITE_FAILED" && !e.message.includes(CANARY),
  );
  assert.deepEqual(temps(dir), [], "the temp file is gone");
  assert.equal(readFileSync(f, "utf8"), "A=1\n");
});

test("createNoClobber: a destination created first survives byte for byte", () => {
  const dir = makeTempDir("env-commit-race-");
  const dest = join(dir, ".env.publisher");
  writeFileSync(dest, "THEIRS=1\n");
  assert.throws(
    () => createNoClobber(dest, `MINE=${CANARY}\n`),
    (e) => e.code === "FILE_EXISTS",
  );
  assert.equal(readFileSync(dest, "utf8"), "THEIRS=1\n");
  assert.deepEqual(temps(dir), []);
  const fresh = join(dir, ".env.studio");
  createNoClobber(fresh, "A=1\n");
  assert.equal(readFileSync(fresh, "utf8"), "A=1\n");
  if (process.platform !== "win32") assert.equal(statSync(fresh).mode & 0o777, 0o600);
});

test("createNoClobber without hard links falls back to an exclusive create", () => {
  const dir = makeTempDir("env-commit-fat-");
  const dest = join(dir, ".env.publisher");
  const fs = {
    ...nodeFs,
    linkSync: () => {
      throw Object.assign(new Error("no links"), { code: "EPERM" });
    },
  };
  createNoClobber(dest, "A=1\n", { fs });
  assert.equal(readFileSync(dest, "utf8"), "A=1\n");
  assert.throws(
    () => createNoClobber(dest, "B=2\n", { fs }),
    (e) => e.code === "FILE_EXISTS",
  );
});

test("the lock is exclusive, times out as LOCKED and is released after", () => {
  const dir = makeTempDir("env-commit-lock-");
  const f = join(dir, ".env");
  const inner = withFileLock(f, () => {
    assert.ok(existsSync(`${f}.pd-lock`));
    assert.throws(
      () => withFileLock(f, () => 1, { timeoutMs: 50 }),
      (e) => e.code === "LOCKED",
    );
    return 7;
  });
  assert.equal(inner, 7);
  assert.equal(existsSync(`${f}.pd-lock`), false);
});

test("the version token is an HMAC: same bytes same token, no size in it", () => {
  const v = createVersioner();
  assert.equal(v(Buffer.from("A=1")), v(Buffer.from("A=1")));
  assert.notEqual(v(Buffer.from("A=1")), v(Buffer.from("A=2")));
  assert.notEqual(v(null), v(Buffer.from("")));
  assert.equal(v(Buffer.alloc(9000)).length, v(Buffer.from("x")).length);
  assert.notEqual(createVersioner()(Buffer.from("A=1")), v(Buffer.from("A=1")), "per-host key");
});

test("assertIgnored: outside a repo passes; an unignored path in a repo is refused", () => {
  const dir = makeTempDir("env-commit-git-");
  const notRepo = () => ({ status: 128, stderr: "fatal: not a git repository", stdout: "" });
  assert.doesNotThrow(() => assertIgnored(dir, [join(dir, ".env")], { spawn: notRepo }));
  const oneOfTwo = () => ({ status: 0, stdout: ".env\n", stderr: "" });
  assert.throws(
    () => assertIgnored(dir, [join(dir, ".env"), join(dir, ".env.pd-tmp-1")], { spawn: oneOfTwo }),
    (e) => e.code === "NOT_IGNORED",
  );
  const both = () => ({ status: 0, stdout: ".env\n.env.pd-tmp-1\n", stderr: "" });
  assert.doesNotThrow(() =>
    assertIgnored(dir, [join(dir, ".env"), join(dir, ".env.pd-tmp-1")], { spawn: both }),
  );
  const noGit = () => ({ error: Object.assign(new Error("ENOENT"), { code: "ENOENT" }) });
  assert.throws(
    () => assertIgnored(dir, [join(dir, ".env")], { spawn: noGit }),
    (e) => e.code === "GIT_CHECK_FAILED",
  );
});

test("Windows: every staging temp is restricted while still empty, on replace and on create", () => {
  const dir = makeTempDir("env-commit-acl-");
  const f = join(dir, ".env");
  writeFileSync(f, "A=1\n");
  const seen = [];
  const acl = (p) => {
    seen.push([p, readFileSync(p, "utf8")]);
    return true;
  };
  replaceFile(f, `A=${CANARY}\n`, { platform: "win32", acl });
  const fresh = join(dir, ".env.studio");
  createNoClobber(fresh, `B=${CANARY}\n`, { platform: "win32", acl });
  assert.equal(seen.length, 2, "one ACL call per save");
  for (const [p, text] of seen) {
    assert.match(p, /\.pd-tmp-/, "the temp is restricted, before the rename publishes it");
    assert.equal(text, "", "no value is in the temp when its ACL is set");
  }
  assert.equal(readFileSync(f, "utf8"), `A=${CANARY}\n`);
  assert.equal(readFileSync(fresh, "utf8"), `B=${CANARY}\n`);
  assert.deepEqual(temps(dir), []);
});

test("Windows: an ACL failure refuses the save, removes the temp and keeps the old file", () => {
  const dir = makeTempDir("env-commit-aclfail-");
  const f = join(dir, ".env");
  writeFileSync(f, "A=1\n");
  const acl = () => false;
  assert.throws(
    () => replaceFile(f, `A=${CANARY}\n`, { platform: "win32", acl }),
    (e) => e.code === "ACL_FAILED" && !e.message.includes(CANARY),
  );
  assert.equal(readFileSync(f, "utf8"), "A=1\n");
  const fresh = join(dir, ".env.studio");
  assert.throws(
    () => createNoClobber(fresh, `B=${CANARY}\n`, { platform: "win32", acl }),
    (e) => e.code === "ACL_FAILED",
  );
  assert.equal(existsSync(fresh), false, "nothing is created");
  assert.deepEqual(temps(dir), []);
});

test("no partial create: a failed exclusive-create write removes the destination it made", () => {
  const dir = makeTempDir("env-commit-partial-");
  const dest = join(dir, ".env.publisher");
  let writes = 0;
  const fs = {
    ...nodeFs,
    linkSync: () => {
      throw Object.assign(new Error("no links"), { code: "EPERM" });
    },
    // the temp write succeeds; the fallback write into the destination fails
    writeSync: (fd, text) => {
      if (++writes === 2) throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
      return nodeFs.writeSync(fd, text);
    },
  };
  assert.throws(
    () => createNoClobber(dest, `A=${CANARY}\n`, { fs }),
    (e) => e.code === "WRITE_FAILED" && !e.message.includes(CANARY),
  );
  assert.equal(existsSync(dest), false, "the half-made destination is gone");
  assert.deepEqual(temps(dir), []);
  createNoClobber(dest, "A=1\n", { fs: { ...fs, writeSync: nodeFs.writeSync } });
  assert.equal(readFileSync(dest, "utf8"), "A=1\n", "a retry does not meet FILE_EXISTS");
});

test("the version token binds the file: same bytes in another file or path differ", () => {
  const v = createVersioner();
  const bytes = Buffer.from("A=1");
  const a = "publisher\0/x/.env.publisher";
  assert.equal(v(bytes, a), v(bytes, a));
  assert.notEqual(v(bytes, a), v(bytes, "publisher\0/y/.env.publisher"));
  assert.notEqual(v(bytes, "project\0/x/.env"), v(bytes, "publisher\0/x/.env"));
  assert.notEqual(v(null, a), v(null, "project\0/x/.env"));
});
