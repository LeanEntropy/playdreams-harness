import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import nodeFs, { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { GAME_PILLARS, SCOPE_STATE, WORKTREE_SYNC_MANIFEST } from "./paths.mjs";
import {
  acquireSyncLock,
  buildDirPlan,
  ENGINE_BUILD_DIRS,
  ENGINE_CACHE_DIRS,
  LOCK_STALE_MS,
  lockIsStale,
  SYNC_LOCK,
  stateFilePlan,
  syncBackPlan,
  syncBackState,
  WORKTREE_STATE_FILES,
  warmDecision,
  warmWorktree,
} from "./warm-worktree.mjs";

const QUIET = { log() {}, error() {} };

// --- Pure decision function ---------------------------------------------------

test("warmDecision: unity editor locked → error", () => {
  const d = warmDecision({
    engine: "unity",
    srcCacheExists: true,
    destCacheExists: false,
    editorVersionMatch: true,
    editorLocked: true,
    force: false,
  });
  assert.equal(d.action, "error");
});

test("warmDecision: unity editor-version mismatch → error", () => {
  const d = warmDecision({
    engine: "unity",
    srcCacheExists: true,
    destCacheExists: false,
    editorVersionMatch: false,
    editorLocked: false,
    force: false,
  });
  assert.equal(d.action, "error");
});

test("warmDecision: dest cache present without --force → error", () => {
  const d = warmDecision({
    engine: "unity",
    srcCacheExists: true,
    destCacheExists: true,
    editorVersionMatch: true,
    editorLocked: false,
    force: false,
  });
  assert.equal(d.action, "error");
});

test("warmDecision: dest cache present WITH --force → copy", () => {
  const d = warmDecision({
    engine: "unity",
    srcCacheExists: true,
    destCacheExists: true,
    editorVersionMatch: true,
    editorLocked: false,
    force: true,
  });
  assert.equal(d.action, "copy");
});

test("warmDecision: godot tolerates an editor-version mismatch → copy", () => {
  const d = warmDecision({
    engine: "godot",
    srcCacheExists: true,
    destCacheExists: false,
    editorVersionMatch: false,
    editorLocked: false,
    force: false,
  });
  assert.equal(d.action, "copy");
});

test("warmDecision: web (no engine cache) → skip", () => {
  const d = warmDecision({
    engine: "web",
    srcCacheExists: false,
    destCacheExists: false,
    editorVersionMatch: true,
    editorLocked: false,
    force: false,
  });
  assert.equal(d.action, "skip");
});

test("warmDecision: source cache missing → error", () => {
  const d = warmDecision({
    engine: "unity",
    srcCacheExists: false,
    destCacheExists: false,
    editorVersionMatch: true,
    editorLocked: false,
    force: false,
  });
  assert.equal(d.action, "error");
});

test("warmDecision: happy unity path → copy", () => {
  const d = warmDecision({
    engine: "unity",
    srcCacheExists: true,
    destCacheExists: false,
    editorVersionMatch: true,
    editorLocked: false,
    force: false,
  });
  assert.equal(d.action, "copy");
});

test("ENGINE_CACHE_DIRS maps the two engines with import caches", () => {
  assert.deepEqual(ENGINE_CACHE_DIRS.unity, ["Library"]);
  assert.deepEqual(ENGINE_CACHE_DIRS.godot, [".godot"]);
});

// --- Integration: real temp trees --------------------------------------------

const VERSION_TXT =
  "m_EditorVersion: 6000.0.23f1\nm_EditorVersionWithRevision: 6000.0.23f1 (abc123)\n";

// Build a fake SOURCE Unity checkout (config engine=unity, a Library/ tree with a
// nested file, and a ProjectVersion.txt). Returns the root dir.
function makeSource(root, { versionTxt = VERSION_TXT, locked = false } = {}) {
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(join(root, ".playdreams", "config.json"), JSON.stringify({ engine: "unity" }));
  mkdirSync(join(root, "Library", "PackageCache", "com.x"), { recursive: true });
  writeFileSync(join(root, "Library", "ArtifactDB"), "artifact-db-bytes");
  writeFileSync(join(root, "Library", "PackageCache", "com.x", "nested.dat"), "nested-bytes");
  mkdirSync(join(root, "ProjectSettings"), { recursive: true });
  writeFileSync(join(root, "ProjectSettings", "ProjectVersion.txt"), versionTxt);
  if (locked) {
    mkdirSync(join(root, "Temp"), { recursive: true });
    writeFileSync(join(root, "Temp", "UnityLockfile"), "");
  }
  return root;
}

// Build a fake DEST worktree: same config + a matching (or mismatched) ProjectVersion.txt, no Library.
function makeDest(root, { versionTxt = VERSION_TXT } = {}) {
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(join(root, ".playdreams", "config.json"), JSON.stringify({ engine: "unity" }));
  mkdirSync(join(root, "ProjectSettings"), { recursive: true });
  writeFileSync(join(root, "ProjectSettings", "ProjectVersion.txt"), versionTxt);
  return root;
}

function withTmp(fn) {
  const base = makeTempDir("warm-worktree-");
  try {
    fn(base);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

test("integration: warms a fresh Unity worktree by copying Library (incl. nested files)", () => {
  withTmp((base) => {
    const src = makeSource(join(base, "src"));
    const dst = makeDest(join(base, "dst"));

    const report = warmWorktree({ destRoot: dst, srcRoot: src, logger: QUIET });

    assert.equal(report.ok, true, report.reason);
    assert.equal(report.action, "copy");
    assert.equal(report.engine, "unity");
    assert.ok(existsSync(join(dst, "Library", "ArtifactDB")), "top-level Library file copied");
    assert.ok(
      existsSync(join(dst, "Library", "PackageCache", "com.x", "nested.dat")),
      "nested Library file copied (PackageCache carried with Library)",
    );
    assert.equal(readFileSync(join(dst, "Library", "ArtifactDB"), "utf8"), "artifact-db-bytes");
    assert.equal(
      readFileSync(join(dst, "Library", "PackageCache", "com.x", "nested.dat"), "utf8"),
      "nested-bytes",
    );
  });
});

test("integration: a source with the Unity lockfile aborts and copies nothing", () => {
  withTmp((base) => {
    const src = makeSource(join(base, "src"), { locked: true });
    const dst = makeDest(join(base, "dst"));

    const report = warmWorktree({ destRoot: dst, srcRoot: src, logger: QUIET });

    assert.equal(report.ok, false);
    assert.equal(report.action, "error");
    assert.ok(
      !existsSync(join(dst, "Library")),
      "no Library was copied while the editor was locked",
    );
  });
});

test("integration: an editor-version mismatch aborts and copies nothing", () => {
  withTmp((base) => {
    const src = makeSource(join(base, "src"));
    const dst = makeDest(join(base, "dst"), { versionTxt: "m_EditorVersion: 6000.1.5f1\n" });

    const report = warmWorktree({ destRoot: dst, srcRoot: src, logger: QUIET });

    assert.equal(report.ok, false);
    assert.equal(report.action, "error");
    assert.ok(
      !existsSync(join(dst, "Library")),
      "no Library was copied across an editor-version mismatch",
    );
  });
});

test("integration: --dry-run reports the decision without copying", () => {
  withTmp((base) => {
    const src = makeSource(join(base, "src"));
    const dst = makeDest(join(base, "dst"));

    const report = warmWorktree({ destRoot: dst, srcRoot: src, dryRun: true, logger: QUIET });

    assert.equal(report.ok, true);
    assert.equal(report.action, "copy");
    assert.equal(report.dryRun, true);
    assert.ok(!existsSync(join(dst, "Library")), "dry-run copied nothing");
  });
});

test("integration: dest Library present is refused without --force, allowed with it", () => {
  withTmp((base) => {
    const src = makeSource(join(base, "src"));
    const dst = makeDest(join(base, "dst"));
    mkdirSync(join(dst, "Library"), { recursive: true });
    writeFileSync(join(dst, "Library", "stale"), "old");

    const refused = warmWorktree({ destRoot: dst, srcRoot: src, logger: QUIET });
    assert.equal(refused.ok, false);
    assert.equal(refused.action, "error");

    const forced = warmWorktree({ destRoot: dst, srcRoot: src, force: true, logger: QUIET });
    assert.equal(forced.ok, true);
    assert.equal(forced.action, "copy");
    assert.ok(
      existsSync(join(dst, "Library", "ArtifactDB")),
      "forced copy landed the source cache",
    );
  });
});

// ── gitignored BUILD TEMPLATES (I069) ────────────────────────────────────────
// `Game/android/` is the Godot Android build template: not in git, not a cache, and not self-healing.
// A fresh worktree without it simply CANNOT export an Android build, which is the same class of gap as
// the missing import cache — so the warmer copies it too, decided per dir.

test("ENGINE_BUILD_DIRS carries Godot's android/ build template (and Unity needs none)", () => {
  assert.deepEqual(ENGINE_BUILD_DIRS.godot, ["android"]);
  assert.equal(ENGINE_BUILD_DIRS.unity, undefined);
});

test("buildDirPlan: copies when the source has it and the destination does not", () => {
  const plan = buildDirPlan({
    engine: "godot",
    srcExists: { android: true },
    destExists: { android: false },
  });
  assert.deepEqual(
    plan.map((p) => [p.dir, p.action]),
    [["android", "copy"]],
  );
});

test("buildDirPlan: does not clobber an existing destination template without --force", () => {
  const guarded = buildDirPlan({
    engine: "godot",
    srcExists: { android: true },
    destExists: { android: true },
  });
  assert.equal(guarded[0].action, "skip");
  const forced = buildDirPlan({
    engine: "godot",
    srcExists: { android: true },
    destExists: { android: true },
    force: true,
  });
  assert.equal(forced[0].action, "copy");
});

test("buildDirPlan: a source with no template is a skip, not an error", () => {
  const plan = buildDirPlan({
    engine: "godot",
    srcExists: { android: false },
    destExists: { android: false },
  });
  assert.equal(plan[0].action, "skip");
  assert.match(plan[0].reason, /source has no build template/);
  assert.deepEqual(buildDirPlan({ engine: "web", srcExists: {}, destExists: {} }), []);
});

test("integration: a fresh Godot worktree gets BOTH .godot and android/", () => {
  const src = makeTempDir("warm-src-");
  const dst = makeTempDir("warm-dst-");
  try {
    writeFileSync(join(src, "project.godot"), 'config/features=PackedStringArray("4.7")\n');
    mkdirSync(join(src, ".godot"), { recursive: true });
    writeFileSync(join(src, ".godot", "uid_cache.bin"), "CACHE");
    mkdirSync(join(src, "android", "build"), { recursive: true });
    writeFileSync(join(src, "android", "build", "build.gradle"), "GRADLE");
    writeFileSync(join(dst, "project.godot"), 'config/features=PackedStringArray("4.7")\n');

    const r = warmWorktree({ destRoot: dst, srcRoot: src, logger: QUIET });
    assert.equal(r.ok, true, r.reason);
    assert.equal(existsSync(join(dst, ".godot", "uid_cache.bin")), true);
    assert.equal(
      existsSync(join(dst, "android", "build", "build.gradle")),
      true,
      "the Android build template must land, or the export cannot run",
    );
    assert.equal(r.copiedBuild.length, 1);
  } finally {
    rmSync(src, { recursive: true, force: true });
    rmSync(dst, { recursive: true, force: true });
  }
});

test("integration: a worktree that already has .godot STILL gets its missing android/", () => {
  // The cache decision errors ("dest cache already present"), and that used to leave the Android
  // export broken. The build template is decided independently.
  const src = makeTempDir("warm-src-");
  const dst = makeTempDir("warm-dst-");
  try {
    writeFileSync(join(src, "project.godot"), 'config/features=PackedStringArray("4.7")\n');
    mkdirSync(join(src, ".godot"), { recursive: true });
    writeFileSync(join(src, ".godot", "uid_cache.bin"), "CACHE");
    mkdirSync(join(src, "android", "build"), { recursive: true });
    writeFileSync(join(src, "android", "build", "build.gradle"), "GRADLE");
    writeFileSync(join(dst, "project.godot"), 'config/features=PackedStringArray("4.7")\n');
    mkdirSync(join(dst, ".godot"), { recursive: true }); // already warm

    const r = warmWorktree({ destRoot: dst, srcRoot: src, logger: QUIET });
    assert.equal(r.ok, false, "the CACHE copy is still refused");
    assert.equal(existsSync(join(dst, "android", "build", "build.gradle")), true);
  } finally {
    rmSync(src, { recursive: true, force: true });
    rmSync(dst, { recursive: true, force: true });
  }
});

test("integration: --dry-run copies no build template", () => {
  const src = makeTempDir("warm-src-");
  const dst = makeTempDir("warm-dst-");
  try {
    writeFileSync(join(src, "project.godot"), 'config/features=PackedStringArray("4.7")\n');
    mkdirSync(join(src, ".godot"), { recursive: true });
    mkdirSync(join(src, "android"), { recursive: true });
    writeFileSync(join(src, "android", "build.gradle"), "GRADLE");
    writeFileSync(join(dst, "project.godot"), 'config/features=PackedStringArray("4.7")\n');

    const r = warmWorktree({ destRoot: dst, srcRoot: src, dryRun: true, logger: QUIET });
    assert.equal(existsSync(join(dst, "android")), false);
    assert.deepEqual(r.copiedBuild, []);
  } finally {
    rmSync(src, { recursive: true, force: true });
    rmSync(dst, { recursive: true, force: true });
  }
});

// ── gitignored CONTRACT FILES (var/state/) ───────────────────────────────────
// `.gitignore` hides `.playdreams/var/state/` from every worktree, so the gate ledger — which the
// doctrine says to read before EVERY dispatch — is absent in the configuration agents are most
// often told to run in. The warmer copies it in; `--sync-back` carries worktree stamps home.

test("WORKTREE_STATE_FILES carries the read-only contract inputs, not the run-written evidence", () => {
  assert.ok(WORKTREE_STATE_FILES.includes(SCOPE_STATE), "the gate ledger is the whole point");
  assert.ok(WORKTREE_STATE_FILES.includes(GAME_PILLARS));
  // feature-verify.json is WRITTEN by the turn it is warming — a copy from another tree would let
  // the Stop hook pass a feature on verification that never ran here.
  assert.ok(!WORKTREE_STATE_FILES.some((f) => f.includes("feature-verify")));
  assert.ok(!WORKTREE_STATE_FILES.some((f) => f.includes("active-track")));
  assert.ok(!WORKTREE_STATE_FILES.some((f) => f.includes("hook-liveness")));
  // project-relative, and all under the one gitignored dir
  for (const f of WORKTREE_STATE_FILES) assert.match(f, /^\.playdreams\/var\/state\//);
});

test("stateFilePlan: copies what the source has and the worktree lacks", () => {
  const plan = stateFilePlan({ srcExists: { [SCOPE_STATE]: true }, destExists: {} });
  const byFile = Object.fromEntries(plan.map((p) => [p.file, p]));
  assert.equal(byFile[SCOPE_STATE].action, "copy");
  assert.equal(byFile[GAME_PILLARS].action, "skip");
  assert.match(byFile[GAME_PILLARS].reason, /source has no such state file/);
});

test("stateFilePlan: never clobbers a worktree's own copy without --force", () => {
  const args = { srcExists: { [SCOPE_STATE]: true }, destExists: { [SCOPE_STATE]: true } };
  assert.equal(stateFilePlan(args).find((p) => p.file === SCOPE_STATE).action, "skip");
  assert.equal(
    stateFilePlan({ ...args, force: true }).find((p) => p.file === SCOPE_STATE).action,
    "copy",
  );
});

const baseline = (src, dest) => ({ [SCOPE_STATE]: { src, dest } });
const forScope = (plan) => plan.find((p) => p.file === SCOPE_STATE);

test("syncBackPlan: worktree changed, main untouched → copy back", () => {
  const p = forScope(
    syncBackPlan({
      srcHash: { [SCOPE_STATE]: "a" },
      destHash: { [SCOPE_STATE]: "b" },
      baseline: baseline("a", "a"),
    }),
  );
  assert.equal(p.action, "copy");
});

test("syncBackPlan: unchanged in the worktree → skip (never write the main checkout)", () => {
  const p = forScope(
    syncBackPlan({
      srcHash: { [SCOPE_STATE]: "newer-main" },
      destHash: { [SCOPE_STATE]: "a" },
      baseline: baseline("a", "a"),
    }),
  );
  assert.equal(p.action, "skip");
  assert.match(p.reason, /unchanged in the worktree/);
});

test("syncBackPlan: BOTH trees changed → conflict, not newest-wins (a gate stamp must not be lost)", () => {
  const args = {
    srcHash: { [SCOPE_STATE]: "main-moved" },
    destHash: { [SCOPE_STATE]: "wt-moved" },
    baseline: baseline("a", "a"),
  };
  assert.equal(forScope(syncBackPlan(args)).action, "conflict");
  assert.equal(forScope(syncBackPlan({ ...args, force: true })).action, "copy");
});

test("syncBackPlan: no baseline manifest → conflict (which tree moved is unknowable)", () => {
  const args = {
    srcHash: { [SCOPE_STATE]: "a" },
    destHash: { [SCOPE_STATE]: "b" },
    baseline: null,
  };
  assert.equal(forScope(syncBackPlan(args)).action, "conflict");
  assert.equal(forScope(syncBackPlan({ ...args, force: true })).action, "copy");
});

test("syncBackPlan: a file the worktree created where the source had none is a clean add", () => {
  const p = forScope(
    syncBackPlan({
      srcHash: {},
      destHash: { [SCOPE_STATE]: "new" },
      baseline: baseline(null, null),
    }),
  );
  assert.equal(p.action, "copy");
});

test("syncBackPlan: identical hashes are a skip regardless of baseline", () => {
  const p = forScope(
    syncBackPlan({
      srcHash: { [SCOPE_STATE]: "same" },
      destHash: { [SCOPE_STATE]: "same" },
      baseline: null,
    }),
  );
  assert.equal(p.action, "skip");
});

// ── REAL git worktree: the configuration the fix exists for ───────────────────

function git(cwd, args) {
  const r = spawnSync("git", args, { windowsHide: true, cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed:\n${r.stderr || r.stdout}`);
  return r.stdout;
}

// A throwaway Godot repo with the harness gitignore rule, a committed project and an UNCOMMITTED
// (gitignored) var/state/ tree — i.e. what a real project actually looks like.
function makeGitProject(root) {
  mkdirSync(root, { recursive: true });
  git(root, ["init", "-b", "main"]);
  // Local-only throwaway repo: identity and signing are set so the fixture commit cannot prompt.
  git(root, ["config", "user.email", "test@example.invalid"]);
  git(root, ["config", "user.name", "warm-worktree test"]);
  git(root, ["config", "commit.gpgsign", "false"]);

  writeFileSync(join(root, ".gitignore"), "**/.playdreams/var/state/\n.godot/\n");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(join(root, ".playdreams", "config.json"), JSON.stringify({ engine: "godot" }));
  writeFileSync(join(root, "project.godot"), 'config/features=PackedStringArray("4.7")\n');
  mkdirSync(join(root, ".godot"), { recursive: true });
  writeFileSync(join(root, ".godot", "uid_cache.bin"), "CACHE");

  for (const [rel, body] of [
    [SCOPE_STATE, { stage: "implementation", gates: { B_gdd: { status: "approved" } } }],
    [GAME_PILLARS, ["Flow", "Clarity"]],
  ]) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), JSON.stringify(body));
  }

  git(root, ["add", "-A"]);
  git(root, ["commit", "-m", "init"]);
  return root;
}

function withGitTmp(fn) {
  const dir = makeTempDir("warm-wt-git-");
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

test("worktree: the gate ledger is ABSENT after `git worktree add`, and the warmer lands it", () => {
  withGitTmp((tmp) => {
    const main = makeGitProject(join(tmp, "main"));
    const wt = join(tmp, "wt");
    git(main, ["worktree", "add", wt, "-b", "feature"]);

    // The bug, demonstrated: git materializes the tracked project but not the gitignored ledger.
    assert.ok(existsSync(join(wt, "project.godot")), "tracked project came across");
    assert.equal(
      existsSync(join(wt, SCOPE_STATE)),
      false,
      "the gitignored gate ledger does not exist in a fresh worktree",
    );

    const r = warmWorktree({ destRoot: wt, srcRoot: main, logger: QUIET });

    assert.equal(r.ok, true, r.reason);
    assert.equal(r.copiedState.length, 2, "scope-state.json + game-pillars.json landed");
    assert.equal(
      readFileSync(join(wt, SCOPE_STATE), "utf8"),
      readFileSync(join(main, SCOPE_STATE), "utf8"),
    );
    assert.deepEqual(JSON.parse(readFileSync(join(wt, GAME_PILLARS), "utf8")), ["Flow", "Clarity"]);

    const manifest = JSON.parse(readFileSync(join(wt, WORKTREE_SYNC_MANIFEST), "utf8"));
    assert.equal(
      manifest.files[SCOPE_STATE].src,
      manifest.files[SCOPE_STATE].dest,
      "the baseline records both trees agreeing at warm-up",
    );

    // …and the ledger stays invisible to git in the worktree — no new working-tree change.
    assert.equal(git(wt, ["status", "--porcelain"]).trim(), "");
  });
});

test("worktree: a stamp made in the worktree syncs back to the main checkout", () => {
  withGitTmp((tmp) => {
    const main = makeGitProject(join(tmp, "main"));
    const wt = join(tmp, "wt");
    git(main, ["worktree", "add", wt, "-b", "feature"]);
    warmWorktree({ destRoot: wt, srcRoot: main, logger: QUIET });

    // The worktree agent stamps the template scan.
    const stamped = JSON.parse(readFileSync(join(wt, SCOPE_STATE), "utf8"));
    stamped.templateScan = { status: "matched", templateId: "mahjong" };
    writeFileSync(join(wt, SCOPE_STATE), JSON.stringify(stamped));

    const r = syncBackState({ destRoot: wt, srcRoot: main, logger: QUIET });

    assert.equal(r.ok, true);
    assert.deepEqual(r.copied, [join(main, SCOPE_STATE)], "only the changed file is written back");
    assert.equal(
      JSON.parse(readFileSync(join(main, SCOPE_STATE), "utf8")).templateScan.status,
      "matched",
    );

    // Re-baselined: a second sync-back is a no-op, not a false divergence.
    const again = syncBackState({ destRoot: wt, srcRoot: main, logger: QUIET });
    assert.equal(again.ok, true);
    assert.deepEqual(again.copied, []);
  });
});

test("worktree: a gate stamped in the MAIN session while the worktree ran is a conflict, not a loss", () => {
  withGitTmp((tmp) => {
    const main = makeGitProject(join(tmp, "main"));
    const wt = join(tmp, "wt");
    git(main, ["worktree", "add", wt, "-b", "feature"]);
    warmWorktree({ destRoot: wt, srcRoot: main, logger: QUIET });

    // Both trees move: the orchestrator stamps gate C in the main session, the worktree stamps its
    // feature progress. Whole-file newest-wins would silently drop one of them.
    writeFileSync(join(main, SCOPE_STATE), JSON.stringify({ gates: { C_readiness: "approved" } }));
    writeFileSync(join(wt, SCOPE_STATE), JSON.stringify({ feature: { id: "f1" } }));

    const refused = syncBackState({ destRoot: wt, srcRoot: main, logger: QUIET });
    assert.equal(refused.ok, false);
    assert.deepEqual(refused.conflicts, [SCOPE_STATE]);
    assert.deepEqual(
      JSON.parse(readFileSync(join(main, SCOPE_STATE), "utf8")),
      { gates: { C_readiness: "approved" } },
      "the main checkout's stamp survived the refusal",
    );

    const forced = syncBackState({ destRoot: wt, srcRoot: main, force: true, logger: QUIET });
    assert.equal(forced.ok, true);
    assert.deepEqual(JSON.parse(readFileSync(join(main, SCOPE_STATE), "utf8")), {
      feature: { id: "f1" },
    });
  });
});

test("worktree: state lands even when the CACHE decision errors (no source import cache)", () => {
  withGitTmp((tmp) => {
    const main = makeGitProject(join(tmp, "main"));
    rmSync(join(main, ".godot"), { recursive: true, force: true });
    const wt = join(tmp, "wt");
    git(main, ["worktree", "add", wt, "-b", "feature"]);

    const r = warmWorktree({ destRoot: wt, srcRoot: main, logger: QUIET });

    assert.equal(r.ok, false, "the cache copy is still refused");
    assert.equal(existsSync(join(wt, SCOPE_STATE)), true, "the ledger landed anyway");
  });
});

test("worktree: --dry-run copies no state and writes no baseline", () => {
  withGitTmp((tmp) => {
    const main = makeGitProject(join(tmp, "main"));
    const wt = join(tmp, "wt");
    git(main, ["worktree", "add", wt, "-b", "feature"]);

    const r = warmWorktree({ destRoot: wt, srcRoot: main, dryRun: true, logger: QUIET });

    assert.deepEqual(r.copiedState, []);
    assert.equal(existsSync(join(wt, SCOPE_STATE)), false);
    assert.equal(existsSync(join(wt, WORKTREE_SYNC_MANIFEST)), false);
  });
});

// ── CONCURRENT sync-back: the read-then-write window ──────────────────────────
// Two worktrees warmed from the SAME ledger, synced back at the same time. Each reads the main
// checkout, sees it intact, and writes — so the first writer's gate stamp is overwritten SILENTLY.
// The interleaving is what makes it a bug; run the two syncs one after the other and nothing
// happens. It is reproduced here by driving the SECOND sync from inside the FIRST one's read (via
// the `fsLike` seam), which is exactly the A-reads / B-reads / B-writes / A-writes order.

// Stamp one gate into a worktree's ledger, the way an agent in that worktree would.
function stampGateIn(wt, gate) {
  const s = JSON.parse(readFileSync(join(wt, SCOPE_STATE), "utf8"));
  s.gates = { ...s.gates, [gate]: { status: "approved" } };
  writeFileSync(join(wt, SCOPE_STATE), JSON.stringify(s));
}

// A real fs that runs `onFirstRead` once, immediately after the given path is read — the
// other agent getting its turn in the middle of ours.
function fsRacingOn(target, onFirstRead) {
  let fired = false;
  return {
    ...nodeFs,
    readFileSync(p, ...rest) {
      const out = nodeFs.readFileSync(p, ...rest);
      if (!fired && String(p) === target) {
        fired = true; // before the nested run, so it cannot recurse
        onFirstRead();
      }
      return out;
    },
  };
}

test("worktree: two sync-backs racing over one baseline cannot BOTH report success", () => {
  withGitTmp((tmp) => {
    const main = makeGitProject(join(tmp, "main"));
    const wtA = join(tmp, "wt-a");
    const wtB = join(tmp, "wt-b");
    git(main, ["worktree", "add", wtA, "-b", "feat-a"]);
    git(main, ["worktree", "add", wtB, "-b", "feat-b"]);
    warmWorktree({ destRoot: wtA, srcRoot: main, logger: QUIET });
    warmWorktree({ destRoot: wtB, srcRoot: main, logger: QUIET });

    // Both trees moved from the same baseline S0: A stamped gate A, B stamped gate C.
    stampGateIn(wtA, "A_artDirection");
    stampGateIn(wtB, "C_readiness");

    const mainScope = join(main, SCOPE_STATE);
    let bReport = null;
    const racing = fsRacingOn(mainScope, () => {
      bReport = syncBackState({
        destRoot: wtB,
        srcRoot: main,
        logger: QUIET,
        lockWaitMs: 250,
      });
    });
    const aReport = syncBackState({
      destRoot: wtA,
      srcRoot: main,
      fsLike: racing,
      logger: QUIET,
      lockWaitMs: 250,
    });

    assert.ok(bReport, "the second sync-back ran inside the first one's read→write window");

    const winners = [aReport, bReport].filter((r) => r.ok);
    assert.equal(
      winners.length,
      1,
      "two concurrent sync-backs must not both report success over one baseline — the loser's write is a silently lost gate stamp",
    );

    const [winReport, winWt] = winners[0] === aReport ? [aReport, wtA] : [bReport, wtB];
    const [loseReport, loseWt] = winners[0] === aReport ? [bReport, wtB] : [aReport, wtA];

    assert.deepEqual(
      JSON.parse(readFileSync(mainScope, "utf8")),
      JSON.parse(readFileSync(join(winWt, SCOPE_STATE), "utf8")),
      "the main checkout holds exactly the winner's ledger, not a torn mix",
    );
    assert.deepEqual(winReport.copied, [mainScope]);
    assert.equal(loseReport.ok, false, "the loser refused LOUDLY rather than overwriting");
    assert.ok(
      loseReport.lockTimedOut || loseReport.conflicts.length > 0,
      `the loser must say why it refused (got ${JSON.stringify(loseReport.reason ?? loseReport.conflicts)})`,
    );

    // Nothing was lost: the loser's stamp is still in its own worktree, and re-running it now is a
    // CONFLICT against the winner's ledger — never a silent clobber.
    assert.ok(
      JSON.parse(readFileSync(join(loseWt, SCOPE_STATE), "utf8")).gates,
      "the loser's own stamp survives in its worktree, recoverable",
    );
    const retry = syncBackState({ destRoot: loseWt, srcRoot: main, logger: QUIET });
    assert.equal(retry.ok, false);
    assert.deepEqual(retry.conflicts, [SCOPE_STATE]);
    assert.deepEqual(
      JSON.parse(readFileSync(mainScope, "utf8")),
      JSON.parse(readFileSync(join(winWt, SCOPE_STATE), "utf8")),
      "the winner's stamp survived the loser's retry",
    );
  });
});

test("sync-back: a writer that never took the lock is caught by the pre-write re-hash", () => {
  withGitTmp((tmp) => {
    const main = makeGitProject(join(tmp, "main"));
    const wt = join(tmp, "wt");
    git(main, ["worktree", "add", wt, "-b", "feature"]);
    warmWorktree({ destRoot: wt, srcRoot: main, logger: QUIET });
    stampGateIn(wt, "A_artDirection");

    // The main SESSION stamps a gate straight through scope-state.mjs — it takes no sync lock, so
    // only the re-hash immediately before the write can see it.
    const mainScope = join(main, SCOPE_STATE);
    const racing = fsRacingOn(mainScope, () => {
      writeFileSync(mainScope, JSON.stringify({ gates: { C_readiness: { status: "approved" } } }));
    });

    const r = syncBackState({ destRoot: wt, srcRoot: main, fsLike: racing, logger: QUIET });

    assert.equal(r.ok, false);
    assert.deepEqual(r.conflicts, [SCOPE_STATE]);
    assert.deepEqual(
      JSON.parse(readFileSync(mainScope, "utf8")),
      { gates: { C_readiness: { status: "approved" } } },
      "the main session's gate stamp survived",
    );
    // Refused ⇒ NOT re-baselined: the divergence must still be there on the next run.
    const manifest = JSON.parse(readFileSync(join(wt, WORKTREE_SYNC_MANIFEST), "utf8"));
    assert.equal(manifest.syncedAt, undefined);
  });
});

test("sync-back: --force overwrites deliberately even against a moving main checkout", () => {
  withGitTmp((tmp) => {
    const main = makeGitProject(join(tmp, "main"));
    const wt = join(tmp, "wt");
    git(main, ["worktree", "add", wt, "-b", "feature"]);
    warmWorktree({ destRoot: wt, srcRoot: main, logger: QUIET });
    stampGateIn(wt, "A_artDirection");

    const mainScope = join(main, SCOPE_STATE);
    const racing = fsRacingOn(mainScope, () => writeFileSync(mainScope, JSON.stringify({ x: 1 })));

    const r = syncBackState({
      destRoot: wt,
      srcRoot: main,
      force: true,
      fsLike: racing,
      logger: QUIET,
    });
    assert.equal(r.ok, true);
    assert.ok(JSON.parse(readFileSync(mainScope, "utf8")).gates.A_artDirection);
  });
});

test("sync-back: --dry-run takes no lock and leaves no lock directory", () => {
  withGitTmp((tmp) => {
    const main = makeGitProject(join(tmp, "main"));
    const wt = join(tmp, "wt");
    git(main, ["worktree", "add", wt, "-b", "feature"]);
    warmWorktree({ destRoot: wt, srcRoot: main, logger: QUIET });
    stampGateIn(wt, "A_artDirection");

    const r = syncBackState({ destRoot: wt, srcRoot: main, dryRun: true, logger: QUIET });
    assert.equal(r.ok, true);
    assert.deepEqual(r.copied, []);
    assert.equal(existsSync(join(main, SYNC_LOCK)), false);
  });
});

// ── the lock itself ──────────────────────────────────────────────────────────

function writeLock(root, owner) {
  const dir = join(root, SYNC_LOCK);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "owner.json"), JSON.stringify(owner));
  return dir;
}

// A pid that definitely no longer exists: a real child, waited on until it exited.
function deadPid() {
  const r = spawnSync(process.execPath, ["-e", ""], { windowsHide: true, encoding: "utf8" });
  return r.pid;
}

test("lock: a live holder is respected — the waiter gives up rather than stealing it", () => {
  withGitTmp((tmp) => {
    writeLock(tmp, {
      token: "other",
      pid: process.pid,
      host: hostname(),
      acquiredAt: new Date().toISOString(),
    });
    const got = acquireSyncLock({ root: tmp, worktree: tmp, logger: QUIET, waitMs: 100 });
    assert.equal(got, null, "a fresh, live lock must not be taken");
    assert.equal(existsSync(join(tmp, SYNC_LOCK, "owner.json")), true, "and must not be deleted");
  });
});

test("lock: a lock left by a KILLED agent on this box is broken immediately", () => {
  withGitTmp((tmp) => {
    writeLock(tmp, {
      token: "dead",
      pid: deadPid(),
      host: hostname(),
      acquiredAt: new Date().toISOString(), // fresh in TIME — only liveness can recover this
    });
    // Generous deadline: the break is judged once, but a Windows rename under load can need a retry.
    const got = acquireSyncLock({ root: tmp, worktree: tmp, logger: QUIET, waitMs: 10_000 });
    assert.ok(got, "a dead owner must not wedge every future sync");
    assert.equal(got.brokeStale, true);
    got.release();
    assert.equal(existsSync(join(tmp, SYNC_LOCK)), false);
  });
});

test("lock: a lock from another BOX is broken on time alone", () => {
  withGitTmp((tmp) => {
    const stale = {
      token: "elsewhere",
      pid: process.pid,
      host: `${hostname()}-somewhere-else`,
      acquiredAt: new Date(Date.now() - LOCK_STALE_MS - 60_000).toISOString(),
    };
    writeLock(tmp, stale);
    assert.equal(lockIsStale(nodeFs, join(tmp, SYNC_LOCK)), true);
    // Generous deadline: the break is judged once, but a Windows rename under load can need a retry.
    const got = acquireSyncLock({ root: tmp, worktree: tmp, logger: QUIET, waitMs: 10_000 });
    assert.ok(got);
    assert.equal(got.brokeStale, true);
    got.release();
  });
});

test("lock: a fresh lock with no owner file is respected, and an old one is broken", () => {
  withGitTmp((tmp) => {
    const dir = join(tmp, SYNC_LOCK);
    mkdirSync(dir, { recursive: true });
    assert.equal(lockIsStale(nodeFs, dir), false, "fall back to the directory's own mtime");
    assert.equal(lockIsStale(nodeFs, dir, Date.now() + LOCK_STALE_MS + 60_000), true);
  });
});

test("lock: release does not remove a lock that was broken and retaken by someone else", () => {
  withGitTmp((tmp) => {
    const mine = acquireSyncLock({ root: tmp, worktree: tmp, logger: QUIET, waitMs: 100 });
    assert.ok(mine);
    writeLock(tmp, { token: "someone-else", pid: process.pid, host: hostname() });
    mine.release();
    assert.equal(
      JSON.parse(readFileSync(join(tmp, SYNC_LOCK, "owner.json"), "utf8")).token,
      "someone-else",
      "releasing must not drop a lock we no longer hold",
    );
  });
});

test("lock: the single-worktree case needs no ceremony — acquire, release, nothing left behind", () => {
  withGitTmp((tmp) => {
    const main = makeGitProject(join(tmp, "main"));
    const wt = join(tmp, "wt");
    git(main, ["worktree", "add", wt, "-b", "feature"]);

    warmWorktree({ destRoot: wt, srcRoot: main, logger: QUIET });
    stampGateIn(wt, "A_artDirection");
    const r = syncBackState({ destRoot: wt, srcRoot: main, logger: QUIET });

    assert.equal(r.ok, true);
    assert.equal(existsSync(join(main, SYNC_LOCK)), false, "no lock dir survives a clean run");
    assert.equal(git(main, ["status", "--porcelain"]).trim(), "", "and git sees nothing new");
  });
});

test("worktree: a project with no state at all gets no manifest (a fresh install is untouched)", () => {
  withGitTmp((tmp) => {
    const main = makeGitProject(join(tmp, "main"));
    rmSync(join(main, ".playdreams", "var"), { recursive: true, force: true });
    const wt = join(tmp, "wt");
    git(main, ["worktree", "add", wt, "-b", "feature"]);

    const r = warmWorktree({ destRoot: wt, srcRoot: main, logger: QUIET });

    assert.deepEqual(r.copiedState, []);
    assert.equal(existsSync(join(wt, WORKTREE_SYNC_MANIFEST)), false);
    assert.ok(r.statePlan.every((s) => s.action === "skip"));
  });
});
