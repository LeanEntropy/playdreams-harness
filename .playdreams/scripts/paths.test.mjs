import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { makeTempDir } from "./lib/test-tmp.mjs";
import * as P from "./paths.mjs";

test("state paths are project-relative (never absolute)", () => {
  const rels = [
    P.SCOPE_STATE,
    P.ACTIVE_TRACK,
    P.FEATURE_VERIFY,
    P.GAME_PILLARS,
    P.DESIGN_LOG,
    P.RECONCILE_PENDING,
    P.RECONCILE_SEEN,
    P.ONBOARDING_REPORT,
    P.COST_LEDGER,
    P.ART_DIRECTION,
    P.ART_ETHOS_OVERRIDE,
    P.TASTE_APPROVED,
    P.ASSET_SOURCES,
    P.RUN_LOG,
    P.MILESTONES,
    P.HARNESS_INSIGHTS,
    P.HARNESS_INSIGHTS_PROCESSED,
    P.COMPANION_DECISIONS,
    P.COMPANION_REPLIES,
    P.COMPANION_AGENT_EVENTS,
    P.COMPANION_CURSOR,
    P.COMPANION_INDEX,
    P.SESSION_NOTES,
  ];
  for (const r of rels) {
    assert.equal(typeof r, "string");
    assert.ok(r.length > 0);
    assert.ok(!r.startsWith("/") && !/^[A-Za-z]:/.test(r), `expected relative path, got "${r}"`);
  }
});

test("the worktree sync baseline sits beside the state it describes (so it is ignored with it)", () => {
  assert.ok(P.WORKTREE_SYNC_MANIFEST.startsWith(P.STATE_DIR + "/"));
  assert.ok(!isAbsolute(P.WORKTREE_SYNC_MANIFEST));
});

test("each file path sits under its declared root dir", () => {
  assert.ok(P.SCOPE_STATE.startsWith(P.STATE_DIR + "/"));
  assert.ok(P.COST_LEDGER.startsWith(P.JEN_DIR + "/"));
  assert.ok(P.RUN_LOG.startsWith(P.TRACKING_DIR + "/"));
  assert.ok(P.COMPANION_REPLIES.startsWith(P.COMPANION_DIR + "/"));
});

test("datedMemory builds a dated log path under the memory dir", () => {
  assert.equal(P.datedMemory("2026-06-18"), `${P.MEMORY_DIR}/2026-06-18.md`);
});

test("legacyOf maps relocated paths to their pre-restructure location", () => {
  assert.equal(P.legacyOf(P.SCOPE_STATE), ".civi/scope-state.json");
  assert.equal(P.legacyOf(P.COST_LEDGER), ".jen/cost-ledger.jsonl");
  assert.equal(P.legacyOf(P.RUN_LOG), "tracking/model-runs.jsonl");
  assert.equal(P.legacyOf(P.COMPANION_REPLIES), "docs/companion/replies.events");
  assert.equal(P.legacyOf(P.datedMemory("2026-06-18")), "memory/2026-06-18.md");
  // session-notes moved OUT of docs/ into memory/ — its legacy home was docs/.
  assert.equal(P.legacyOf(P.SESSION_NOTES), "docs/session-notes.md");
  // works on a root-joined absolute path too (Windows backslashes tolerated)
  assert.equal(
    P.legacyOf("C:\\proj\\.playdreams\\var\\state\\scope-state.json"),
    "C:/proj/.civi/scope-state.json",
  );
  // a non-relocated path is returned unchanged
  assert.equal(P.legacyOf("screenshots/x.png"), "screenshots/x.png");
});

// ── I098: the design log is an AUTHORED, committed artifact, not var/state/ runtime state ──

test("DESIGN_LOG lives in Civi's own committed dir, not the gitignored var/state/", () => {
  assert.ok(P.DESIGN_LOG.startsWith(P.CIVI_DIR + "/"));
  assert.ok(
    !P.DESIGN_LOG.startsWith(P.STATE_DIR + "/"),
    "var/state/ is gitignored, so a log there reaches no worktree",
  );
  // Same treatment as Dani's analogue — one pattern, not two.
  assert.ok(P.GROWTH_LOG.startsWith(P.DANI_DIR + "/"));
});

test("legacyOf/legacyChain follow the design log back through BOTH of its old homes", () => {
  assert.equal(P.legacyOf(P.DESIGN_LOG), `${P.STATE_DIR}/design-log.md`);
  assert.deepEqual(P.legacyChain(P.DESIGN_LOG), [
    `${P.STATE_DIR}/design-log.md`,
    ".civi/design-log.md",
  ]);
  // still works root-joined, Windows separators and all
  assert.equal(
    P.legacyOf("C:\\proj\\.playdreams\\var\\civi\\design-log.md"),
    "C:/proj/.playdreams/var/state/design-log.md",
  );
});

test("resolveRead walks the whole chain — a log at either old home is still found", () => {
  for (const rel of [`${P.STATE_DIR}/design-log.md`, ".civi/design-log.md"]) {
    const root = makeTempDir("ph-designlog-");
    try {
      const neu = join(root, P.DESIGN_LOG);
      const old = join(root, rel);
      assert.equal(P.resolveRead(neu), neu, "nothing on disk => the new path");
      mkdirSync(join(root, rel, ".."), { recursive: true });
      writeFileSync(old, "# 001\n");
      assert.equal(
        P.resolveRead(neu).replaceAll("\\", "/"),
        old.replaceAll("\\", "/"),
        `only ${rel} exists => read it`,
      );
      mkdirSync(join(root, P.CIVI_DIR), { recursive: true });
      writeFileSync(neu, "# 001\n");
      assert.equal(P.resolveRead(neu), neu, "new present => new wins");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("legacyLayoutDetected: true on a pre-restructure project, false once var/ exists", () => {
  const root = makeTempDir("ph-legacy-");
  try {
    assert.equal(P.legacyLayoutDetected(root), false);
    mkdirSync(join(root, ".civi"));
    assert.equal(P.legacyLayoutDetected(root), true);
    mkdirSync(join(root, P.VAR_DIR), { recursive: true });
    assert.equal(P.legacyLayoutDetected(root), false, "var/ present => already migrated");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("resolveRead prefers new path, falls back to legacy, else returns input", () => {
  const root = makeTempDir("ph-resolve-");
  try {
    const neu = join(root, P.SCOPE_STATE);
    const old = join(root, P.legacyOf(P.SCOPE_STATE));
    assert.equal(P.resolveRead(neu), neu, "neither exists => input");
    mkdirSync(join(root, ".civi"), { recursive: true });
    writeFileSync(old, "{}");
    assert.equal(
      P.resolveRead(neu).replaceAll("\\", "/"),
      old.replaceAll("\\", "/"),
      "only legacy => legacy",
    );
    mkdirSync(join(root, P.STATE_DIR), { recursive: true });
    writeFileSync(neu, "{}");
    assert.equal(P.resolveRead(neu), neu, "new present => new wins");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("inHarnessRepo needs the positive source marker; a stray harness-dev/ is not it", () => {
  const root = makeTempDir("ph-paths-");
  try {
    assert.equal(P.inHarnessRepo(root), false);
    mkdirSync(join(root, "harness-dev")); // an old installer copied this into some installs
    assert.equal(
      P.inHarnessRepo(root),
      false,
      "a stray dev dir does not make an install the source",
    );
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "my-web-game" }));
    mkdirSync(join(root, ".playdreams", "personas"), { recursive: true });
    assert.equal(P.inHarnessRepo(root), false, "an install's own package.json is not the marker");
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "playdreams-harness" }));
    assert.equal(P.inHarnessRepo(root), true);
    rmSync(join(root, ".playdreams", "personas"), { recursive: true });
    assert.equal(P.inHarnessRepo(root), false, "both halves of the marker are required");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("HARNESS_ROOT is the absolute install root, resolved from this module's own location", () => {
  // paths.mjs sits at <root>/.playdreams/scripts/paths.mjs, so HARNESS_ROOT is two hops up.
  const expected = P.repoRoot(new URL("./paths.mjs", import.meta.url).href);
  assert.equal(P.HARNESS_ROOT, expected);
  assert.ok(isAbsolute(P.HARNESS_ROOT), "must be absolute — it is a default for WRITE paths");
  assert.ok(existsSync(join(P.HARNESS_ROOT, ".playdreams", "scripts", "paths.mjs")));
});

test("HARNESS_ROOT does NOT track process.cwd() — that is the bug it exists to prevent", () => {
  // The regression: a hook's cwd is the triggering tool call's directory, not the repo root.
  // Simulating it here (chdir to a nested dir) must not move HARNESS_ROOT.
  const before = P.HARNESS_ROOT;
  const original = process.cwd();
  const nested = makeTempDir("ph-cwd-");
  try {
    process.chdir(nested);
    assert.notEqual(process.cwd(), before, "precondition: cwd really moved");
    assert.equal(P.HARNESS_ROOT, before, "HARNESS_ROOT is module-relative, never cwd-relative");
  } finally {
    process.chdir(original);
    rmSync(nested, { recursive: true, force: true });
  }
});

test("repoRoot hops exactly two levels — the .playdreams/{scripts,hooks} depth", () => {
  // Both hook and script modules live two below the root; a deeper module must not use it.
  // Built from a real absolute path so the file: URL is valid on Windows too.
  const proj = join(tmpdir(), "ph-hop-proj");
  for (const dir of ["hooks", "scripts"]) {
    const mod = pathToFileURL(join(proj, ".playdreams", dir, "m.mjs")).href;
    assert.equal(P.repoRoot(mod), resolve(proj));
  }
});

// Existing-game install plan, Task 5: the onboarding report's Markdown copy sits beside its JSON
// twin under the harness's state dir, never in docs/ (inside res:// for a repo-root Godot game).
test("the onboarding report MD lives beside its JSON twin, out of the game's tree", () => {
  assert.equal(P.ONBOARDING_REPORT_MD, `${P.STATE_DIR}/onboarding-report.md`);
  assert.ok(!P.ONBOARDING_REPORT_MD.startsWith("docs/"));
});
