// @policy-test
import assert from "node:assert/strict";
import nodeFs from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  CACHE_REL,
  checkHookMatchers,
  hookMatcherLine,
  hookMatcherLines,
  staleHookMatchers,
  staleRenames,
} from "./mcp-hook-matchers.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const STOCK_CMD = 'node "$CLAUDE_PROJECT_DIR/.playdreams/hooks/model-routing-gate.mjs"';
const USER_CMD = "node scripts/my-asset-log.mjs";
const group = (matcher, ...commands) => ({
  matcher,
  hooks: commands.map((command) => ({ type: "command", command })),
});

function project({ unified = true, settings, local } = {}) {
  const root = makeTempDir("pd-hook-matchers-");
  const w = (rel, v) => {
    nodeFs.mkdirSync(join(root, rel, ".."), { recursive: true });
    nodeFs.writeFileSync(join(root, rel), JSON.stringify(v));
  };
  w(".playdreams/config.json", { engine: "godot", mcp: { unified } });
  if (settings) w(".claude/settings.json", settings);
  if (local) w(".claude/settings.local.json", local);
  return root;
}

test("staleRenames maps every pd- server spelling to its unified group", () => {
  assert.deepEqual(staleRenames("mcp__pd-asset-bank__search_assets"), [
    { from: "mcp__pd-asset-bank__search_assets", to: "mcp__playdreams__assets_search_assets" },
  ]);
  assert.equal(staleRenames("mcp__pd_godot_engineering__.*")[0].to, "mcp__playdreams__godot_.*");
  assert.equal(
    staleRenames("mcp__pd-gdk__get_taxonomy")[0].to,
    "mcp__playdreams__gdk_get_taxonomy",
  );
  assert.equal(
    staleRenames("mcp__pd-game-design-knowledge__search_genres")[0].to,
    "mcp__playdreams__gdk_search_genres",
  );
  assert.equal(
    staleRenames("mcp__pd-code-templates__list_templates")[0].to,
    "mcp__playdreams__templates_list_templates",
  );
  assert.equal(staleRenames("mcp__pd[_-]asset[_-]bank__.*")[0].to, "mcp__playdreams__assets_.*");
});

test("staleRenames ignores non-PD tools and matchers that already cover the new name", () => {
  assert.deepEqual(staleRenames("mcp__context7__.*|Write|Edit"), []);
  assert.deepEqual(staleRenames("mcp__playdreams__assets_.*"), []);
  assert.deepEqual(
    staleRenames("mcp__pd-asset-bank__search_assets|mcp__playdreams__assets_search_assets"),
    [],
  );
  assert.deepEqual(staleRenames("mcp__pd_godot_engineering__.*|mcp__playdreams__godot_.*"), []);
});

test("staleHookMatchers reports user entries and skips stock-only groups", () => {
  const isStock = (e) => e.command.includes(".playdreams/hooks/");
  const s = {
    hooks: {
      PreToolUse: [
        group("mcp__pd-asset-bank__search_assets", USER_CMD),
        group("mcp__pd-godot-engineering__.*", STOCK_CMD),
      ],
      PostToolUse: [group("mcp__pd-asset-bank__import_assets", STOCK_CMD, USER_CMD)],
    },
  };
  const found = staleHookMatchers(s, { isStock });
  assert.deepEqual(
    found.map((f) => [f.event, f.matcher, f.hooks]),
    [
      ["PreToolUse", "mcp__pd-asset-bank__search_assets", 1],
      ["PostToolUse", "mcp__pd-asset-bank__import_assets", 1],
    ],
  );
  assert.deepEqual(staleHookMatchers({}, { isStock }), []);
});

test("a user hook with an old matcher gives one [mcp] warning line naming file and rename", async () => {
  const root = project({
    settings: { hooks: { PreToolUse: [group("mcp__pd-asset-bank__search_assets", USER_CMD)] } },
    local: { hooks: { PostToolUse: [group("mcp__pd_gdk__.*", USER_CMD)] } },
  });
  const line = await hookMatcherLine(root);
  assert.match(line, /^\[mcp\] 2 of your hooks still match old pd-\* tools and no longer fire:/);
  assert.match(
    line,
    /PreToolUse mcp__pd-asset-bank__search_assets -> mcp__playdreams__assets_search_assets \(\.claude\/settings\.json\)/,
  );
  assert.match(
    line,
    /PostToolUse mcp__pd_gdk__\.\* -> mcp__playdreams__gdk_\.\* \(\.claude\/settings\.local\.json\)/,
  );
  assert.equal(line.split("\n").length, 1);
  const doctor = await hookMatcherLines(root);
  assert.equal(doctor.length, 3);
});

test("stock-only hooks with old matchers give nothing", async () => {
  const root = project({
    settings: { hooks: { PreToolUse: [group("mcp__pd-godot-engineering__.*", STOCK_CMD)] } },
  });
  assert.equal(await hookMatcherLine(root), null);
});

test("a project not on the unified server gives nothing", async () => {
  const root = project({
    unified: false,
    settings: { hooks: { PreToolUse: [group("mcp__pd-asset-bank__search_assets", USER_CMD)] } },
  });
  assert.equal(await hookMatcherLine(root), null);
});

test("the cache serves unchanged files without re-reading; a change rescans", async () => {
  const root = project({
    settings: { hooks: { PreToolUse: [group("mcp__pd-asset-bank__search_assets", USER_CMD)] } },
  });
  const first = await checkHookMatchers(root);
  assert.equal(first.cached, false);
  assert.equal(first.findings.length, 1);
  assert.ok(nodeFs.existsSync(join(root, CACHE_REL)));

  const reads = [];
  const spy = {
    ...nodeFs,
    readFileSync: (p, ...a) => {
      reads.push(String(p));
      return nodeFs.readFileSync(p, ...a);
    },
  };
  const second = await checkHookMatchers(root, { fsLike: spy });
  assert.equal(second.cached, true);
  assert.deepEqual(second.findings, first.findings);
  assert.deepEqual(
    reads.filter((p) => !p.endsWith("mcp-hook-matchers.json")),
    [],
    "only the cache file is read on a hit",
  );

  const p = join(root, ".claude", "settings.json");
  nodeFs.writeFileSync(p, JSON.stringify({ hooks: {} }));
  const later = new Date(Date.now() + 5000);
  nodeFs.utimesSync(p, later, later);
  const third = await checkHookMatchers(root);
  assert.equal(third.cached, false);
  assert.deepEqual(third.findings, []);
});

test("the stock PreToolUse matcher routes char_ writes and is never reported as a stale rename", async () => {
  const stock = JSON.parse(
    nodeFs.readFileSync(
      join(import.meta.dirname, "..", "..", "..", ".claude", "settings.json"),
      "utf8",
    ),
  );
  const pre = stock.hooks.PreToolUse.find((g) => g.matcher?.includes("mcp__playdreams__art_"));
  assert.match(pre.matcher, /\|mcp__playdreams__char_\(\?!\(\?:[a-z_|]+\)\$\)\.\*(?:\||$)/);
  assert.deepEqual(staleRenames(pre.matcher), []);
  const root = project({ settings: stock });
  assert.equal(await hookMatcherLine(root), null);
  assert.deepEqual((await checkHookMatchers(root)).findings, []);
});
