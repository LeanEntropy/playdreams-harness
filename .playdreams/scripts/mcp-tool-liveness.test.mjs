// @policy-exempt: functional test of the shipped godot-engineering bundle; it reads only that bundle and its own index
// LIVENESS, the real thing: load the SHIPPED godot-game-engineering bundle (dist/dispatch.mjs, what
// the unified playdreams server imports in-process) and ask every knowledge-returning tool a question
// whose answer is present in the bundled resources. A tool that answers "No matching …" for a recipe
// id read out of its own index is DEAD, whatever its handler topology looks like.
//
// This is the test the handler-presence one (mcp-tool-handlers.test.mjs) cannot be: that one proves
// every advertised tool has a `case`, which is a real invariant and a cheap one, but every handler
// could return empty forever and it would stay green — exactly how `search_session_history` shipped
// for months answering nothing.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { repoRoot } from "./paths.mjs";

const ROOT = repoRoot(import.meta.url);
const GGE = join(ROOT, ".playdreams", "mcp-servers", "godot-game-engineering");
const RES = join(GGE, "resources");

// Real ids, read out of the bundled resources — never invented, so a query that misses is the
// server's fault and not the test's.
function bundledIds() {
  const index = JSON.parse(readFileSync(join(RES, "_index.json"), "utf8"));
  const recipe = index.entries[0];
  const blueprint = readdirSync(join(RES, "blueprints"))
    .filter((f) => f.endsWith(".json"))[0]
    .replace(/\.json$/, "");
  const design = readdirSync(join(RES, "technical-designs"))
    .filter((f) => f.endsWith(".md") && !f.endsWith("_metagame.md"))[0]
    .replace(/\.md$/, "")
    .replaceAll("__", "/");
  const addon = JSON.parse(readFileSync(join(RES, "addons.json"), "utf8")).addons[0];
  return { recipe, blueprint, design, addon };
}

// The knowledge-returning surface: every tool whose answer IS the knowledge (the action tools
// mutate a project and are covered elsewhere). Each entry is a question with a known answer.
function knowledgeCalls(ids) {
  return [
    ["get_server_info", {}, (t) => /"recipes":\s*[1-9]/.test(t)],
    ["get_system_recipe", { system: ids.recipe.id }, (t) => t.includes(ids.recipe.id)],
    ["search_recipes", { query: ids.recipe.system.replaceAll("_", " ") }, (t) => /"id"/.test(t)],
    ["get_implementation_blueprint", { genre_id: ids.blueprint }, (t) => t.length > 100],
    ["get_technical_design", { genre_id: ids.design }, (t) => t.length > 100],
    ["search_addons", { query: ids.addon.name.split(" ")[0] }, (t) => /"slug"/.test(t)],
    ["get_addon_details", { addon_id: ids.addon.slug }, (t) => t.includes(ids.addon.slug)],
  ];
}

// The shapes a dead knowledge tool answers with. Deliberately NOT the word "error": a validator
// legitimately reports errors in the code it was given, and that is a live answer.
const MISS = /no matching|not found|no recipe found|no .{0,30} available/i;

test("LIVENESS: every knowledge tool answers a question its own bundled data can answer", async () => {
  const bundle = pathToFileURL(join(GGE, "dist", "dispatch.mjs")).href;
  const { ALL_TOOLS, callTool } = await import(bundle);
  const ids = bundledIds();
  const names = new Set(ALL_TOOLS.map((x) => x.name));
  assert.ok(names.size > 20, `the bundle lists ${names.size} tools`);
  const dead = [];
  for (const [name, args, ok] of knowledgeCalls(ids)) {
    assert.ok(names.has(name), `${name} is not advertised by the bundle`);
    const res = await callTool(name, args);
    const text = (res?.content ?? []).map((c) => c.text ?? "").join("\n");
    if (res?.isError) dead.push(`${name}: error ${text.slice(0, 120)}`);
    else if (!text.trim()) dead.push(`${name}: empty answer`);
    else if (MISS.test(text.slice(0, 200))) dead.push(`${name}: ${text.slice(0, 120)}`);
    else if (!ok(text)) dead.push(`${name}: answered, but not with what was asked for`);
  }
  assert.deepEqual(dead, [], "knowledge tools that returned nothing usable");
});
