/**
 * Smoke for the Godot Game Engineering tools, run through the SHIPPED bundle (dist/dispatch.mjs,
 * what the unified playdreams server imports) against its bundled data: no MCP transport, no
 * network, no tsx. Covers recipe lookup and search, the shared GDScript rule engine, curated
 * diagnose_build_error knowledge, and the WASM-backed project indexer (get_project_index).
 *   node .playdreams/mcp-servers/godot-game-engineering/smoke.mjs
 * Exit 0 when every check passes, 1 on the first failure.
 */

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkGdscript, loadGdscriptRules } from "../../scripts/lib/gdscript-rules.mjs";
import { makeProjectTempDir } from "../../scripts/lib/project-tmp.mjs";
import { ALL_TOOLS, callTool } from "./dist/dispatch.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
function check(cond, msg) {
  if (!cond) {
    console.error(`[X] ${msg}`);
    process.exit(1);
  }
  console.log(`[V] ${msg}`);
}
async function call(name, args) {
  const r = await callTool(name, args);
  check(!r.isError, `${name} answered without error`);
  return JSON.parse(r.content[0].text);
}

check(ALL_TOOLS.length > 0, `the bundle lists ${ALL_TOOLS.length} tools`);

// 1) Recipes: search, then a full lookup of a hit.
const found = await call("search_recipes", { query: "spring" });
const hits = found.results ?? found.recipes ?? found;
check(Array.isArray(hits) && hits.length > 0, "search_recipes finds recipes for 'spring'");
const recipe = await call("get_system_recipe", { system: "spring-property-effect" });
check(JSON.stringify(recipe).includes("spring-property-effect"), "get_system_recipe returns the recipe");

// 2) The shared GDScript rule engine (the write-time hook runs it) on a Godot 3 snippet.
const bad = 'export var health = 100\nfunc _ready():\n\tyield(get_tree().create_timer(1.0), "timeout")\n';
const rules = loadGdscriptRules(join(HERE, "..", "..", ".."));
check(Array.isArray(rules) && rules.length > 0, "validation-rules.json loads");
const { findings } = checkGdscript(bad, { rules, path: "player.gd" });
check(findings.some((f) => f.severity === "error"), "the rule engine flags the Godot 3 snippet");

// 3) diagnose_build_error enriched with curated build-error knowledge.
const log = 'res://scripts/player.gd:15 - Parse Error: Expected ":" after function declaration.';
const diag = await call("diagnose_build_error", { error_log: log, build_type: "export_web" });
check(diag.total_errors >= 1, "diagnose_build_error detects the parse error");
check(diag.knowledge_source === "build-error-knowledge", "curated build-error knowledge is used");
check(diag.curated_solutions?.[0]?.solutionId === "gdscript/parse-error", "top curated solution is gdscript/parse-error");

// 4) The WASM project indexer over a tiny fake project.
const root = makeProjectTempDir("gge-smoke-");
try {
  mkdirSync(join(root, "scripts"));
  writeFileSync(join(root, "project.godot"), '[autoload]\n\nGameState="*res://scripts/game_state.gd"\n');
  writeFileSync(
    join(root, "scripts", "player.gd"),
    'class_name Player\nextends CharacterBody2D\nsignal died\nsignal jumped\n@export var speed: float = 200.0\nfunc take_damage(amount: int) -> void:\n\temit_signal("died")\n',
  );
  writeFileSync(join(root, "scripts", "game_state.gd"), "extends Node\nsignal score_changed\n");
  const r = await callTool("get_project_index", { project_path: root });
  if (r.isError && r.content[0].text.includes("not installed")) {
    console.error("[X] get_project_index: web-tree-sitter is not installed (npm install in .playdreams/mcp-servers/)");
    process.exit(1);
  }
  check(!r.isError, "get_project_index answered without error");
  const index = JSON.parse(r.content[0].text);
  check(index.summary?.totalScripts === 2, "get_project_index indexed 2 scripts");
  check(index.summary?.totalSignals >= 2, "the indexer found the signals");
  check(index.autoloads?.[0]?.name === "GameState", "the indexer found the autoload");
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log("\n[V] Godot engineering smoke passed (shipped bundle, bundled data, no network).");
