import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { execFileSync } from "./lib/env-child.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { leakBannerLine, readLeakState } from "./teardown-config.mjs";
import { BEGIN } from "./teardown-gitignore.mjs";
import {
  adjudicate,
  findLeaks,
  gitBlobOid,
  indexManifests,
  sha256,
} from "./teardown-leak-core.mjs";
import { exportLeakCheck, runLeakGuard } from "./teardown-leak-guard.mjs";

const manifest = {
  identity: "com.example.ref@1.0.0",
  root: "C:\\Users\\me\\teardowns\\ref",
  files: [
    { path: "art/sprites/ui_panel_frame.png", sha256: "aaa", oid: "o-aaa" },
    { path: "extracted/data.unity3d", sha256: "bbb", oid: "o-bbb" },
    { path: "art/sprites/icon.png", sha256: "ccc" },
  ],
};
const index = indexManifests([manifest]);

test("an exact copy is a high hash-match, by work-tree sha256 or by staged blob id", () => {
  assert.equal(findLeaks([{ path: "docs/x.bin", sha256: "bbb" }], index)[0].kind, "hash-match");
  const f = findLeaks([{ path: "docs/y.bin", oid: "o-aaa" }], index);
  assert.deepEqual([f[0].kind, f[0].severity], ["hash-match", "high"]);
});

test("a name-alike asset is an advisory warning, inside the ship dir too", () => {
  const f = findLeaks(
    [
      { path: "docs/research/img/ui_panel_frame.png", sha256: "zzz" },
      { path: "Game/art/ui_panel_frame_1.webp", sha256: "yyy" },
    ],
    index,
    { shipDir: "Game" },
  );
  assert.deepEqual(
    f.map((x) => [x.kind, x.severity]),
    [
      ["stem-match", "warn"],
      ["stem-match", "warn"],
    ],
  );
  assert.equal(adjudicate(f).open.length, 0);
});

test("common stems do not fire; the list and the minimum length are tunable", () => {
  assert.deepEqual(
    findLeaks([{ path: "Game/icon.png", sha256: "q" }], index, { shipDir: "Game" }),
    [],
  );
  const tuned = indexManifests([manifest], { commonStems: ["ui_panel_frame"] });
  assert.deepEqual(findLeaks([{ path: "a/ui_panel_frame.png" }], tuned), []);
  const short = indexManifests(
    [{ identity: "r@1", files: [{ path: "a/tile.png", sha256: "t" }] }],
    { minStemLength: 4 },
  );
  assert.equal(findLeaks([{ path: "b/tile.png" }], short).length, 1);
});

test("shipping code naming the teardown root is a blocking root-ref", () => {
  const text = 'var p = "C:/Users/me/teardowns/ref/art/x.png"';
  const f = findLeaks([{ path: "Game/scripts/a.gd", sha256: "q", text }], index, {
    shipDir: "Game",
  });
  assert.equal(f[0].kind, "root-ref");
  assert.equal(adjudicate(f).open.length, 1);
});

test("adjudication silences a reviewed warning, never a hash-match; stale entries are reported", () => {
  const findings = [
    { kind: "stem-match", severity: "warn", path: "docs/a.png", source: "s" },
    { kind: "hash-match", severity: "high", path: "docs/b.png", source: "s" },
  ];
  const r = adjudicate(findings, [
    { path: "docs/a.png", reason: "our own drawing, same name by coincidence" },
    { path: "docs/b.png", reason: "trying to excuse a copy" },
    { path: "docs/gone.png", reason: "old" },
  ]);
  assert.deepEqual(
    r.open.map((f) => f.path),
    ["docs/b.png"],
  );
  assert.equal(r.accepted.length, 1);
  assert.deepEqual(r.rotten, ["docs/b.png", "docs/gone.png"]);
});

test("tiny files never hash-match", () => {
  const idx = indexManifests([
    { identity: "r@1", files: [{ path: "research/run.log", sha256: "e3b0", bytes: 0 }] },
  ]);
  assert.deepEqual(
    findLeaks([{ path: "Game/.gitkeep", sha256: "e3b0" }], idx, { shipDir: "Game" }),
    [],
  );
});

// ── the scanner, on a real git repo ──────────────────────────────────────────
const g = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { stdio: "pipe" });

function repoWithTeardown() {
  const root = makeTempDir("teardown-leak-");
  g(root, "init", "-q");
  g(root, "config", "user.email", "t@example.com");
  g(root, "config", "user.name", "t");
  writeFileSync(
    join(root, ".gitignore"),
    "**/.playdreams/var/teardown/\n**/.playdreams/var/state/\n",
  );
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(join(root, ".playdreams", "config.json"), JSON.stringify({ gameDir: "Game" }));
  const ref = Buffer.from("REFERENCE-SPRITE-BYTES-".repeat(8));
  const dir = join(root, ".playdreams", "var", "teardown", "ref");
  mkdirSync(join(dir, "extract", "art"), { recursive: true });
  writeFileSync(join(dir, "extract", "art", "tile_shadow.png"), ref);
  const m = {
    identity: "com.example.ref@1.0.0",
    root: join(dir, "extract"),
    researchOnly: { confirmedBy: "o", confirmedAt: "t", verbatim: "yes" },
    files: [
      { path: "art/tile_shadow.png", bytes: ref.length, sha256: sha256(ref), oid: gitBlobOid(ref) },
    ],
  };
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(m));
  mkdirSync(join(root, "Game", "art"), { recursive: true });
  writeFileSync(join(root, "Game", "main.gd"), "extends Node\n");
  g(root, "add", "-A");
  g(root, "commit", "-q", "-m", "init");
  return { root, ref };
}

test("a clean repo passes and clears the alert", () => {
  const { root } = repoWithTeardown();
  try {
    for (const fast of [true, false]) {
      const r = runLeakGuard(root, { fast });
      assert.equal(r.verdict.status, "pass", JSON.stringify(r.verdict));
      assert.equal(leakBannerLine(root), null);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("staged and untracked copies are found, gitignored, recorded; release blocks, testing warns", () => {
  const { root, ref } = repoWithTeardown();
  try {
    writeFileSync(join(root, "Game", "art", "shadow.png"), ref);
    g(root, "add", "Game/art/shadow.png");
    writeFileSync(join(root, "docs.png"), ref);
    const r = runLeakGuard(root, { fast: true });
    assert.equal(r.verdict.status, "fail");
    assert.deepEqual(r.open.map((f) => [f.path, f.tracked]).sort(), [
      ["Game/art/shadow.png", true],
      ["docs.png", false],
    ]);
    const gi = readFileSync(join(root, ".gitignore"), "utf8");
    assert.ok(
      gi.includes(BEGIN) && gi.includes("/Game/art/shadow.png") && gi.includes("/docs.png"),
      gi,
    );
    assert.equal(
      g(root, "status", "--porcelain", "--", "docs.png").toString(),
      "",
      "the untracked copy is now ignored",
    );
    runLeakGuard(root, { fast: true });
    assert.equal(readFileSync(join(root, ".gitignore"), "utf8"), gi, "idempotent");
    assert.equal(readLeakState(root).open.length, 2);
    const line = leakBannerLine(root);
    assert.ok(
      line.includes("allowed for testing and in builds, refused at any store upload"),
      line,
    );
    assert.ok(line.includes('git rm --cached -- "Game/art/shadow.png"'), line);
    const rel = exportLeakCheck(root, { release: true });
    assert.equal(rel.block, true);
    assert.match(rel.message, /UPLOAD REFUSED/);
    assert.equal(exportLeakCheck(root).block, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a force-added teardown file is a finding that names the git rm --cached fix", () => {
  const { root } = repoWithTeardown();
  try {
    g(root, "add", "-f", ".playdreams/var/teardown/ref/manifest.json");
    const r = runLeakGuard(root, { fast: true });
    assert.ok(
      r.open.some((f) => f.kind === "teardown-path"),
      JSON.stringify(r.open),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("no teardown material: the export check is a no-op", () => {
  const root = makeTempDir("teardown-none-");
  try {
    assert.equal(exportLeakCheck(root, { release: true }), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
