import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { defaultRunGit, overflowEvidence } from "./overflow-git.mjs";
import { overflowRepo } from "./overflow-repo-fixture.mjs";

const N = "2026-09-10.md.overflow.md";
const ev = (repo, names = [N], opts = {}) => overflowEvidence(repo.root, names, opts).files;

test("tracked and clean: preserved by a raw blob match", () => {
  const r = overflowRepo();
  r.put(N, "- dropped\n");
  r.commitAll();
  const f = ev(r)[N];
  assert.equal(f.preserved, true);
  assert.equal(f.reason, "raw");
  assert.equal(f.fullPath, r.path(N));
});

test("untracked, ignored, staged, modified and skip-worktree files are kept", () => {
  const r = overflowRepo();
  r.put("a.md.overflow.md", "a\n");
  r.put("b.md.overflow.md", "b\n");
  r.put("c.md.overflow.md", "c\n");
  r.commitAll();
  r.put("untracked.md.overflow.md", "u\n");
  writeFileSync(join(r.root, ".gitignore"), "ignored.md.overflow.md\n");
  r.put("ignored.md.overflow.md", "i\n");
  r.put("a.md.overflow.md", "a2\n");
  r.git("add", r.path("a.md.overflow.md"));
  r.put("b.md.overflow.md", "b2\n");
  r.git("update-index", "--skip-worktree", r.path("c.md.overflow.md"));
  const names = [
    "a.md.overflow.md",
    "b.md.overflow.md",
    "c.md.overflow.md",
    "untracked.md.overflow.md",
    "ignored.md.overflow.md",
  ];
  const f = ev(r, names);
  assert.equal(f["a.md.overflow.md"].reason, "staged change");
  assert.equal(f["b.md.overflow.md"].reason, "modified since HEAD");
  assert.match(f["c.md.overflow.md"].reason, /skip-worktree/);
  assert.equal(f["untracked.md.overflow.md"].reason, "untracked or ignored");
  assert.equal(f["ignored.md.overflow.md"].reason, "untracked or ignored");
  for (const n of names) assert.equal(f[n].preserved, false, n);
});

test("CRLF working copy under core.autocrlf=true is preserved as the blob's CRLF rendering", () => {
  const r = overflowRepo({ autocrlf: "true" });
  r.put(N, "- one\n- two\n");
  r.commitAll();
  rmSync(join(r.root, r.path(N)));
  r.git("checkout", "--", r.path(N));
  assert.match(readFileSync(join(r.root, r.path(N)), "utf8"), /\r\n/);
  const f = ev(r)[N];
  assert.equal(f.preserved, true);
  assert.equal(f.reason, "crlf");
});

test("a working copy that is not exactly the CRLF rendering is kept", () => {
  const r = overflowRepo({ autocrlf: "true" });
  r.put(N, "- one\n- two\n");
  r.commitAll();
  r.put(N, "- one\r\n- two\n"); // mixed endings
  assert.equal(ev(r)[N].reason, "modified since HEAD");
});

test("LF working copy under core.autocrlf=true matches the raw blob", () => {
  const r = overflowRepo({ autocrlf: "true" });
  r.put(N, "- one\n- two\n");
  r.commitAll();
  const f = ev(r)[N];
  assert.equal(f.preserved, true);
  assert.equal(f.reason, "raw");
});

test("git unavailable or no commit: everything is kept, nothing throws", () => {
  const r = overflowRepo();
  r.put(N, "x\n");
  const failing = () => {
    throw new Error("spawn git ENOENT");
  };
  assert.equal(ev(r, [N], { runGit: failing })[N].preserved, false);
  assert.match(overflowEvidence(r.root, [N], { runGit: failing }).error, /git/);
  assert.equal(ev(r)[N].preserved, false, "a repo with no commit has no HEAD");
});

const FILTERED = "content filter, ident or encoding attribute";

test("a custom content filter is kept even when the bytes are the CRLF rendering", () => {
  const r = overflowRepo({ autocrlf: "true" });
  writeFileSync(join(r.root, ".gitattributes"), "*.overflow.md filter=custom\n");
  r.put(N, "- one\n- two\n");
  r.commitAll();
  r.put(N, "- one\r\n- two\r\n"); // the blob's CRLF rendering
  const f = ev(r)[N];
  assert.equal(f.preserved, false);
  assert.equal(f.reason, FILTERED);
});

test("a Git LFS path is kept: its working bytes are not the pointer blob", () => {
  const r = overflowRepo();
  writeFileSync(
    join(r.root, ".gitattributes"),
    "*.overflow.md filter=lfs diff=lfs merge=lfs -text\n",
  );
  r.put(N, `version https://git-lfs.github.com/spec/v1\noid sha256:${"0".repeat(64)}\nsize 5\n`);
  r.commitAll();
  r.put(N, "hello"); // the smudged content a checkout would write
  assert.equal(ev(r)[N].reason, FILTERED);
});

test("a HEAD blob git cannot produce is kept", () => {
  const r = overflowRepo({ autocrlf: "true" });
  r.put(N, "x\r\n");
  r.commitAll();
  const real = defaultRunGit(r.root);
  const runGit = (args, o) =>
    args[0] === "cat-file" ? Buffer.from(`${"0".repeat(40)} missing\n`) : real(args, o);
  assert.equal(ev(r, [N], { runGit })[N].reason, "HEAD blob unreadable");
});

test("an unusual file name is kept without asking git", () => {
  const r = overflowRepo();
  let calls = 0;
  const f = ev(r, ["a b.md.overflow.md"], {
    runGit: () => {
      calls += 1;
      return Buffer.alloc(0);
    },
  });
  assert.equal(f["a b.md.overflow.md"].reason, "unusual file name");
  assert.equal(calls, 0);
});

test("the git call count does not grow with the file count", () => {
  const counted = (r) => {
    let calls = 0;
    const real = defaultRunGit(r.root);
    return [
      () => calls,
      (args, o) => {
        calls += 1;
        return real(args, o);
      },
    ];
  };
  const one = overflowRepo({ autocrlf: "true" });
  one.put(N, "x\r\n");
  one.commitAll();
  const [c1, g1] = counted(one);
  overflowEvidence(one.root, [N], { runGit: g1 });
  const ten = overflowRepo({ autocrlf: "true" });
  const names = Array.from({ length: 10 }, (_, i) => `2026-09-${10 + i}.md.overflow.md`);
  for (const n of names) ten.put(n, "x\r\n");
  ten.commitAll();
  const [c10, g10] = counted(ten);
  overflowEvidence(ten.root, names, { runGit: g10 });
  assert.equal(c10(), c1());
  assert.ok(c10() <= 6, `${c10()} git calls`);
});
