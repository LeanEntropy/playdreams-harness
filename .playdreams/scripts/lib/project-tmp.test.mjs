import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { test } from "node:test";
import { HARNESS_GITIGNORE_LINES } from "../install-into.mjs";
import {
  makeProjectTempDir,
  projectCacheDir,
  projectTempFile,
  projectTmpRoot,
} from "./project-tmp.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import { VOLATILE_RE } from "./update-clean-tree.mjs";
import { escapesDir } from "./win-cmd.mjs";

const inside = (root, p) => {
  const rel = relative(resolve(root), resolve(p));
  return !!rel && !escapesDir(rel);
};

test("projectTmpRoot is <root>/.playdreams/var/tmp, created and self-ignoring", () => {
  const root = makeTempDir("pt-root-");
  const dir = projectTmpRoot(root);
  assert.equal(resolve(dir), resolve(root, ".playdreams", "var", "tmp"));
  assert.ok(statSync(dir).isDirectory());
  assert.equal(readFileSync(join(dir, ".gitignore"), "utf8"), "*\n");
});

test("makeProjectTempDir allocates a fresh dir inside the project", () => {
  const root = makeTempDir("pt-root-");
  const a = makeProjectTempDir("pd-x-", { root });
  const b = makeProjectTempDir("pd-x-", { root });
  assert.notEqual(a, b);
  for (const d of [a, b]) {
    assert.ok(inside(join(root, ".playdreams", "var", "tmp"), d), d);
    assert.ok(statSync(d).isDirectory());
  }
});

test("projectTempFile names a path inside the project tmp root without writing it", () => {
  const root = makeTempDir("pt-root-");
  const f = projectTempFile("probe.png", { root });
  assert.equal(resolve(f), resolve(root, ".playdreams", "var", "tmp", "probe.png"));
  assert.ok(!existsSync(f));
});

test("projectCacheDir is <root>/.playdreams/var/cache/<name>, created and self-ignoring", () => {
  const root = makeTempDir("pt-root-");
  const d = projectCacheDir("codex-runs", { root });
  assert.equal(resolve(d), resolve(root, ".playdreams", "var", "cache", "codex-runs"));
  assert.ok(statSync(d).isDirectory());
  assert.equal(
    readFileSync(join(root, ".playdreams", "var", "cache", ".gitignore"), "utf8"),
    "*\n",
  );
});

test("PLAYDREAMS_TMP_DIR is honoured only inside the project", () => {
  const root = makeTempDir("pt-root-");
  const outside = makeTempDir("pt-out-");
  const prev = process.env.PLAYDREAMS_TMP_DIR;
  try {
    process.env.PLAYDREAMS_TMP_DIR = outside;
    assert.equal(resolve(projectTmpRoot(root)), resolve(root, ".playdreams", "var", "tmp"));
    const within = join(root, "scratch-here");
    process.env.PLAYDREAMS_TMP_DIR = within;
    assert.equal(resolve(projectTmpRoot(root)), resolve(within));
  } finally {
    if (prev === undefined) delete process.env.PLAYDREAMS_TMP_DIR;
    else process.env.PLAYDREAMS_TMP_DIR = prev;
  }
});

test("installed projects ignore the tmp/cache roots and reference sweeps; updates treat them as volatile", () => {
  for (const rule of [
    "**/.playdreams/var/tmp/",
    "**/.playdreams/var/cache/",
    "**/.playdreams/var/reference/frames/",
  ])
    assert.ok(HARNESS_GITIGNORE_LINES.includes(rule), `${rule} missing from the shipped block`);
  for (const p of [".playdreams/var/tmp/x/y", ".playdreams/var/cache/codex-runs/r/meta.json"])
    assert.ok(VOLATILE_RE.test(p), p);
});
