import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { collectSources } from "./design-sources.mjs";
import { divergence, sceneNodes, sectionFor } from "./design-sources-text.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "design-sources.mjs");
const git = (root, ...args) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    windowsHide: true,
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
const put = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};

const SPEC = `# Shop screen\nStatus: decided\nSource: [teardown](../teardown/shop.md)\n\n## Shop screen\n- coin balance top right\n- three offer cards in a row\n- close button bottom center\n`;
const TEARDOWN = `# Teardown\n\n## Shop screen\n- coin balance top right\n- daily deal banner across the top\n- close button bottom center\n`;
const TSCN = `[gd_scene format=3]\n\n[node name="ShopScreen" type="Control"]\n\n[node name="HUD" type="CanvasLayer" parent="."]\n\n[node name="CoinLabel" type="Label" parent="HUD"]\n\n[node name="Offers" type="HBoxContainer" parent="."]\n`;

function fixture() {
  const root = makeTempDir("design-sources-");
  git(root, "init", "-q", "-b", "main");
  put(root, "docs/features/shop-screen.md", SPEC);
  put(root, "docs/teardown/shop.md", TEARDOWN);
  put(root, "docs/GDD.md", "# GDD\n\n## Core loop\nplay\n\n## Shop Screen\nbuy things\n");
  put(root, "scenes/shop_screen.tscn", TSCN);
  put(
    root,
    "ui/figma-links.json",
    '{"shop screen":"https://www.figma.com/design/abc123/Game?node-id=1-2"}\n',
  );
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "init");
  git(root, "checkout", "-q", "-b", "spec/shop-v2");
  put(root, "docs/specs/shop-redesign.md", "# Redesign\n\n## Shop screen\n- one big offer\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "branch spec");
  git(root, "checkout", "-q", "main");
  return root;
}

test("lists the feature doc, the branch-only spec, GDD, teardown, scene HUD and figma refs", () => {
  const root = fixture();
  try {
    const r = collectSources(root, "shop screen");
    assert.deepEqual(
      r.features.map((f) => f.path),
      ["docs/features/shop-screen.md"],
    );
    assert.ok(r.gdd.some((s) => s.heading === "Shop Screen"));
    assert.ok(r.research.some((d) => d.path === "docs/teardown/shop.md"));
    assert.equal(r.scenes[0].path, "scenes/shop_screen.tscn");
    assert.deepEqual(r.scenes[0].hudNodes, ["HUD", "HUD/CoinLabel"]);
    assert.ok(r.figma[0].urls[0].startsWith("https://www.figma.com/design/abc123"));
    const b = r.branches.find((x) => x.branch === "spec/shop-v2");
    assert.ok(b, "unmerged branch listed");
    assert.deepEqual(b.paths, ["docs/specs/shop-redesign.md"]);
    assert.ok(r.history.length >= 1, "git log touching matching paths");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("flags a decided spec whose screen section diverges from the teardown it cites", () => {
  const root = fixture();
  try {
    const r = collectSources(root, "shop screen");
    const d = r.divergences.find((x) => x.spec === "docs/features/shop-screen.md");
    assert.ok(d, "divergence flagged");
    assert.equal(d.decided, true);
    assert.equal(d.teardown, "docs/teardown/shop.md");
    assert.deepEqual(d.onlyInTeardown, ["daily deal banner across the top"]);
    assert.deepEqual(d.onlyInSpec, ["three offer cards in a row"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI prints the sources and the divergence flag", () => {
  const root = fixture();
  try {
    const out = execFileSync(process.execPath, [CLI, "shop screen", "--root", root], {
      windowsHide: true,
      encoding: "utf8",
    });
    assert.match(out, /docs\/features\/shop-screen\.md/);
    assert.match(out, /spec\/shop-v2/);
    assert.match(out, /DIVERGES/);
    const json = JSON.parse(
      execFileSync(process.execPath, [CLI, "shop screen", "--root", root, "--json"], {
        windowsHide: true,
        encoding: "utf8",
      }),
    );
    assert.equal(json.query, "shop screen");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("pure helpers: section, node paths, no divergence on matching sections", () => {
  assert.equal(sectionFor(TEARDOWN, "shop screen").heading, "Shop screen");
  assert.deepEqual(
    sceneNodes(TSCN).map((n) => n.path),
    [".", "HUD", "HUD/CoinLabel", "Offers"],
  );
  const s = sectionFor(TEARDOWN, "shop screen");
  assert.deepEqual(divergence(s, s), { onlyInSpec: [], onlyInTeardown: [] });
});

test("CLI without a query exits non-zero with usage", () => {
  assert.throws(
    () => execFileSync(process.execPath, [CLI], { windowsHide: true, stdio: "pipe" }),
    /usage/i,
  );
});
