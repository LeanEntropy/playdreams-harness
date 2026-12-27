// @policy-test
// Naming the record functions is not calling them: a note, a search, a commit message or the tests of
// jen-verdict pass. A document that agents load by themselves does not. Judged, never run.
import assert from "node:assert/strict";
import { test } from "node:test";
import { FIX_ALLOWED, RECORD_VIOLATIONS } from "../scripts/lib/guard-fix-testkit.mjs";
import { guardProject, judge } from "../scripts/lib/guard-table-testkit.mjs";

const cwd = guardProject();
const NOTE = "Records are written by writeVerifyRecord, never by hand.";
const save = (file, tool = "Write") =>
  judge(
    cwd,
    tool === "Write"
      ? { file_path: file, content: NOTE }
      : { file_path: file, old_string: "x", new_string: NOTE },
    tool,
  );

const LOADED = [
  "CLAUDE.md",
  "claude.md",
  "CLAUDE.local.md",
  "docs/CLAUDE.md",
  "AGENTS.md",
  "GEMINI.md",
  "MEMORY.md",
  "skills/x/SKILL.md",
  "skills/x/reference.md",
  "agents/dev.md",
  "commands/ship.md",
  "contexts/art.md",
  "personas/jen/agent.md",
  "agent-extensions/_x.md",
  "engines/godot/agent-extensions/_x.md",
  "rules/a.md",
  ".claude/skills/x/notes.md",
  ".claude/agents/a.markdown",
  ".playdreams/agent-extensions/_x.md",
  ".playdreams/harness-doctrine.md",
  ".playdreams/procedures/a.md",
  ".github/copilot-instructions.md",
  ".cursor/rules/a.md",
  "../other/.claude/agents/x.md",
  "docs/../.claude/agents/x.md",
  ".claude\\agents\\x.md",
];

test("a note may name them", () => {
  for (const file of [
    "docs/notes.md",
    "notes.md",
    "docs/plans/a.markdown",
    "harness-dev/plans/a.md",
  ])
    for (const tool of ["Write", "Edit"]) {
      const r = save(file, tool);
      assert.equal(r.block, false, `${file}: ${r.message}`);
    }
});

test("a document that agents load, and any code, may not", () => {
  for (const file of [...LOADED, "tools/a.mjs", "a.md.mjs", "a.sh", "docs/a.txt", "notes.md/a.js"])
    for (const tool of ["Write", "Edit"])
      assert.equal(save(file, tool).block, true, `${tool} ${file}`);
  for (const file of LOADED.filter((f) => !f.includes("\\")))
    for (const c of [`cat > ${file} <<'EOF'\n${NOTE}\nEOF`, `tee ${file} <<'EOF'\n${NOTE}\nEOF`])
      assert.equal(judge(cwd, c).block, true, c);
});

test("Jen's verdict is still hers alone, under any spelling beside its tests", () => {
  const run = (command, agent_type) => judge(cwd, { command, agent_type }, "Bash");
  for (const c of [
    "node jen-verdict* --pass",
    "node .playdreams/scripts/jen-verdict* --pass",
    "node .playdreams/scripts/jen-verdict.mjs --pass # jen-verdict.test.mjs",
    "node --test jen-verdict.test.mjs jen-verdict.mjs --pass",
    "node jen-verdict.test.mjs; node jen-verdict.mjs --pass",
    "node jen-verdict.test.mjs/../jen-verdict.mjs --pass",
  ])
    assert.equal(run(c).block, true, c);
});

test("a search, a commit message and a check pass; the same name beside something that runs does not", () => {
  for (const [c, tool] of FIX_ALLOWED) assert.equal(judge(cwd, c, tool).block, false, c);
  for (const [gate, c, tool] of RECORD_VIOLATIONS) assert.equal(judge(cwd, c, tool).gate, gate, c);
});

test("a refused file opens with the user's own step too", () => {
  for (const [file, content] of [
    [".playdreams/var/state/feature-verify.json", "{}"],
    [".playdreams/var/state/release-verify.json", "{}"],
    [".playdreams/var/knowledge/outbox.jsonl", "{}"],
    ["tools/a.mjs", NOTE],
    ["tools/a.sh", "node .playdreams/scripts/newer-pack-allow.mjs record-unverified"],
  ]) {
    const [line, agent] = judge(cwd, { file_path: file, content }, "Write").message.split("\n");
    assert.match(line, /^BLOCKED \(art-record-guard\).*\buser\b.*!` prefix.*editor/, file);
    assert.match(agent, /^Agent: /, file);
  }
  const outbox = judge(cwd, "echo '{}' >> .playdreams/var/knowledge/outbox.jsonl");
  assert.match(outbox.message, /^BLOCKED \(art-record-guard\).*\buser\b.*!` prefix/);
});
