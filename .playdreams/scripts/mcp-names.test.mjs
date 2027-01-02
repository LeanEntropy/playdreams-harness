// @policy-test
// No shipped file names an MCP server by a name it no longer has.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import nodePath from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { RENAMED } from "./lib/mcp-renamed.mjs";
import { HTTP_SYNC_ALLOW } from "./lib/mcp-sync-policy.mjs";

const ROOT = nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (...rel) => readFileSync(nodePath.join(ROOT, ...rel), "utf8");
const readJson = (...rel) => JSON.parse(read(...rel));
const ENGINES = nodePath.join(ROOT, ".playdreams", "engines");
const dirs = (abs) =>
  readdirSync(abs, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);

// The old SERVER names survive only where they must: the alias/rename/migration code (the legacy
// allow globs left with the alias window, M3.2). Service ids (pd-auth scopes, Worker hosts,
// the art-source value "asset-bank") are not server names and are not matched: each ban below
// matches only a server use (a tool prefix, a --server value, "the X MCP/server"). Doc file names
// and the bundled server's directory are file names, so they are stripped before matching.
const ALLOWED_MENTIONS = [
  ".playdreams/scripts/mcp-classes.mjs",
  ".playdreams/scripts/lib/mcp-renamed.mjs",
  ".playdreams/scripts/mcp-classes.test.mjs",
];
const OLD = "(?:pd-gdk|asset-bank|templates|godot-game-engineering)";
const BANS = [
  /mcp__(?:game[-_]design[-_]knowledge|pd[-_]gdk|asset[-_]bank|templates|godot[-_]game[-_]engineering)__/,
  /(?<!pd[-_])game[-_]design[-_]knowledge/, // not the new pd- name
  /godot[-_]game[-_]engineering/,
  new RegExp(`--server[ =]${OLD}\\b`),
  new RegExp(`(?<![\\w-])${OLD}\\s+(?:MCP|server)\\b`), // not pd-asset-bank / pd-code-templates
];
const FILE_NAMES =
  /_game-design-knowledge\.md|_godot-game-engineering\.md|mcp-servers\/godot-game-engineering/g;
const banned = (line) => BANS.some((re) => re.test(line.replace(FILE_NAMES, "")));

function walk(rel, keep) {
  const abs = nodePath.join(ROOT, rel);
  if (!existsSync(abs)) return [];
  const out = [];
  for (const d of readdirSync(abs, { withFileTypes: true })) {
    const child = `${rel}/${d.name}`;
    if (d.isDirectory()) {
      if (d.name !== "node_modules" && d.name !== "__fixtures__") out.push(...walk(child, keep));
    } else if (keep(d.name)) out.push(child);
  }
  return out;
}

function scannedFiles() {
  const any = () => true;
  const code = (n) => n.endsWith(".mjs") && !n.endsWith(".test.mjs");
  return [
    ...["agent-extensions", "skills", "personas", "contexts", "engines", "mcps"].flatMap((d) =>
      walk(`.playdreams/${d}`, any),
    ),
    ".playdreams/harness-doctrine.md",
    ".playdreams/mcp-base.json",
    ...walk(".playdreams/commands", (n) => n.endsWith(".md")),
    ...walk(".playdreams/scripts", code),
    ...walk(".playdreams/hooks", code),
    "GETTING-STARTED.md",
    ".env.example",
    ".env.publisher.example",
  ].filter((f) => existsSync(nodePath.join(ROOT, f)));
}

test("the bans catch server uses and spare service ids, file names and the new names", () => {
  for (const hit of [
    "mcp__pd-gdk__search_genres",
    "mcp__templates__list_templates",
    "the godot-game-engineering MCP",
    "--server asset-bank",
    "the asset-bank MCP",
    "templates server",
  ])
    assert.ok(banned(hit), hit);
  for (const miss of [
    "mcp__pd-game-design-knowledge__*",
    "the pd-asset-bank MCP",
    "pd-code-templates server",
    '"source": "asset-bank"',
    "_godot-game-engineering.md",
    ".playdreams/mcp-servers/godot-game-engineering/",
    "the pd-gdk service",
  ])
    assert.ok(!banned(miss), miss);
});

test("no shipped file names an old server outside the allow-list", () => {
  const files = scannedFiles();
  assert.ok(files.length > 50, `scan set is suspiciously small: ${files.length}`);
  const offending = [];
  for (const file of files) {
    if (ALLOWED_MENTIONS.includes(file)) continue;
    read(file)
      .split(/\r?\n/)
      .forEach((line, i) => {
        if (banned(line)) offending.push(`${file}:${i + 1}`);
      });
  }
  assert.deepEqual(
    offending,
    [],
    `old server name outside the allow-list:\n${offending.join("\n")}`,
  );
});

test("no composed MCP config keys a server by an old name", () => {
  const old = Object.keys(RENAMED);
  const configs = [[".playdreams", "mcp-base.json"]];
  for (const e of dirs(ENGINES))
    if (existsSync(nodePath.join(ROOT, ".playdreams", "engines", e, "mcp.json")))
      configs.push([".playdreams", "engines", e, "mcp.json"]);
  for (const rel of configs) {
    const cfg = readJson(...rel);
    const names = [...Object.keys(cfg.mcpServers ?? {}), ...(cfg.base ?? [])];
    const stale = names.filter((n) => old.includes(n));
    assert.deepEqual(stale, [], `${rel.join("/")} keys an old server name`);
  }
});

test("the allow-list names real files", () => {
  for (const f of ALLOWED_MENTIONS) assert.ok(existsSync(nodePath.join(ROOT, f)), `${f} is gone`);
});

// The shared templates token is retired: PLAYDREAMS_MCP_TOKEN is the one key variable for every
// hosted service. Only the migration still names the old variable (the pre-switch line it matches).
const OLD_KEY = /PLAYDREAMS_TEMPLATES_TOKEN/;
const OLD_KEY_ALLOWED = [];

test("one key variable for every hosted service", () => {
  assert.deepEqual([...HTTP_SYNC_ALLOW], ["PLAYDREAMS_MCP_TOKEN"]);
  const files = scannedFiles();
  assert.ok(files.length > 50, `scan set is suspiciously small: ${files.length}`);
  assert.ok(
    files.some((f) => f.startsWith(".playdreams/scripts/lib/")),
    "scan set lacks .playdreams/scripts/lib/*.mjs",
  );
  const offending = [];
  for (const file of files) {
    if (OLD_KEY_ALLOWED.includes(file)) continue;
    read(file)
      .split(/\r?\n/)
      .forEach((line, i) => {
        if (OLD_KEY.test(line)) offending.push(`${file}:${i + 1}`);
      });
  }
  assert.deepEqual(
    offending,
    [],
    `PLAYDREAMS_TEMPLATES_TOKEN still named:\n${offending.join("\n")}`,
  );
});
