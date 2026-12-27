import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  classifyGameCodePath,
  classifyKnowledgePath,
  KNOWLEDGE_KINDS,
  KNOWLEDGE_RULES,
  knowledgeInventory,
} from "./knowledge-paths.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const kindOf = (p, root) => classifyKnowledgePath(p, root)?.kind ?? null;

test("the rule table is DATA — every rule declares a kind from the fixed vocabulary", () => {
  assert.ok(KNOWLEDGE_RULES.length > 0);
  for (const r of KNOWLEDGE_RULES) {
    assert.ok(KNOWLEDGE_KINDS.includes(r.kind), `unknown kind "${r.kind}"`);
    assert.ok(r.exact || r.dir, "a rule must anchor on an exact path or a directory");
  }
});

test("agent extensions classify as `extension`, harness-wide and per-engine", () => {
  assert.equal(kindOf(".playdreams/agent-extensions/_telemetry.md"), "extension");
  assert.equal(kindOf(".playdreams/engines/godot/agent-extensions/_gut-testing.md"), "extension");
  assert.equal(kindOf(".playdreams/engines/web/agent-extensions/nested/_deep.md"), "extension");
  // Not a .md, and not under an agent-extensions dir => not knowledge.
  assert.equal(kindOf(".playdreams/agent-extensions/notes.txt"), null);
  assert.equal(kindOf(".playdreams/engines/godot/mcp.json"), null);
});

test("skills, contexts and personas classify from BOTH the canonical and generated trees", () => {
  assert.equal(kindOf(".playdreams/skills/boot-smoke/SKILL.md"), "skill");
  assert.equal(kindOf(".claude/skills/boot-smoke/SKILL.md"), "skill");
  assert.equal(kindOf(".playdreams/contexts/godot.md"), "context");
  assert.equal(kindOf(".claude/contexts/godot.md"), "context");
  assert.equal(kindOf(".playdreams/personas/jen/ART_ETHOS.md"), "persona");
  assert.equal(kindOf(".claude/agents/jen.md"), "persona");
});

test("the doctrine files and the two indexes classify", () => {
  assert.equal(kindOf("CLAUDE.md"), "doctrine");
  assert.equal(kindOf(".playdreams/harness-doctrine.md"), "doctrine");
  // The two indexes live IN agent-extensions/, so they classify with the rest of it.
  assert.equal(kindOf(".playdreams/agent-extensions/mcp-quick-reference.md"), "extension");
  assert.equal(kindOf(".playdreams/agent-extensions/scripts-index.md"), "extension");
  assert.equal(kindOf("docs/GDD.md"), "doc");
  assert.equal(kindOf("docs/features/board.md"), "doc");
});

test("memory classifies; game code and harness code do not", () => {
  assert.equal(kindOf("MEMORY.md"), "memory");
  assert.equal(kindOf(".playdreams/var/memory/2026-09-02.md"), "memory");
  assert.equal(kindOf(".playdreams/scripts/telemetry.mjs"), null);
  assert.equal(kindOf(".playdreams/hooks/log-mcp.mjs"), null);
  assert.equal(kindOf("Game/scripts/board.gd"), null);
  assert.equal(kindOf("README.md"), null);
});

test("separators are normalized and an absolute path is classified relative to the root", () => {
  assert.equal(kindOf(".playdreams\\agent-extensions\\_telemetry.md"), "extension");
  const drive = process.platform === "win32" ? "C:" : ""; // a drive path is absolute only there
  const root = `${drive}/projects/game`;
  const hit = classifyKnowledgePath(`${drive}\\projects\\game\\docs\\GDD.md`, root);
  assert.deepEqual(hit, { kind: "doc", rel: "docs/GDD.md" });
  // A path OUTSIDE the root is not classified against it.
  assert.equal(classifyKnowledgePath(`${drive}/elsewhere/docs/GDD.md`, root), null);
});

test("a leading ./ and a repeated separator do not defeat the match", () => {
  assert.equal(kindOf("./docs/GDD.md"), "doc");
  assert.equal(kindOf(".playdreams//agent-extensions//_telemetry.md"), "extension");
});

test("the inventory lists every knowledge file ON DISK, relative and normalized", () => {
  const root = makeTempDir("knowledge-inv-");
  const put = (rel, body = "x") => {
    const abs = join(root, rel);
    mkdirSync(join(abs, ".."), { recursive: true });
    writeFileSync(abs, body);
  };
  put("CLAUDE.md");
  put(".playdreams/agent-extensions/_telemetry.md");
  put(".playdreams/agent-extensions/_dead.md");
  put(".playdreams/engines/godot/agent-extensions/_gut-testing.md");
  put(".playdreams/skills/boot-smoke/SKILL.md");
  put(".playdreams/scripts/telemetry.mjs"); // code — never inventoried
  put("docs/GDD.md");

  const inv = knowledgeInventory(root);
  const rels = inv.map((e) => e.rel).sort();
  assert.deepEqual(rels, [
    ".playdreams/agent-extensions/_dead.md",
    ".playdreams/agent-extensions/_telemetry.md",
    ".playdreams/engines/godot/agent-extensions/_gut-testing.md",
    ".playdreams/skills/boot-smoke/SKILL.md",
    "CLAUDE.md",
    "docs/GDD.md",
  ]);
  assert.equal(inv.find((e) => e.rel === "CLAUDE.md").kind, "doctrine");
  assert.equal(inv.find((e) => e.rel === ".playdreams/skills/boot-smoke/SKILL.md").kind, "skill");
});

test("the inventory of a tree with no knowledge files is empty, not an error", () => {
  assert.deepEqual(knowledgeInventory(makeTempDir("knowledge-empty-")), []);
});

test("game code is classified apart from knowledge, and the harness's own trees are not game code", () => {
  assert.deepEqual(classifyGameCodePath("Game/scripts/player.gd"), {
    rel: "Game/scripts/player.gd",
  });
  assert.deepEqual(classifyGameCodePath("prototypes/kite/src/main.ts"), {
    rel: "prototypes/kite/src/main.ts",
  });
  for (const p of [
    ".playdreams/scripts/telemetry.mjs", // harness code
    ".playdreams/scripts/paths.ts", // harness tree, right extension
    ".claude/agents/civi.md",
    "node_modules/x/y.ts",
    "Game/scripts/player.test.ts", // a test is not the system it tests
    "docs/GDD.md",
  ])
    assert.equal(classifyGameCodePath(p), null, p);
  // Absolute paths resolve against the root, exactly like the knowledge classifier.
  assert.deepEqual(classifyGameCodePath("/repo/Game/x.gd", "/repo"), { rel: "Game/x.gd" });
  assert.equal(classifyGameCodePath("/elsewhere/Game/x.gd", "/repo"), null);
});
