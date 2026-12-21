import assert from "node:assert/strict";
import { test } from "node:test";
import {
  canonicalServer,
  classOfEvent,
  expectsVerdict,
  filterClass,
  mcpClass,
  VERDICT_SERVERS,
  verdictCoverage,
} from "./mcp-classes.mjs";
import { renderCentral, reportMcp } from "./telemetry-report.mjs";

test("the rules table: browser, Desktop connectors and the Figma plugin are tooling", () => {
  assert.equal(mcpClass("claude-in-chrome", "navigate"), "tooling");
  assert.equal(mcpClass("Claude_Browser", "click"), "tooling");
  assert.equal(mcpClass("remote-devices", "Claude_Browser__click"), "tooling");
  assert.equal(mcpClass("ccd_session", "x"), "tooling");
  assert.equal(mcpClass("plugin_figma_figma", "get_code"), "tooling");
  for (const s of ["pd-asset-bank", "pd-godot-engineering", "pd-game-design-knowledge", "unity"])
    assert.equal(mcpClass(s, "t"), "game", s);
  // a stored tag wins; an untagged legacy row falls back to the rules
  assert.equal(classOfEvent({ server: "claude-in-chrome", class: "game" }), "game");
  assert.equal(classOfEvent({ server: "claude-in-chrome" }), "tooling");
});

test("verdict servers: design KB, engineering, asset bank, code templates (`_` folded to `-`)", () => {
  assert.deepEqual(VERDICT_SERVERS, [
    "pd-game-design-knowledge",
    "pd-godot-engineering",
    "pd-asset-bank",
    "pd-code-templates",
  ]);
  assert.ok(expectsVerdict("game_design_knowledge"));
  assert.ok(expectsVerdict("templates"));
  assert.ok(expectsVerdict("pd_code_templates"));
  assert.ok(!expectsVerdict("context7"));
  assert.ok(!expectsVerdict("claude-in-chrome"));
});

test("verdictCoverage counts calls vs verdicts per expected server; no calls is null, not 0%", () => {
  const ev = [
    { kind: "mcp", server: "asset-bank", tool: "search_assets", ok: true },
    { kind: "mcp", server: "pd-asset-bank", tool: "search_assets", ok: true },
    { kind: "mcp", server: "pd_asset_bank", tool: "search_assets", match: "direct" },
    { kind: "mcp", server: "context7", tool: "q", ok: true },
    { kind: "mcp", server: "context7", tool: "q", match: "none" },
  ];
  const cov = Object.fromEntries(verdictCoverage(ev).map((r) => [r.server, r]));
  assert.deepEqual(cov["pd-asset-bank"], {
    server: "pd-asset-bank",
    calls: 2,
    verdicts: 1,
    coverage: 0.5,
  });
  assert.equal(cov["pd-code-templates"].coverage, null);
  assert.equal(cov.context7, undefined, "a server that owes no verdict is not counted");
});

test("--mcp defaults to game, shows coverage per expected server; --class widens it", () => {
  const ev = [
    { kind: "mcp", ctx: {}, server: "claude-in-chrome", tool: "navigate", ok: true },
    { kind: "mcp", ctx: {}, server: "asset-bank", tool: "search_assets", ok: true },
    { kind: "mcp", ctx: {}, server: "asset-bank", tool: "search_assets", match: "none" },
    { kind: "gate", ctx: {} },
  ];
  const out = reportMcp(ev, "");
  assert.doesNotMatch(out, /claude-in-chrome/);
  assert.match(out, /verdict coverage/);
  assert.match(out, /pd-asset-bank\s+1\s+1\s+100%/);
  assert.match(out, /pd-code-templates\s+0\s+0\s+- \(no calls\)/);
  assert.match(reportMcp(ev, "", "tooling"), /claude-in-chrome/);
  assert.equal(filterClass(ev, "all").length, 4);
  assert.equal(filterClass(ev, "game").length, 3, "non-mcp events pass through");
});

test("central MCP usage defaults to game; legacy untagged rows are classed by the rules", () => {
  const r = {
    mcp: [
      { engine: "godot", server: "claude-in-chrome", class: null, calls: 900, err: 1 },
      { engine: "godot", server: "asset-bank", class: "game", calls: 12, err: 0 },
    ],
  };
  const out = renderCentral(r);
  assert.match(out, /MCP usage \(game\)/);
  assert.doesNotMatch(out, /claude-in-chrome/);
  assert.match(out, /among 12 MCP calls/);
  assert.match(renderCentral(r, "all"), /claude-in-chrome/);
});

test("every old name, in both spellings, canonicalizes to its new name", () => {
  const cases = {
    "game-design-knowledge": "pd-game-design-knowledge",
    "pd-gdk": "pd-game-design-knowledge",
    "asset-bank": "pd-asset-bank",
    templates: "pd-code-templates",
    "godot-game-engineering": "pd-godot-engineering",
  };
  for (const [from, to] of Object.entries(cases)) {
    assert.equal(canonicalServer(from), to, from);
    assert.equal(canonicalServer(from.replaceAll("-", "_")), to, from);
    assert.equal(canonicalServer(to), to, to);
  }
});

test("old and new names count as one server", () => {
  const rows = verdictCoverage([
    { kind: "mcp", server: "game-design-knowledge", tool: "search_genres", ok: true },
    { kind: "mcp", server: "pd-gdk", tool: "search_genres", ok: true },
    { kind: "mcp", server: "pd-game-design-knowledge", tool: "search_genres", match: "direct" },
  ]);
  const row = rows.find((r) => r.server === "pd-game-design-knowledge");
  assert.deepEqual(row, {
    server: "pd-game-design-knowledge",
    calls: 2,
    verdicts: 1,
    coverage: 0.5,
  });
  assert.ok(!rows.some((r) => r.server === "game-design-knowledge" || r.server === "pd-gdk"));
});
