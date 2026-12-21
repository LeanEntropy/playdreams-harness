// @policy-test
// Every PD MCP server a hook guards stays guarded under every name it can carry: the shipped pd- name
// in both tool-id spellings, and — while the migration aliases exist — each old name RENAMED maps
// to it. A rename that updates the composed .mcp.json key but misses a gate's prefix list or a
// settings matcher disarms that gate silently (the hook simply never fires), so it is checked here.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { RENAMED, TOOL_RENAMED, UNIFIED_SERVER } from "../scripts/lib/mcp-renamed.mjs";
import { baseAction, decide, isGodotMcpTool } from "./mcp-action-gate.mjs";
import { checksFor } from "./pretool-dispatch.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const readJson = (...rel) => JSON.parse(readFileSync(join(ROOT, ...rel), "utf8"));
const ENGINES = join(ROOT, ".playdreams", "engines");
const engineDirs = () =>
  readdirSync(ENGINES, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);

// pd- server key -> the engines whose fragment composes it ("*" = mcp-base.json, every engine).
function shippedPdServers() {
  const out = new Map();
  const add = (k, where) => k.startsWith("pd-") && out.set(k, [...(out.get(k) ?? []), where]);
  for (const k of Object.keys(readJson(".playdreams", "mcp-base.json").mcpServers)) add(k, "*");
  for (const e of engineDirs()) {
    const rel = [".playdreams", "engines", e, "mcp.json"];
    if (!existsSync(join(ROOT, ...rel))) continue;
    for (const k of Object.keys(readJson(...rel).mcpServers ?? {})) add(k, e);
  }
  return out;
}

// Every tool id a server can arrive under: new name + RENAMED aliases, each in both spellings.
function toolIds(server) {
  const names = [server, ...Object.keys(RENAMED).filter((old) => RENAMED[old] === server)];
  return names.flatMap((n) => [`mcp__${n}__x`, `mcp__${n.replaceAll("-", "_")}__x`]);
}

// The settings file an engine's project runs on: its own seed, else the shipped .claude one.
function settingsFor(engine) {
  const seed = [".playdreams", "engines", engine, "settings.json"];
  return existsSync(join(ROOT, ...seed)) ? seed : [".claude", "settings.json"];
}

// Claude Code applies a hook matcher as a whole-name regex.
function matchers(settingsRel, event, hookFile) {
  return (readJson(...settingsRel).hooks?.[event] ?? [])
    .filter((e) => e.hooks?.some((h) => String(h.command).includes(hookFile)))
    .map((e) => new RegExp(`^(?:${e.matcher || ".*"})$`));
}

// The PreToolUse gates keyed on a PD server: server -> its prefix predicate + the dispatcher core.
const GATES = {
  // engines = where the unified server lists the group at all (godot_ tools: Godot projects only).
  "pd-godot-engineering": { isTool: isGodotMcpTool, core: "mcp-action-gate", engines: ["godot"] },
};

test("no shipped fragment composes a pd- server: the unified playdreams server is the only layout", () => {
  assert.deepEqual([...shippedPdServers().keys()], []);
});

test("every gated server is a PD server name (a rename cannot strand the table)", () => {
  const known = new Set(Object.values(RENAMED));
  for (const s of Object.keys(GATES)) assert.ok(known.has(s), `${s} is not a PD server name`);
});

test("each gate's prefix list and the dispatcher route every name of its server", () => {
  for (const [server, { isTool, core }] of Object.entries(GATES))
    for (const id of toolIds(server)) {
      assert.equal(isTool(id), true, `${core} does not recognise ${id}`);
      const routed = checksFor({ tool_name: id, tool_input: {} }).map((c) => c.name);
      assert.ok(routed.includes(core), `pretool-dispatch does not route ${id} to ${core}`);
    }
});

test("the PreToolUse matcher guarding each gated server matches every name it can carry", () => {
  const shipped = shippedPdServers();
  for (const server of Object.keys(GATES)) {
    // No fragment composes the pd- server any more (the legacy tool names are retired): its tools
    // arrive only under the unified server, as mcp__playdreams__<group prefix><tool>.
    const where = shipped.get(server);
    const ids = where ? toolIds(server) : [`mcp__${UNIFIED_SERVER}__${TOOL_RENAMED[server]}x`];
    const engines = where ? (where.includes("*") ? engineDirs() : where) : GATES[server].engines;
    for (const engine of engines) {
      const rel = settingsFor(engine);
      const res = matchers(rel, "PreToolUse", "pretool-dispatch.mjs");
      assert.ok(res.length > 0, `${rel.join("/")} has no pretool-dispatch matcher`);
      for (const id of ids)
        assert.ok(
          res.some((re) => re.test(id)),
          `${rel.join("/")}: no PreToolUse matcher fires for ${id}`,
        );
    }
  }
});

test("the matcher stays a list: built-in tools still match, a stranger MCP server does not", () => {
  const [re] = matchers([".claude", "settings.json"], "PreToolUse", "pretool-dispatch.mjs");
  for (const t of ["Write", "Edit", "Bash", "Task"]) assert.ok(re.test(t), t);
  assert.equal(re.test("mcp__context7__query-docs"), false);
});

test("every settings file logs every name of every PD server (log-mcp)", () => {
  const files = [[".claude", "settings.json"], ...engineDirs().map(settingsFor)];
  for (const rel of files) {
    const res = matchers(rel, "PostToolUse", "log-mcp.mjs");
    assert.ok(res.length > 0, `${rel.join("/")} has no log-mcp matcher`);
    for (const server of shippedPdServers().keys())
      for (const id of toolIds(server))
        assert.ok(
          res.some((re) => re.test(id)),
          `${rel.join("/")}: log-mcp misses ${id}`,
        );
  }
});

// Phase 4a: the unified playdreams server lists the Godot tools as godot_*; they must be gated
// from the moment they are listed — recognised, routed to mcp-action-gate and matched by the
// PreToolUse matcher of every settings file a Godot project runs on.
test("the unified godot_* tools are recognised, routed and matched like pd-godot-engineering", () => {
  const id = "mcp__playdreams__godot_create_scene";
  assert.equal(isGodotMcpTool(id), true);
  const routed = checksFor({ tool_name: id, tool_input: {} }).map((c) => c.name);
  assert.ok(routed.includes("mcp-action-gate"), `pretool-dispatch does not route ${id}`);
  const res = matchers(settingsFor("godot"), "PreToolUse", "pretool-dispatch.mjs");
  assert.ok(
    res.some((re) => re.test(id)),
    `${settingsFor("godot").join("/")}: no matcher for ${id}`,
  );
});

// The gate itself on the unified names: same base action, same fail-closed root check, same cores.
const CWD = process.platform === "win32" ? "C:\\repo" : "/repo";
const OUTSIDE = process.platform === "win32" ? "C:\\elsewhere\\game" : "/elsewhere/game";
const gate = (tool, input, scan = "matched") =>
  decide(
    { tool_name: `mcp__playdreams__godot_${tool}`, tool_input: input },
    {
      cwd: CWD,
      gameRoot: ".",
      gameDir: ".",
      getState: () => ({ engine: { engine: "godot" }, templateScan: { status: scan } }),
      fileExists: () => false,
    },
  );

test("mcp__playdreams__godot_create_scene outside the game dir is blocked", () => {
  assert.equal(baseAction("mcp__playdreams__godot_create_scene"), "create_scene");
  assert.equal(isGodotMcpTool("mcp__playdreams__art_list"), false);
  const d = gate("create_scene", { project_path: OUTSIDE, scene_path: "scenes/x.tscn" });
  assert.equal(d.block, true);
  assert.match(d.reason, /outside the game root/);
});

test("a unified godot write runs the Write-path cores; a unified read-only tool passes", () => {
  const pending = gate("create_scene", { project_path: ".", scene_path: "s/new.tscn" }, "pending");
  assert.equal(pending.block, true, "template-scan core did not run on the unified name");
  assert.equal(gate("get_project_index", { project_path: OUTSIDE }, "pending").block, false);
});
