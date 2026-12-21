import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { execFileSync } from "./lib/env-child.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { classifyLocation, listManifests } from "./teardown-config.mjs";
import { main } from "./teardown-manifest.mjs";

const quiet = { log() {}, error() {} };

function project({ enabled = true, ignore = true } = {}) {
  const root = makeTempDir("teardown-manifest-");
  execFileSync("git", ["-C", root, "init", "-q"]);
  if (ignore) writeFileSync(join(root, ".gitignore"), "**/.playdreams/var/teardown/\n");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(
    join(root, ".playdreams", "config.json"),
    JSON.stringify({ referenceTeardown: { enabled } }),
  );
  return root;
}
const run = (root, argv) => main(argv, quiet, { cwd: root });
const mPath = (root) => join(root, ".playdreams", "var", "teardown", "ref", "manifest.json");
const CONFIRM = [
  "confirm",
  "--slug",
  "ref",
  "--by",
  "Owner",
  "--verbatim",
  "Yes - research only, nothing ships",
];

test("disabled: every subcommand refuses", () => {
  const root = project({ enabled: false });
  try {
    for (const argv of [
      CONFIRM,
      ["check", "--slug", "ref"],
      ["build", "--slug", "ref", "--identity", "a@1"],
    ])
      assert.equal(run(root, argv), 1);
    assert.equal(existsSync(mPath(root)), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("build and check fail closed until the user's research-only confirmation is recorded", () => {
  const root = project();
  try {
    assert.equal(run(root, ["check", "--slug", "ref"]), 1);
    assert.equal(run(root, ["build", "--slug", "ref", "--identity", "com.x@1"]), 1);
    assert.equal(
      run(root, ["confirm", "--slug", "ref", "--by", "Owner"]),
      1,
      "confirm without --verbatim",
    );
    assert.equal(run(root, CONFIRM), 0);
    const m = JSON.parse(readFileSync(mPath(root), "utf8"));
    assert.equal(m.researchOnly.confirmedBy, "Owner");
    assert.equal(m.researchOnly.verbatim, "Yes - research only, nothing ships");
    assert.match(m.researchOnly.confirmedAt, /^\d{4}-\d\d-\d\dT/);
    assert.deepEqual(
      listManifests(root).map((p) => p.replaceAll("\\", "/").toLowerCase()),
      [mPath(root).replaceAll("\\", "/").toLowerCase()],
    );
    assert.equal(run(root, ["check", "--slug", "ref"]), 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("build hashes the extraction root and keeps the confirmation; a mirror is not a source", () => {
  const root = project();
  try {
    run(root, CONFIRM);
    const ex = join(root, ".playdreams", "var", "teardown", "ref", "extract");
    writeFileSync(join(ex, "a.bin"), "x".repeat(100));
    const pkg = join(ex, "pkg.apk");
    writeFileSync(pkg, "p".repeat(100));
    const base = ["build", "--slug", "ref", "--identity", "com.x@1", "--source", pkg];
    assert.equal(run(root, [...base, "--source-kind", "store-mirror"]), 1);
    assert.equal(run(root, [...base, "--source-kind", "owner-device"]), 0);
    const m = JSON.parse(readFileSync(mPath(root), "utf8"));
    assert.equal(m.files.length, 2);
    assert.ok(
      m.files.every((f) => /^[0-9a-f]{64}$/.test(f.sha256) && /^[0-9a-f]{40}$/.test(f.oid)),
    );
    assert.equal(m.source.kind, "owner-device");
    assert.equal(m.researchOnly.confirmedBy, "Owner");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a teardown dir inside the repo that is NOT gitignored is refused", () => {
  const root = project({ ignore: false });
  try {
    assert.equal(run(root, CONFIRM), 1);
    assert.equal(existsSync(mPath(root)), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("classifyLocation fails CLOSED when git is missing, and allows outside-repo paths", () => {
  const noGit = () => ({ error: Object.assign(new Error("spawn git ENOENT"), { code: "ENOENT" }) });
  const r = classifyLocation(tmpdir(), { exec: noGit });
  assert.equal(r.ok, false);
  assert.match(r.reason, /fail closed/);
  const outside = () => ({ status: 128, stdout: "", stderr: "fatal: not a git repository" });
  assert.deepEqual(classifyLocation(tmpdir(), { exec: outside }), { ok: true, where: "outside" });
});
