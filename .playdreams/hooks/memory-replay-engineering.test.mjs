// Engineering replay (1.12): a `ROLE: impl|architect` whole line gives an implementer, reviewer or
// architect dispatch the engineering log plus approved engineering records for the project's engine
// only; personas are unchanged; no role line means no block and never a deny.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fingerprintOf } from "../scripts/lib/field-knowledge-record.mjs";
import { indexText, STORE_INDEX } from "../scripts/lib/field-knowledge-store.mjs";
import { taskOf } from "../scripts/lib/memory-select.mjs";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { gatherSources } from "../scripts/memory-replay.mjs";
import { ENGINEERING_LOG } from "../scripts/paths.mjs";
import { decide, replayAgentFor } from "./memory-replay-gate.mjs";
import { onSubagentStart, recordPending } from "./memory-replay-start.mjs";

const NOW = "2026-10-26";
const rec = (id, engine) => {
  const r = {
    id,
    agent: "engineering",
    scope: "universal",
    genre: null,
    engine,
    kind: "method",
    claim: `Record ${id} holds on every ${engine} project that pools its projectiles.`,
    applyWhen: { stages: [], tags: [] },
    evidence: [{ type: "lesson", ref: "docs/x.md", hash: "abcdef1", outcome: "shipped" }],
    status: "approved",
    approvedBy: "owner",
    approvedVia: "kb-review:harness-dev/knowledge/reviews/2026-10-26-seed.kbids#L4",
    rev: 1,
    history: [],
    supersedes: null,
  };
  return { ...r, fingerprint: fingerprintOf(r) };
};

function root() {
  const r = makeTempDir("replay-engineering-");
  const put = (rel, text) => {
    mkdirSync(dirname(join(r, rel)), { recursive: true });
    writeFileSync(join(r, rel), text);
  };
  put(".playdreams/config.json", JSON.stringify({ engine: "godot" }));
  put(".playdreams/var/state/scope-state.json", JSON.stringify({ stage: "implementation" }));
  put(
    ENGINEERING_LOG,
    "# Engineering Log\n\n## Pooling and node references\n\n> Cache node references once.\n",
  );
  const files = {
    ".playdreams/knowledge/engineering/universal/all.jsonl": `${[rec("fk-eng-godot", "godot"), rec("fk-eng-unity", "unity")].map((x) => JSON.stringify(x)).join("\n")}\n`,
  };
  for (const [rel, text] of Object.entries(files)) put(rel, text);
  put(STORE_INDEX, indexText(files));
  return r;
}
const task = (subagent_type, prompt) => ({
  tool_name: "Task",
  tool_input: { subagent_type, prompt },
});

test("each engineering dispatch shape gets the engineering block, godot records only", () => {
  const r = root();
  for (const prompt of [
    "Pool the node references.\nROLE: impl\nwrapper bullets…", // implementer
    "Review the node pooling.\nBRIEF: reviewer\nAUTHORED-BY: opus\nROLE: impl", // reviewer
    "ROLE: architect\nDesign node pooling.", // GDS architect
    "Pool the node references.", // pd-implementer, known by its type
  ]) {
    const type = prompt.includes("ROLE:") ? "general-purpose" : "pd-implementer";
    const t = task(type, prompt);
    // The dispatch input is never rewritten; the block reaches the subagent at SubagentStart.
    assert.deepEqual(decide(t, { root: r, now: NOW }), { block: false }, prompt);
    recordPending({ ...t, session_id: "s-eng" }, { root: r });
    const p = onSubagentStart(
      { session_id: "s-eng", agent_type: type },
      { root: r, today: NOW },
    ).additionalContext;
    assert.ok(p, prompt);
    assert.ok(p.includes("Cache node references once."), "engineering log replayed");
    assert.ok(p.includes("fk-eng-godot"), "godot record replayed");
    assert.ok(!p.includes("fk-eng-unity"), "a unity record never reaches a godot project");
    // The same block pasted into the prompt (the CLI / Codex path) is authentic and passes.
    const own = gatherSources("engineering", { root: r, task: taskOf({ prompt }), showTask: true });
    const pasted = task(type, `${prompt}\n\n${own.block}`);
    assert.equal(decide(pasted, { root: r, now: NOW }).block, false);
  }
});

test("no role line, a fenced or mid-sentence one: no block, never a deny; personas unchanged", () => {
  const r = root();
  for (const prompt of [
    "Just implement it.",
    "```\nROLE: impl\n```",
    "Use `ROLE: impl` in dispatches.",
  ])
    assert.deepEqual(decide(task("general-purpose", prompt), { root: r, now: NOW }), {
      block: false,
    });
  assert.equal(replayAgentFor({ subagent_type: "jen", prompt: "ROLE: impl" }), "jen");
  assert.equal(
    replayAgentFor({ subagent_type: "general-purpose", prompt: "x\nROLE: architect\n" }),
    "engineering",
  );
});
