// What a child agent receives at its start, through the REAL gates and builders at their largest
// allowed sizes: Codex takes 10,000 characters for one additionalContext and shows a child only
// a preview of anything longer.
import assert from "node:assert/strict";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  decide as contractGate,
  DEFAULT_INJECT_BUDGET,
} from "../../hooks/feature-contract-gate.mjs";
import { decide as briefGate } from "../../hooks/implementer-brief.mjs";
import { onSubagentStart, recordPending } from "../../hooks/memory-replay-start.mjs";
import { run as contractCli } from "../feature-contract.mjs";
import { gatherSources, REPLAY_CEILING } from "../memory-replay.mjs";
import { BRIEF_FILES, briefOpen, buildBrief, GODOT_DIGEST } from "./implementer-brief.mjs";
import { taskOf } from "./memory-select.mjs";
import { addConstraint } from "./owner-constraints.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const LIMIT = 10_000; // code.claude.com/docs/en/hooks
const NOW = "2026-12-24";
const REPO = fileURLToPath(new URL("../../..", import.meta.url));
const MEMORY_WORD = "Remembered";
const RENDER = "node .playdreams/scripts/feature-contract.mjs render <ID>";

function put(root, rel, text) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
}

// A project whose memory for engineering and civi fills the ceiling for a "door hinge" task (or holds one line).
function project({ injectBudget, bigMemory = true } = {}) {
  const root = makeTempDir("subagent-delivery-");
  for (const rel of [...Object.values(BRIEF_FILES), GODOT_DIGEST])
    cpSync(join(REPO, rel), join(root, rel), { recursive: true });
  const cfg = { engine: "godot", ...(injectBudget ? { featureContracts: { injectBudget } } : {}) };
  put(root, ".playdreams/config.json", JSON.stringify(cfg));
  const pad = "m".repeat(bigMemory ? 270 : 9);
  const records = Array.from(
    { length: bigMemory ? 12 : 1 },
    (_, i) => `## ${i + 1}. Door hinge ${i} — 2026-08-01\n\n${MEMORY_WORD} ${i} ${pad}\n`,
  );
  for (const rel of ["engineering/engineering-log.md", "civi/design-log.md"])
    put(root, `.playdreams/var/${rel}`, `# Log\n\n${records.join("\n")}`);
  if (bigMemory) put(root, "MEMORY.md", `# Game\n${`${"p".repeat(60)}\n`.repeat(40)}`);
  return root;
}

// A contract whose real render is exactly `size` characters.
function contract(root, id, size) {
  mkdirSync(join(root, "docs/features"), { recursive: true });
  const cli = (...args) => {
    const r = contractCli(args, { cwd: root });
    assert.equal(r.code, 0, r.err);
    return r.out.trimEnd();
  };
  const words = `${id} words`;
  const src = ["--date", "2026-10-01", "--source", "thread:a"];
  const prov = ["--provenance", "restated", "--note", "fixture"];
  cli("add", "--feature", id, "--quote", words, ...src, ...prov);
  cli("clause", "--feature", id, "--rule", "R1", "--expect", words);
  const file = join(root, `docs/features/${id}.contract.json`);
  const c = JSON.parse(readFileSync(file, "utf8"));
  c.rules[0].quote += "q".repeat(size - cli("render", id).length);
  writeFileSync(file, JSON.stringify(c, null, 2));
  assert.equal(cli("render", id).length, size);
}

// PreToolUse gates -> pending entry -> SubagentStart, as dispatch-tool-checks.mjs sequences them.
function deliver(root, prompt, type = "general-purpose") {
  const payload = {
    tool_name: "Agent",
    session_id: "s1",
    tool_use_id: "toolu_1",
    cwd: root,
    tool_input: { subagent_type: type, prompt },
  };
  const gates = [contractGate(payload, { root }), briefGate(payload, { root, env: {} })];
  for (const d of gates) assert.equal(d.block, false, d.reason);
  const context = gates.map((d) => d.subagentContext).filter(Boolean);
  recordPending(payload, { root, context });
  const d = onSubagentStart({ session_id: "s1", agent_type: type }, { root, today: NOW });
  const text = d.additionalContext;
  assert.ok(text.length <= LIMIT, `delivered ${text.length} characters`);
  return { text, agent: d.agent };
}

test("largest memory + brief + contract: memory shrinks to the room left and names what it dropped", () => {
  const root = project();
  contract(root, "F-A", 1500);
  const task = taskOf({ prompt: "door hinge" });
  const memory = gatherSources("engineering", { root, now: NOW, task }).block;
  const brief = buildBrief("implementer", { root });
  assert.ok(memory.length > REPLAY_CEILING * 0.8 && memory.length <= REPLAY_CEILING);
  assert.ok(memory.length + brief.length + 1500 > LIMIT, "the case is over the limit");
  const d = deliver(root, "ROLE: impl\nFEATURE: F-A\ndoor hinge\n");
  assert.ok(d.text.includes(brief), "the brief arrives whole");
  assert.match(d.text, /F-A words/);
  assert.ok(d.text.includes(MEMORY_WORD));
  assert.match(d.text, /Left out for length/);
  assert.equal(d.agent, "engineering");
});

test("no useful room beside a contract that fits: only the memory is left out, with its command", () => {
  const root = project();
  contract(root, "F-A", 3500);
  const d = deliver(root, "ROLE: impl\nFEATURE: F-A\ndoor hinge\n");
  assert.ok(d.text.includes(buildBrief("implementer", { root })));
  assert.match(d.text, /F-A words/);
  assert.ok(!d.text.includes(MEMORY_WORD));
  assert.match(d.text, /memory was left out/i);
  assert.match(d.text, /memory-replay\.mjs --agent engineering/);
  assert.equal(d.agent, null, "memory that was left out is never logged as delivered");
});

test("a contract at the full default budget gives way to the command that prints it", () => {
  const root = project();
  contract(root, "F-A", DEFAULT_INJECT_BUDGET);
  const d = deliver(root, "ROLE: impl\nFEATURE: F-A\n");
  assert.ok(d.text.includes(buildBrief("implementer", { root })));
  assert.doesNotMatch(d.text, /F-A words/);
  assert.match(d.text, /contract was left out/i);
  assert.ok(d.text.includes(RENDER));
  assert.equal(d.agent, null);
});

test("several features, and an injectBudget above the default, still fit", () => {
  const many = project();
  for (const id of ["F-A", "F-B", "F-C"]) contract(many, id, DEFAULT_INJECT_BUDGET);
  const raised = project({ injectBudget: 30_000 });
  contract(raised, "F-A", 30_000);
  for (const [root, prompt] of [
    [many, "ROLE: impl\nFEATURE: F-A\nFEATURE: F-B\nFEATURE: F-C\n"],
    [raised, "ROLE: impl\nFEATURE: F-A\n"],
    [raised, "FEATURE: F-A\n"],
  ]) {
    const { text } = deliver(root, prompt);
    assert.ok(text.includes(RENDER));
    if (prompt.includes("ROLE")) assert.ok(text.includes(buildBrief("implementer", { root })));
  }
});

test("a delivery that fits is whole: contract, brief, then memory, and nothing said to be missing", () => {
  const root = project({ bigMemory: false });
  contract(root, "F-A", 1000);
  const d = deliver(root, "ROLE: impl\nFEATURE: F-A\ndoor hinge\n");
  const at = ["F-A words", briefOpen("implementer"), MEMORY_WORD].map((s) => d.text.indexOf(s));
  assert.ok(at[0] > 0 && at[0] < at[1] && at[1] < at[2], `order ${at}`);
  assert.doesNotMatch(d.text, /left out/);
  assert.equal(d.agent, "engineering");
});

test("a persona whose memory does not fit keeps the owner's standing rules", () => {
  const root = project({ injectBudget: 9000 });
  for (const i of [0, 1])
    addConstraint(root, { role: "civi", rule: `Owner rule ${i} ${"r".repeat(560)}` });
  contract(root, "F-A", 8000);
  const d = deliver(root, "FEATURE: F-A\ndoor hinge\n", "civi");
  assert.match(d.text, /F-A words/);
  for (const i of [0, 1]) assert.ok(d.text.includes(`Owner rule ${i}`));
  assert.ok(!d.text.includes(MEMORY_WORD));
  assert.match(d.text, /memory was left out/i);
  assert.equal(d.agent, null);
});

test("forty features: their lifecycle notes give way too; the brief is still whole", () => {
  const root = project();
  const state = {
    lane: "production",
    stage: "implementation",
    feature: { id: "OTHER", status: "in-progress" },
  };
  put(root, ".playdreams/var/state/scope-state.json", JSON.stringify(state));
  const ids = Array.from({ length: 40 }, (_, i) => `F-${"X".repeat(50)}${i}`);
  contract(root, ids[0], 1000);
  const rel = (id) => join(root, `docs/features/${id}.contract.json`);
  const first = readFileSync(rel(ids[0]), "utf8");
  for (const id of ids.slice(1)) writeFileSync(rel(id), first.replaceAll(ids[0], id));
  const { text } = deliver(root, `ROLE: impl\n${ids.map((i) => `FEATURE: ${i}`).join("\n")}\n`);
  assert.ok(text.includes(buildBrief("implementer", { root })));
  assert.ok(text.includes(RENDER));
  assert.match(text, /notes were left out/i);
});
