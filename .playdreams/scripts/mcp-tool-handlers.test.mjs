// @policy-test
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { repoRoot } from "./paths.mjs";

// A bundled MCP tool is a PROMISE: "ask me this and you get an answer". A tool whose
// handler reads a store nothing ever writes keeps the promise's shape and breaks its
// substance — `search_session_history` BM25-searched `.playdreams/bmad/session-history.jsonl`,
// whose only writer had zero callers, so every query answered "No matching session
// history found". These tests are the structural version of "don't ship that again".

const ROOT = repoRoot(import.meta.url);
const GGE = ".playdreams/mcp-servers/godot-game-engineering";
const read = (p) => readFileSync(join(ROOT, p), "utf8");

// Tool entries are object literals in a top-level array, so the name key sits at
// exactly one indent level. Matching on that (rather than any `name:`) keeps nested
// inputSchema properties out of the list.
const toolNames = (src) => [...src.matchAll(/^ {4}name: "([a-z_]+)"/gm)].map((m) => m[1]);

test("every advertised godot-game-engineering tool has a handler case", () => {
  const declared = [
    ...toolNames(read(`${GGE}/tools.ts`)),
    ...toolNames(read(`${GGE}/action-tools.ts`)),
  ];
  assert.ok(declared.length > 20, `expected the full tool surface, got ${declared.length}`);
  const dispatch = read(`${GGE}/dispatch.ts`) + read(`${GGE}/dispatch-knowledge.ts`);
  const orphans = declared.filter((n) => !dispatch.includes(`case "${n}"`));
  assert.deepEqual(orphans, [], "advertised tools with no handler");
});

// The withdrawal is only real if it reaches the AGENTS: a tool named in a persona's
// allowlist is a tool an agent will try. Generated `.claude/agents/*.md` are included
// because that projection is what Claude Code actually reads.
test("the withdrawn session-history tool is absent from every shipped surface", () => {
  const files = [
    `${GGE}/tools.ts`,
    `${GGE}/dispatch.ts`,
    `${GGE}/dispatch-knowledge.ts`,
    ".playdreams/personas/civi/agent.md",
    ".playdreams/personas/jen/agent.md",
    ".playdreams/agent-extensions/mcp-quick-reference.md",
    ".playdreams/hooks/log-mcp.mjs",
    ...readdirSync(join(ROOT, ".claude/agents"))
      .filter((f) => f.endsWith(".md"))
      .map((f) => `.claude/agents/${f}`),
  ];
  const offenders = files.filter((f) => read(f).includes("search_session_history"));
  assert.deepEqual(offenders, [], "files still naming the withdrawn tool");
});

test("the unreachable session-notes dependency tree is gone", () => {
  const deps = readdirSync(join(ROOT, `${GGE}/_deps`));
  assert.ok(!deps.includes("session-notes"), `_deps still carries session-notes: ${deps}`);
});
