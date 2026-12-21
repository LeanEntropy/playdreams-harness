// @policy-test
// The projected agents' `tools:` lists (.claude/agents/*.md, what Claude Code reads) stay clean:
// no entry repeats; no two entries differ only by `-`/`_` in the server segment (Claude Code keeps a
// server name as its .mcp.json key, so the other spelling is a dead id); and no legacy tool spelling
// (LEGACY_FAMILY: `mcp__pd-…`/`mcp__pd_…` and every `game…design…knowledge` separator form) sits
// in any agent: the alias window closed in M3.2, so this holds unconditionally.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { LEGACY_FAMILY } from "./no-legacy-pd-tool-names.test.mjs";
import { HARNESS_ROOT } from "./paths.mjs";

const AGENTS = ".claude/agents";

/** The `tools:` entries of an agent file's frontmatter. */
export function agentTools(text) {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const line = fm && /^tools:\s*(.*)$/m.exec(fm[1]);
  return line
    ? line[1]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
}

/** Problems in one agent's tool list; [] when clean. */
export function toolListProblems(rel, tools) {
  const out = [];
  const seen = new Set();
  for (const t of tools) {
    if (seen.has(t)) out.push(`${rel}: duplicate tools entry ${t}`);
    seen.add(t);
  }
  const forms = new Map();
  for (const t of seen) {
    const m = /^mcp__(.+?)__(.*)$/.exec(t);
    if (!m) continue;
    const key = `${m[1].replaceAll("-", "_")}__${m[2]}`;
    if (!forms.has(key)) forms.set(key, []);
    forms.get(key).push(m[1]);
  }
  for (const [key, servers] of forms)
    if (servers.length > 1)
      out.push(`${rel}: ${servers.join(" / ")} spell one id (${key}); keep the .mcp.json key`);
  const legacy = [...seen].filter((t) => LEGACY_FAMILY.test(t));
  if (legacy.length)
    out.push(`${rel}: legacy tool ids (alias window closed): ${legacy.join(", ")}`);
  return out;
}

test("the real projected agents pass", () => {
  const files = readdirSync(join(HARNESS_ROOT, AGENTS)).filter((f) => f.endsWith(".md"));
  assert.ok(files.length > 0, "no projected agents");
  const problems = files.flatMap((f) => {
    const rel = `${AGENTS}/${f}`;
    return toolListProblems(rel, agentTools(readFileSync(join(HARNESS_ROOT, rel), "utf8")));
  });
  assert.deepEqual(problems, []);
});

const REL = ".claude/agents/civi.md";

test("a duplicate entry fails, naming it", () => {
  const p = toolListProblems(REL, [
    "Read",
    "mcp__playdreams__pd_status",
    "mcp__playdreams__pd_status",
  ]);
  assert.equal(p.length, 1);
  assert.match(p[0], /duplicate tools entry mcp__playdreams__pd_status/);
});

test("a -/_ pair, a mixed or a third spelling of one id fails", () => {
  const pair = ["mcp__framelink-figma__get_figma_data", "mcp__framelink_figma__get_figma_data"];
  assert.equal(toolListProblems(REL, pair).length, 1);
  const mixed = ["mcp__a-b_c__x", "mcp__a_b_c__x"];
  assert.equal(toolListProblems(REL, mixed).length, 1);
  const three = ["mcp__a-b-c__x", "mcp__a_b_c__x", "mcp__a-b_c__x"];
  assert.equal(toolListProblems(REL, three).length, 1);
});

const LEGACY_FORMS = [
  "mcp__game-design-knowledge__*",
  "mcp__game_design_knowledge__*",
  "mcp__game-design_knowledge__*",
  "mcp__game_design-knowledge__*",
  "mcp__pd-asset-bank__*",
  "mcp__pd_asset_bank__*",
];

for (const t of LEGACY_FORMS) {
  test(`${t} fails in any agent`, () => {
    assert.ok(LEGACY_FAMILY.test(t), `LEGACY_FAMILY misses ${t}`);
    const at = toolListProblems(REL, [t]);
    assert.equal(at.length, 1);
    assert.match(at[0], /alias window closed/);
  });
}

test("unified ids are not legacy", () => {
  assert.equal(LEGACY_FAMILY.test("mcp__playdreams__gdk_get_taxonomy"), false);
  assert.equal(LEGACY_FAMILY.test("mcp__plugin_figma_figma__x"), false);
});
