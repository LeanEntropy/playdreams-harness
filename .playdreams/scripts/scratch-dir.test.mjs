// scratch-dir — per-dispatch scratch directories that two concurrent owners can never share.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { allocateScratchDir, defaultBase, ownerSlug } from "./scratch-dir.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "scratch-dir.mjs");

function runCli(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { windowsHide: true });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => {
      out += d;
    });
    child.stderr.on("data", (d) => {
      err += d;
    });
    child.on("close", (status) => resolve({ status, out: out.trim(), err }));
  });
}

test("two concurrent allocations for different owners get distinct dirs", async () => {
  const base = makeTempDir("scratch-dir-");
  try {
    const [a, b] = await Promise.all([
      runCli(["--owner", "agent-a", "--base", base]),
      runCli(["--owner", "agent-b", "--base", base]),
    ]);
    assert.equal(a.status, 0, a.err);
    assert.equal(b.status, 0, b.err);
    assert.notEqual(a.out, b.out);
    assert.ok(existsSync(a.out) && existsSync(b.out));
    assert.equal(dirname(a.out), base);
    assert.equal(basename(a.out), "agent-a", "the name is deterministic for the owner");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a second allocation for the same owner while the first exists gets a suffixed dir", () => {
  const base = makeTempDir("scratch-dir-");
  try {
    const first = allocateScratchDir({ owner: "impl-1", base });
    const second = allocateScratchDir({ owner: "impl-1", base });
    assert.equal(basename(first), "impl-1");
    assert.equal(basename(second), "impl-1-2");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("concurrent allocations for the SAME owner still never share a dir", async () => {
  const base = makeTempDir("scratch-dir-");
  try {
    const runs = await Promise.all(
      [1, 2, 3, 4].map(() => runCli(["--owner", "same", "--base", base])),
    );
    for (const r of runs) assert.equal(r.status, 0, r.err);
    assert.equal(new Set(runs.map((r) => r.out)).size, 4);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a file written in one dir is absent from the other", () => {
  const base = makeTempDir("scratch-dir-");
  try {
    const a = allocateScratchDir({ owner: "x", base });
    const b = allocateScratchDir({ owner: "y", base });
    writeFileSync(join(a, "out.json"), "{}");
    assert.equal(existsSync(join(b, "out.json")), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("the owner is slugged to a safe leaf name; a missing owner is refused", async () => {
  assert.equal(ownerSlug("agent/../..\\evil id"), "agent-evil-id");
  assert.throws(() => allocateScratchDir({ owner: "", base: tmpdir() }), /owner/);
  const r = await runCli(["--base", tmpdir()]);
  assert.equal(r.status, 1);
});

test("defaultBase stays inside the project: an outside scratchpad env is ignored", () => {
  const root = makeTempDir("scratch-root-");
  const outside = makeTempDir("scratch-out-");
  const norm = (p) => p.replaceAll("\\", "/");
  const want = norm(join(root, ".playdreams", "var", "tmp", "scratch", "s1"));
  assert.equal(norm(defaultBase({ CLAUDE_CODE_SESSION_ID: "s1" }, root)), want);
  assert.equal(
    norm(defaultBase({ CLAUDE_SCRATCHPAD_DIR: outside, CLAUDE_CODE_SESSION_ID: "s1" }, root)),
    want,
  );
  const inside = join(root, "my-scratch");
  assert.equal(defaultBase({ PLAYDREAMS_SCRATCH_DIR: inside }, root), inside);
});
