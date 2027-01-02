// What the skills promise of the checks in a Godot project on Codex: the feature starts with its first
// child agent, repairs are counted, a claimed track holds, and lessons are kept at the end of a turn.
// Recorded events through the translator and the real checks. No Codex, no engine, no model.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { addEntry, readMemory } from "../scripts/lib/agent-memory.mjs";
import { addClause, addRule } from "../scripts/lib/feature-contract-core.mjs";
import { writeContract } from "../scripts/lib/feature-contract-store.mjs";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { ACTIVE_TRACK, SCOPE_STATE } from "../scripts/paths.mjs";
import { handle } from "./codex-hook.mjs";

const { events } = JSON.parse(
  readFileSync(
    new URL("../scripts/__fixtures__/codex-events/events.json", import.meta.url),
    "utf8",
  ),
);
const event = (kind, tool = "") =>
  events.find((e) => e.hook_event_name === kind && String(e.tool_name ?? "").endsWith(tool));

function game(feature = null) {
  const root = makeTempDir("codex-flow-");
  const w = (rel, body) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), typeof body === "string" ? body : JSON.stringify(body));
  };
  w(".playdreams/config.json", { engine: "godot", gameDir: ".", host: "codex" });
  w("project.godot", 'config_version=5\n\n[application]\n\nconfig/name="Made up"\n');
  w(SCOPE_STATE, {
    lane: "production",
    stage: "implementation",
    engine: { engine: "godot", engineGate: "resolved" },
    templateScan: "none",
    feature,
  });
  const quote = "The jump feels light.";
  writeContract(root, "F1", (c) => addRule(c, { quote, date: "2026-12-01", source: "chat-1" }));
  writeContract(root, "F1", (c) => addClause(c, { rule: "R1", expect: "a short fall" }));
  const scope = () => JSON.parse(readFileSync(join(root, SCOPE_STATE), "utf8"));
  return { root, w, scope };
}
let n = 0;
const spawnChild = (root, message) => {
  const e = event("PreToolUse", "spawn_agent");
  const tool_input = { task_name: "build it", message };
  return handle({ ...e, cwd: root, tool_use_id: `call_${++n}`, tool_input }, { root });
};
const patch = (root, rel) => {
  const command = `*** Begin Patch\n*** Add File: ${rel}\n+made up\n*** End Patch`;
  return handle(
    { ...event("PreToolUse", "apply_patch"), cwd: root, tool_input: { command } },
    { root },
  );
};

const IMPL = "ROLE: impl\nFEATURE: F1\nBuild the jump.";

test("the first child agent for a feature starts it, and one that names no feature is refused", async () => {
  const { root, scope } = game();
  assert.deepEqual(await spawnChild(root, IMPL), {});
  assert.deepEqual([scope().feature.id, scope().feature.status], ["F1", "built"]);
  assert.match((await spawnChild(root, "ROLE: impl\nBuild more.")).deny, /FEATURE: F1/);
});

test("a repair after the accepted feature spends one attempt; after the last one it is refused", async () => {
  const { root, scope } = game({
    id: "F1",
    status: "reviewed",
    startedAt: "2020-01-01T00:00:00.000Z",
  });
  const accept = () => {
    const state = scope();
    state.feature.status = "reviewed";
    writeFileSync(join(root, SCOPE_STATE), JSON.stringify(state));
  };
  const answers = [];
  for (let i = 0; i < 4; i++) {
    accept();
    answers.push(await spawnChild(root, IMPL));
  }
  assert.deepEqual(
    answers.map((a) => Boolean(a.deny)),
    [false, false, false, true],
    JSON.stringify(answers),
  );
  assert.match(answers[3].deny, /feature-dispatch/);
});

test("a claimed track keeps this session inside its own files", async () => {
  const { root, w } = game();
  assert.equal((await patch(root, "scripts/a.txt")).deny, undefined);
  w(ACTIVE_TRACK, { track: "jen" });
  const no = await patch(root, "scripts/b.txt");
  assert.match(String(no.deny), /ownership/i);
  assert.equal((await patch(root, "assets/c.txt")).deny, undefined);
});

test("a marked line reaches the memory at the end of a turn, and at the end of a child agent", async () => {
  for (const kind of ["Stop", "SubagentStop"]) {
    const { root } = game();
    const rule = "A jump starts its fall before the peak of the arc.";
    const proof = { type: "gate", ref: "gate:B_gdd" };
    const { id } = addEntry(root, { role: "civi", kind: "decision", rule, proof });
    const last_assistant_message = `Done.\n\nwrong: ${id} the later fall tested better`;
    const said = await handle({ ...event(kind), cwd: root, last_assistant_message }, { root });
    assert.equal(said.text?.includes('"block"') ?? false, false, said.text);
    assert.notEqual(readMemory(root, "civi")[0].status, "active", `${kind}: nothing was kept`);
  }
});

test("a child agent gets the memory of the role file its text names", async () => {
  const { root } = game();
  const spawned = event("PreToolUse", "spawn_agent");
  const message = "First read `.agents/skills/jen/role.md`. Then redraw the win popup.";
  const tool_input = { task_name: "redraw_popup", message };
  const at = { cwd: root, session_id: "s1" };
  assert.equal((await handle({ ...spawned, ...at, tool_input }, { root })).deny, undefined);
  const { text } = await handle({ ...event("SubagentStart"), ...at }, { root });
  assert.match(
    JSON.parse(text).hookSpecificOutput.additionalContext,
    /AGENT MEMORY[\s\S]*--role jen/,
  );
});
