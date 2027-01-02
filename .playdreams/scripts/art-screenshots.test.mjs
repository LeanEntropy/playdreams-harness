// The Screenshots tag (owner request 2026-12-16): captures and screenshots are listed in the Gallery
// under their own "Screenshots" chip, never hidden and never under In Game, All or any other chip.
// A screenshot tree is the runners' own `.playdreams/var/screenshots/` (web capture), and any
// `screenshots/` or `captures/` folder in the project (Godot and Unity shots, perf and postcard runs),
// gitignored or not, and whatever the Ignored folders list says about those two names. The folders
// AROUND it still follow the policy: a `captures/` inside node_modules or .worktrees stays out.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { CATEGORIES } from "./art-categories.mjs";
import { galleryFacets, queryGallery } from "./art-gallery-query.mjs";
import { clearGitPathsMemo } from "./art-git-paths.mjs";
import { loadIndex } from "./art-registry.mjs";
import { classifyLocation, locationContext } from "./art-registry-media.mjs";
import { scanArt } from "./art-registry-scan.mjs";
import { isExcludedDir } from "./art-registry-scan-paths.mjs";
import { exclusionPolicy } from "./art-scan-policy.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";
import { CATEGORY_CHIPS } from "./sprite-studio-assets/gallery-view.js";
import { CATEGORIES as UI_CATEGORIES } from "./sprite-studio-assets/studio-reducer.js";

const ignoredAll = { ok: true, statusOf: () => "ignored" };
const WS = { gameDir: ".", gameDirMode: "prototypes-workspace", ignore: exclusionPolicy(null) };

test("screenshot trees classify as `screenshot`, gitignored or not, default Ignored list or not", () => {
  for (const rel of [
    ".playdreams/var/screenshots/web/title-2026-12-16T10-00-00-000Z.png",
    "screenshots/shots/menu.png",
    "Game/screenshots/menu.png",
    "prototypes/x/captures/run-1/frames/01.png",
    "captures/perf-runs/s1/hitch.png",
  ]) {
    assert.equal(classifyLocation(rel, WS), "screenshot", rel);
    assert.equal(
      classifyLocation(rel, { ...WS, git: ignoredAll }),
      "screenshot",
      `${rel} (gitignored)`,
    );
  }
  assert.equal(
    classifyLocation(".playdreams/var/screenshots/_", WS),
    "screenshot",
    "the dir probe",
  );
});

test("the folders around a screenshot tree still follow the policy", () => {
  for (const rel of [
    "node_modules/pkg/screenshots/a.png",
    ".worktrees/w/captures/a.png",
    "a/test-results/captures/a.png",
    "captures/test-results/a.png",
    "prototypes/x/node_modules/captures/a.png",
    ".playdreams/var/tmp/screenshots/a.png",
  ])
    assert.equal(classifyLocation(rel, WS), "excluded", rel);
  const custom = { ...WS, ignore: exclusionPolicy({ artStudio: { ignoredFolders: ["old"] } }) };
  assert.equal(classifyLocation("old/captures/a.png", custom), "excluded", "an ignored parent");
  // In the harness's own dev repo only the runners' tree counts (fixtures hold screenshots/ dirs).
  const dev = { ...WS, devRepo: true };
  assert.equal(classifyLocation(".playdreams/var/screenshots/web/a.png", dev), "screenshot");
  assert.equal(classifyLocation("tests/fixtures/screenshots/a.png", dev), "excluded");
  // Not a screenshot tree: a file merely NAMED like one.
  assert.equal(classifyLocation("art/screenshots.png", WS), "wip");
});

test("the scan walks .playdreams/var/screenshots but no other harness runtime folder", () => {
  const ctx = { ...WS };
  assert.equal(isExcludedDir(".playdreams", ctx), false);
  assert.equal(isExcludedDir(".playdreams/var", ctx), false);
  assert.equal(isExcludedDir(".playdreams/var/screenshots", ctx), false);
  assert.equal(isExcludedDir(".playdreams/var/screenshots/web", ctx), false);
  assert.equal(isExcludedDir(".playdreams/var/tmp", ctx), true);
  assert.equal(isExcludedDir("prototypes/x/captures", { ...ctx, git: ignoredAll }), false);
});

const rec = (id, path) => ({
  artId: id,
  createdAt: "2026-12-16T00:00:00.000Z",
  file: { path, sha256: "a".repeat(64), kind: "image", mediaType: "image/png", w: 8, h: 8 },
  origin: "unknown",
  actor: { type: "agent", name: "x" },
});
const ids = (r) => r.items.map((i) => i.artId).sort();

test("Screenshots is its own chip: nowhere else, not even All, In Game, Agent output or Starred", () => {
  const recs = [
    rec("s1", ".playdreams/var/screenshots/web/a-2026-12-16T10-00-00-000Z.png"),
    rec("s2", "prototypes/x/captures/run/01.png"),
    rec("g1", "prototypes/x/public/hero.png"),
  ];
  const everything = { has: () => true, missing: () => true };
  const ctx = {
    ...WS,
    stars: everything,
    sources: everything,
    agentOutput: () => true,
    categories: { of: () => ({ inGame: true, marketing: true, inProgress: true }) },
  };
  assert.deepEqual(ids(queryGallery(recs, ctx, { category: "screenshots" })), ["s1", "s2"]);
  for (const c of ["", "game", "marketing", "starred", "nosource", "agent"])
    assert.ok(
      !ids(queryGallery(recs, ctx, { category: c })).some((id) => id.startsWith("s")),
      `a screenshot listed under "${c || "All"}"`,
    );
  const f = galleryFacets(recs, ctx, {}).category;
  assert.equal(f.screenshots, 2);
  assert.equal(f.all, 0, "g1 is agent output here; the screenshots are not counted in All");
  assert.equal(f.game, 0, "the screenshots are not In Game (g1 is agent output here)");
  assert.equal(f.agent, 1, "and not Agent output");
  const plain = { ...WS };
  assert.deepEqual(ids(queryGallery(recs, plain, {})), ["g1"], "All without the overlays");
  assert.deepEqual(ids(queryGallery(recs, plain, { category: "screenshots" })), ["s1", "s2"]);
});

test("the chip exists on both sides: the server's categories and the Gallery's chips", () => {
  assert.ok(CATEGORIES.includes("screenshots"));
  assert.ok(UI_CATEGORIES.includes("screenshots"));
  assert.deepEqual(
    CATEGORY_CHIPS.find(([k]) => k === "screenshots"),
    ["screenshots", "Screenshots", "screenshots"],
  );
});

// Over a REAL git repo: a gitignored captures/ and the web runner's folder are registered and listed
// under Screenshots only; a gitignored folder that is not a screenshot tree stays out.
let hasGit = true;
try {
  execFileSync("git", ["--version"], { windowsHide: true, stdio: "ignore" });
} catch {
  hasGit = false;
}
const env = spawnEnvForTests();
const g = (cwd, ...args) =>
  execFileSync("git", ["-C", cwd, ...args], { windowsHide: true, encoding: "utf8", env });
const png = (n) => encodePng({ width: 1, height: 1, data: Buffer.from([n & 255, n >> 8, 1, 255]) });
const put = (root, rel, body) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), body);
};

test("a real scan registers gitignored captures and lists them under Screenshots only", {
  skip: !hasGit,
}, () => {
  clearGitPathsMemo();
  const root = makeTempDir("art-shots-git-");
  g(root, "init", "-q");
  g(root, "config", "user.email", "t@t");
  g(root, "config", "user.name", "t");
  put(root, ".gitignore", "captures/\nrenders/\n.playdreams/var/\n");
  put(
    root,
    ".playdreams/config.json",
    JSON.stringify({ gameDir: ".", gameDirMode: "prototypes-workspace" }),
  );
  put(root, "prototypes/x/public/a.png", png(1));
  g(root, "add", ".gitignore", "prototypes/x/public/a.png");
  g(root, "commit", "-q", "-m", "init");
  for (let i = 0; i < 3; i++) put(root, `prototypes/x/captures/c${i}.png`, png(10 + i));
  put(root, ".playdreams/var/screenshots/web/t-2026-12-16T10-00-00-000Z.png", png(40));
  put(root, "prototypes/x/renders/r.png", png(50));
  assert.equal(scanArt(root, { full: true }).complete, true);
  const records = loadIndex(root).records;
  const ctx = locationContext(root);
  const list = (category) =>
    queryGallery(records, ctx, { category, limit: 200 })
      .items.map((i) => i.path)
      .sort();
  assert.deepEqual(list("screenshots"), [
    ".playdreams/var/screenshots/web/t-2026-12-16T10-00-00-000Z.png",
    "prototypes/x/captures/c0.png",
    "prototypes/x/captures/c1.png",
    "prototypes/x/captures/c2.png",
  ]);
  assert.deepEqual(list(""), ["prototypes/x/public/a.png"]);
  assert.ok(!list("game").some((p) => p.includes("captures") || p.includes("screenshots")));
  assert.ok(
    ![...records.values()].some((r) => r.file.path.includes("/renders/")),
    "gitignored output",
  );
});
