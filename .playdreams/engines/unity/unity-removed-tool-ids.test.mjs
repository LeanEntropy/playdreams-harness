// @policy-test
// No shipped Unity doc, skill or script names a Unity-MCP tool id removed in plugin 1.0.0. Calling a
// tool the plugin does not have logs a console ERROR (which fails unity-validate), so every call
// goes through mcp-wrap/tool-names.mjs, which picks the tool the installed plugin lists. Only that
// file, the mcp-tools.json inventory (pre-1.0 plugins still call the old ids) and tests may name them.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { REMOVED_IN_1_0 } from "./mcp-wrap/tool-names.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const UNITY = join(ROOT, ".playdreams", "engines", "unity");
const ALLOWED = new Set([
  ".playdreams/engines/unity/mcp-tools.json",
  ".playdreams/engines/unity/mcp-wrap/tool-names.mjs",
]);
const SCANNED = /\.(md|mjs)$/;
const ID_RE = new RegExp(`(?<![\\w-])(${REMOVED_IN_1_0.join("|")})(?![\\w-])`, "g");

// Pure: [{ path, text }] -> ["path:line id", …] for every removed id outside the allowed files.
function staleIdHits(files) {
  const hits = [];
  for (const { path, text } of files) {
    if (ALLOWED.has(path) || path.endsWith(".test.mjs") || !SCANNED.test(path)) continue;
    text.split("\n").forEach((line, i) => {
      for (const m of line.matchAll(ID_RE)) hits.push(`${path}:${i + 1} ${m[1]}`);
    });
  }
  return hits;
}

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

// Shipped Unity surface: the whole engine module plus the Unity scripts and hooks outside it.
function shippedUnityFiles() {
  const lib = join(ROOT, ".playdreams", "scripts", "lib");
  const hooks = join(ROOT, ".playdreams", "hooks");
  const named = (dir) =>
    readdirSync(dir)
      .filter((f) => f.startsWith("unity-"))
      .map((f) => join(dir, f));
  return [...walk(UNITY), ...named(lib), ...named(hooks)]
    .map((abs) => relative(ROOT, abs).replaceAll("\\", "/"))
    .filter((path) => SCANNED.test(path))
    .map((path) => ({ path, text: readFileSync(join(ROOT, path), "utf8") }));
}

test("a fixture doc naming a removed id is caught", () => {
  const hits = staleIdHits([
    { path: ".playdreams/engines/unity/skills/x/SKILL.md", text: "1. Call `assets-refresh`." },
    { path: ".playdreams/engines/unity/mcp-wrap/tool-names.mjs", text: "'assets-refresh'" },
    { path: ".playdreams/engines/unity/mcp-wrap/a.test.mjs", text: "'assets-refresh'" },
    { path: ".playdreams/engines/unity/x.md", text: "my-assets-refresh-helper is fine" },
  ]);
  assert.deepEqual(hits, [".playdreams/engines/unity/skills/x/SKILL.md:1 assets-refresh"]);
});

test("no shipped Unity doc, skill or script names a tool removed in Unity-MCP 1.0", () => {
  const files = shippedUnityFiles();
  assert.ok(files.length > 20, `scanned only ${files.length} files`);
  const hits = staleIdHits(files);
  assert.deepEqual(
    hits,
    [],
    `route these through mcp-wrap/cli.mjs (refresh, play-state, console-errors) or tool-names.mjs:\n${hits.join("\n")}`,
  );
});
