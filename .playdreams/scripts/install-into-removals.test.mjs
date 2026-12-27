// @policy-exempt: installer unit tests, slow; the full suite runs them
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { hashContent, install, isExcludedPath } from "./install-into.mjs";
import { REPO_ROOT } from "./install-into-testkit.mjs";
import { syncCodexConfig } from "./lib/codex-mcp-config.mjs";
import { RETIRED_GDS_WORKFLOWS } from "./lib/gds-story-bridge.mjs";
import { writeBaseRecord } from "./lib/install-base.mjs";
import { smallSource, sourceWithHistory } from "./lib/prepared-project-testkit.mjs";
import { PROJECT_SKILLS_DIR } from "./lib/project-skills.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { build, prependMarker, prune } from "./projection-build.mjs";

// Hermetic: the developer's own auto-memory settings must never reach these assertions.
process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";
// The upstream BMAD paths pruned from the vendored tree (_bmad/gds/VERSION.md § Pruned files).
const PRUNED = JSON.parse(readFileSync(join(REPO_ROOT, "_bmad/gds/PRUNE.json"), "utf8")).paths;

// The retired agent's stock text is known, so only the comparison with it can keep the edited one.
const RETIRED = ".claude/agents/dev-worker.md";
const withRetired = () => sourceWithHistory({ [RETIRED]: ["the stock agent"] });

test("install keeps and reports a customized retired agent from an older install", () => {
  const tmp = makeTempDir("retired-agent-");
  const rel = RETIRED;
  const agent = join(tmp, rel);
  mkdirSync(dirname(agent), { recursive: true });
  writeFileSync(agent, "My custom agent\r\n");
  const report = install({
    sourceRoot: withRetired(),
    targetRoot: tmp,
    includeCodeTemplates: false,
  });
  assert.ok(existsSync(agent), "customized retired agent must survive");
  assert.equal(readFileSync(agent, "utf8"), "My custom agent\r\n");
  assert.ok(report.kept.includes(rel));
  assert.ok(!report.removed.includes(rel));
});

test("install and prune preserve unmanaged bytes even with an unreadable Codex config", () => {
  const root = makeTempDir("install-prune-");
  const retired = RETIRED;
  const files = {
    ".claude/skills/mine/SKILL.md": "My own skill\r\n",
    ".claude/agents/mine.md": "My agent\n",
    [retired]: prependMarker("Custom edits\n", ".playdreams/personas/dev-worker/agent.md"),
    ".playdreams/personas/dev-worker/notes.md": "personal notes",
    ".claude/settings.local.json": '{"custom":true}\n',
    ".codex/config.toml/inside": "do not remove",
  };
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  const orphan = join(root, ".claude/agents/orphan.md");
  writeFileSync(orphan, prependMarker("old", ".playdreams/personas/orphan/agent.md"));
  const hashes = () =>
    Object.keys(files).map((rel) => {
      const path = join(root, rel);
      return [
        rel,
        existsSync(path) && createHash("sha256").update(readFileSync(path)).digest("hex"),
      ];
    });
  const before = hashes();
  const report = install({
    sourceRoot: withRetired(),
    targetRoot: root,
    includeCodeTemplates: false,
  });
  prune(root);
  assert.throws(() => syncCodexConfig(root, { mcpServers: {} }), { code: "EISDIR" });
  assert.deepEqual(hashes(), before);
  assert.ok(report.kept.includes(retired));
  assert.ok(!existsSync(orphan), "the prune pass really ran");
});

function removalSource(removeIfPresent, stock = {}) {
  const root = makeTempDir("old-stock-");
  mkdirSync(join(root, ".playdreams"));
  writeFileSync(
    join(root, ".playdreams/template-manifest.json"),
    JSON.stringify({
      managed: { files: [], directories: [], removeIfPresent },
    }),
  );
  writeFileSync(join(root, ".playdreams/stock-hashes.json"), JSON.stringify(stock));
  return root;
}

test("install keeps the previous projection record available to prune", () => {
  const root = makeTempDir("base-prune-");
  const rel = ".claude/contexts/old.md";
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), "old projection");
  writeBaseRecord(root, { files: { [rel]: hashContent("old projection") } });
  install({ sourceRoot: removalSource([]), targetRoot: root, includeCodeTemplates: false });
  prune(root);
  assert.ok(
    !existsSync(join(root, rel)),
    "a recorded projection is still recognized after install",
  );
});

test("removeIfPresent never follows a linked parent to delete stock outside the target", () => {
  const root = makeTempDir("link-removal-");
  const other = makeTempDir("other-project-");
  writeFileSync(join(other, "agent.md"), "stock");
  symlinkSync(other, join(root, "linked"), "junction");
  const rel = "linked/agent.md";
  const sourceRoot = removalSource([rel], { [rel]: [hashContent("stock")] });
  const report = install({ sourceRoot, targetRoot: root, includeCodeTemplates: false });
  assert.ok(existsSync(join(other, "agent.md")), "linked file must survive");
  assert.ok(report.kept.includes(rel));
});

test("install removes REMOVE_IF_PRESENT paths — generated agents AND canonical persona dirs", () => {
  const tmp = makeTempDir("remove-if-present-");
  try {
    // Use the release's actual removal list and give this fixture's old bytes stock hashes.
    const persona = ".playdreams/personas/dev-worker";
    const agent = ".claude/agents/dev-worker.md";
    const canonical = "---\nrole: implement\n---\nold worker\n";
    const projected = prependMarker("old worker\n", `${persona}/agent.md`);
    const { managed } = JSON.parse(
      readFileSync(join(REPO_ROOT, ".playdreams/template-manifest.json"), "utf8"),
    );
    const sourceRoot = removalSource(managed.removeIfPresent, {
      [agent]: [hashContent(projected)],
      [`${persona}/agent.md`]: [hashContent(canonical)],
    });
    mkdirSync(join(tmp, ".claude", "agents"), { recursive: true });
    writeFileSync(join(tmp, agent), projected);
    mkdirSync(join(tmp, ".playdreams", "personas", "dev-worker"), { recursive: true });
    writeFileSync(join(tmp, ".playdreams", "personas", "dev-worker", "agent.md"), canonical);
    const opts = { sourceRoot, targetRoot: tmp, includeCodeTemplates: false };
    const preview = install({ ...opts, dryRun: true });
    assert.ok(existsSync(join(tmp, agent)));
    assert.ok(existsSync(join(tmp, persona, "agent.md")));
    const report = install(opts);
    assert.deepEqual(preview.removed, report.removed);
    assert.ok(report.removed.includes(".claude/agents/dev-worker.md"), "generated agent removed");
    assert.ok(
      report.removed.includes(".playdreams/personas/dev-worker"),
      "canonical persona dir removed",
    );
    assert.ok(!existsSync(join(tmp, ".claude", "agents", "dev-worker.md")), "agent gone");
    assert.ok(!existsSync(join(tmp, ".playdreams", "personas", "dev-worker")), "persona dir gone");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("install reports no removals + deletes nothing on a clean dry-run", () => {
  const tmp = makeTempDir("remove-none-");
  try {
    const report = install({
      sourceRoot: smallSource(),
      targetRoot: tmp,
      includeCodeTemplates: false,
      dryRun: true,
    });
    assert.deepEqual(report.removed, []);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("project-local skills survive an update install and a reprojection", () => {
  const tmp = makeTempDir("project-skills-update-");
  const rel = `${PROJECT_SKILLS_DIR}/local-hex/SKILL.md`;
  const skill = join(tmp, rel);
  const text = "---\nname: local-hex\ndescription: Use when laying out a hex grid.\n---\nSteps.\n";
  const sha = (b) => createHash("sha256").update(b).digest("hex");
  install({ sourceRoot: smallSource(), targetRoot: tmp, includeCodeTemplates: false });
  mkdirSync(dirname(skill), { recursive: true });
  writeFileSync(skill, text);
  assert.ok(existsSync(skill), "the fixture skill is in place before the update");
  const before = sha(readFileSync(skill));
  const report = install({
    sourceRoot: smallSource(),
    targetRoot: tmp,
    includeCodeTemplates: false,
  });
  // An older harness's prune could have removed the projection; a rebuild must restore it.
  rmSync(join(tmp, ".claude/skills/local-hex"), { recursive: true, force: true });
  build({ root: tmp });
  assert.equal(sha(readFileSync(skill)), before, "canonical bytes unchanged");
  const sidecars = readdirSync(join(tmp, PROJECT_SKILLS_DIR), { recursive: true }).filter((f) =>
    String(f).endsWith(".harness-new"),
  );
  assert.deepEqual(sidecars, []);
  const inTree = (p) => p.replaceAll("\\", "/").startsWith(`${PROJECT_SKILLS_DIR}/`);
  for (const key of ["removed", "customizedManaged", "unknownManaged"])
    assert.deepEqual(report[key].filter(inTree), [], `${key} names no project skill`);
  assert.ok(existsSync(join(tmp, ".claude/skills/local-hex/SKILL.md")), "reprojected");
});

// --- the _bmad diet (4.6/D2): manifest excludeDirectories ---

test("isExcludedPath honors an excludes prefix list", () => {
  const excludes = ["_bmad/gds/workflows/2-design/gds-prd/"];
  assert.equal(isExcludedPath("_bmad/gds/workflows/2-design/gds-prd/SKILL.md", { excludes }), true);
  assert.equal(
    isExcludedPath("_bmad/gds/workflows/2-design/gds-gdd/SKILL.md", { excludes }),
    false,
  );
});

test("the manifest ships the D2 keep-list and excludes the dropped families", () => {
  // Decided from the manifest: that install() copies exactly what it ships is
  // install-customization-smoke.test.mjs.
  const { managed } = JSON.parse(
    readFileSync(join(REPO_ROOT, ".playdreams/template-manifest.json"), "utf8"),
  );
  const ships = (rel) =>
    existsSync(join(REPO_ROOT, rel)) &&
    (managed.files.includes(rel) || managed.directories.some((d) => rel.startsWith(d))) &&
    !isExcludedPath(rel, { excludes: managed.excludeDirectories });
  // dropped: research, ux-design, prd, generate-project-context, quick-flow, all of gametest
  for (const dropped of [
    "_bmad/gds/workflows/1-preproduction/research/research.template.md",
    "_bmad/gds/workflows/2-design/gds-create-ux-design/SKILL.md",
    "_bmad/gds/workflows/2-design/gds-prd/SKILL.md",
    "_bmad/gds/workflows/3-technical/gds-generate-project-context/SKILL.md",
    "_bmad/gds/workflows/gds-quick-flow/gds-quick-dev/SKILL.md",
    "_bmad/gds/workflows/gametest/gds-test-framework/SKILL.md",
    "_bmad/gds/workflows/gametest/gds-playtest-plan/SKILL.md",
    "_bmad/gds/workflows/gametest/gds-performance-test/SKILL.md",
    "_bmad/gds/agents/gds-agent-game-solo-dev/SKILL.md",
    "_bmad/gds/agents/gds-agent-game-dev/gametest/qa-index.csv",
    // the retired GDS production half (plan 8.3): stories, sprint machinery, dev-story, code-review
    ...RETIRED_GDS_WORKFLOWS.map((d) => `${d}/SKILL.md`),
  ])
    assert.ok(!ships(dropped), `${dropped} must NOT ship`);
  // kept: narrative (wired), investigate, architecture, readiness, the game-dev persona itself
  for (const kept of [
    "_bmad/gds/workflows/2-design/gds-create-narrative/SKILL.md",
    "_bmad/gds/workflows/4-production/gds-investigate/SKILL.md",
    "_bmad/gds/agents/gds-agent-game-dev/SKILL.md",
    "_bmad/gds/workflows/3-technical/gds-game-architecture/SKILL.md",
    "_bmad/gds/workflows/3-technical/gds-check-implementation-readiness/SKILL.md",
  ])
    assert.ok(ships(kept), `${kept} MUST ship`);
});

test("every excludeDirectories entry exists in the repo (BMAD-refresh drift guard)", (t) => {
  // If a BMAD refresh renames/moves a DROPPED family, its exclude prefix silently stops
  // matching and the family ships again. This guard makes that loud: on failure, re-run
  // the D2 review and update excludeDirectories + removeIfPresent (plan 4.6).
  // HARNESS-REPO-ONLY: in an installed game project the excluded dirs are legitimately
  // absent (removeIfPresent cleaned them). harness-dev/ never ships (ship-boundary), so
  // its presence is the harness-repo marker. A path in _bmad/gds/PRUNE.json is absent by design:
  // its exclusion only guards the window between vendoring a new upstream and re-running the prune.
  if (!existsSync(join(REPO_ROOT, "harness-dev")))
    return t.skip("installed project — exclusions already applied");
  const manifest = JSON.parse(
    readFileSync(join(REPO_ROOT, ".playdreams", "template-manifest.json"), "utf8"),
  );
  const pruned = new Set(PRUNED.map((p) => `${p}/`));
  for (const ex of manifest.managed.excludeDirectories) {
    if ([...pruned].some((p) => ex.startsWith(p))) continue;
    assert.ok(
      existsSync(join(REPO_ROOT, ex)),
      `${ex} no longer exists — a BMAD refresh moved/renamed it; reconcile the exclusion list`,
    );
  }
});

test("removeIfPresent cleans the dropped families from existing installs", () => {
  const manifest = JSON.parse(
    readFileSync(join(REPO_ROOT, ".playdreams", "template-manifest.json"), "utf8"),
  );
  for (const p of [
    "_bmad/gds/workflows/1-preproduction/research",
    "_bmad/gds/workflows/2-design/gds-create-ux-design",
    "_bmad/gds/workflows/2-design/gds-prd",
    "_bmad/gds/workflows/gds-quick-flow",
    "_bmad/gds/workflows/gametest/gds-test-framework",
    ...RETIRED_GDS_WORKFLOWS,
    ...PRUNED,
    ".playdreams/scripts/review-progress.mjs",
  ])
    assert.ok(manifest.managed.removeIfPresent.includes(p), `${p} should be in removeIfPresent`);
  for (const p of PRUNED)
    assert.ok(
      manifest.managed.excludeDirectories.includes(`${p}/`),
      `${p}/ should be in excludeDirectories`,
    );
});

test("the pruned BMAD paths are gone from the vendored tree", () => {
  assert.ok(PRUNED.length > 0);
  const back = PRUNED.filter((p) => existsSync(join(REPO_ROOT, p)));
  assert.deepEqual(back, [], "run node harness-dev/scripts/bmad-prune.mjs");
});
