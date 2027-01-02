// Insights A12(a): an OWNERSHIP-GRANT sent to a RUNNING agent via SendMessage was ignored — grants
// were recorded only from the PreToolUse(Task|Agent) prompt. The SendMessage payload carries
// tool_input.to (an agent name, or its raw id) and the message; the runtime's sidecar
// <session>/subagents/agent-<id>.meta.json carries that agent's `name`, and every later tool call of
// the agent carries agent_id. So `to` resolves to the agent id, and the grant is keyed by it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir, spawnEnvForTests } from "../scripts/lib/test-tmp.mjs";

const HOOKS = dirname(fileURLToPath(import.meta.url));
const STORE = ".playdreams/var/state/ownership-grants";

function rig() {
  const root = makeTempDir("a12-msg-");
  mkdirSync(join(root, ".playdreams/var/state"), { recursive: true });
  writeFileSync(
    join(root, ".playdreams/var/state/active-track.json"),
    '{"track":"orchestrator"}\n',
  );
  const transcript = join(root, "tx", "sess1.jsonl");
  const subs = join(root, "tx", "sess1", "subagents");
  mkdirSync(subs, { recursive: true });
  writeFileSync(transcript, "");
  const env = { ...spawnEnvForTests(), HARNESS_PROJECT_DIR: root };
  const run = (hook, payload) =>
    execFileSync(process.execPath, [join(HOOKS, hook)], {
      windowsHide: true,
      cwd: root,
      env,
      input: JSON.stringify(payload),
    }).toString();
  const denied = (out) => (out.trim() ? JSON.parse(out).hookSpecificOutput : null);
  const ids = { session_id: "sess1", transcript_path: transcript };
  const spawn = (agent, meta) =>
    writeFileSync(join(subs, `agent-${agent}.meta.json`), JSON.stringify(meta));
  const send = (to, message, extra = {}) =>
    denied(
      run("pretool-dispatch.mjs", {
        tool_name: "SendMessage",
        tool_use_id: "toolu_M",
        ...ids,
        tool_input: { to, message },
        ...extra,
      }),
    );
  const write = (agent, file_path) =>
    denied(
      run("pretool-dispatch.mjs", {
        tool_name: "Write",
        agent_id: agent,
        agent_type: "jen",
        ...ids,
        tool_input: { file_path, content: "x" },
      }),
    );
  const stop = (agent) =>
    run("ownership-grant.mjs", {
      hook_event_name: "SubagentStop",
      agent_id: agent,
      ...ids,
      agent_transcript_path: join(subs, `agent-${agent}.jsonl`),
    });
  return { root, spawn, send, write, stop };
}

test("a grant sent mid-run by name reaches that running agent only; SubagentStop clears it", () => {
  const r = rig();
  r.spawn("a1", { toolUseId: "toolu_A", name: "jen-ui", agentType: "jen" });
  r.spawn("a2", { toolUseId: "toolu_B", name: "jen-other", agentType: "jen" });
  assert.match(r.write("a1", "scripts/player.txt").permissionDecisionReason, /ownership/);
  assert.equal(r.send("jen-ui", "carry on\nOWNERSHIP-GRANT: jen scripts/**\n"), null);
  assert.ok(existsSync(join(r.root, STORE, "msg-agent-a1.json")));
  assert.equal(r.write("a1", "scripts/player.txt"), null, "granted agent may write");
  assert.ok(r.write("a2", "scripts/player.txt"), "another agent is still refused");
  r.stop("a1");
  assert.equal(existsSync(join(r.root, STORE, "msg-agent-a1.json")), false);
  assert.ok(r.write("a1", "scripts/player.txt"), "cleared on stop");
});

test("a grant addressed by raw agent id works; an unresolvable or subagent-sent grant is refused", () => {
  const r = rig();
  r.spawn("a1", { toolUseId: "toolu_A", agentType: "jen" });
  assert.equal(r.send("a1", "OWNERSHIP-GRANT: jen scripts/**"), null);
  assert.equal(r.write("a1", "scripts/player.txt"), null);
  assert.match(
    r.send("nobody", "OWNERSHIP-GRANT: jen scripts/**").permissionDecisionReason,
    /cannot resolve/,
  );
  assert.match(
    r.send("a1", "OWNERSHIP-GRANT: jen scripts/**", { agent_id: "a9" }).permissionDecisionReason,
    /only the main session/,
  );
  assert.equal(r.send("a1", "no grant here"), null);
});

// terra review (Wave 3 fix round): the sidecar carries `finished: true` once an agent completes, and
// the dispatch's `toolUseId`; a grant binds that toolUseId and is re-checked against the live
// sidecar on every use.
const G = "OWNERSHIP-GRANT: jen scripts/**";

test("two live agents sharing a name: the name is refused, the raw id still works", () => {
  const r = rig();
  r.spawn("a1", { toolUseId: "toolu_A", name: "jen-ui" });
  r.spawn("a2", { toolUseId: "toolu_B", name: "jen-ui" });
  assert.match(r.send("jen-ui", G).permissionDecisionReason, /ambiguous.*a1.*a2|ambiguous.*a2.*a1/);
  assert.ok(r.write("a1", "scripts/player.txt") && r.write("a2", "scripts/player.txt"));
  assert.equal(r.send("a2", G), null);
  assert.ok(r.write("a1", "scripts/player.txt"), "the other namesake gets nothing");
  assert.equal(r.write("a2", "scripts/player.txt"), null);
});

test("a finished namesake does not make a name ambiguous; a finished recipient is refused", () => {
  const r = rig();
  r.spawn("a1", { toolUseId: "toolu_A", name: "jen-ui", finished: true });
  r.spawn("a2", { toolUseId: "toolu_B", name: "jen-ui" });
  assert.equal(r.send("jen-ui", G), null);
  assert.equal(r.write("a2", "scripts/player.txt"), null);
  assert.match(r.send("a1", G).permissionDecisionReason, /finished/);
});

test("a grant stops applying once its agent finishes, or when the id is reused by a new dispatch", () => {
  const r = rig();
  r.spawn("a1", { toolUseId: "toolu_A", name: "jen-ui" });
  assert.equal(r.send("jen-ui", G), null);
  assert.equal(r.write("a1", "scripts/player.txt"), null);
  r.spawn("a1", { toolUseId: "toolu_A", name: "jen-ui", finished: true });
  assert.ok(r.write("a1", "scripts/player.txt"), "finished agent: grant void");
  r.spawn("a1", { toolUseId: "toolu_Z", name: "jen-ui" });
  assert.ok(r.write("a1", "scripts/player.txt"), "reused id under another dispatch: grant void");
});

test("a recipient whose sidecar has no toolUseId cannot be bound, so it is refused", () => {
  const r = rig();
  r.spawn("t1", { name: "jen-team", agentType: "jen-team" });
  assert.match(r.send("jen-team", G).permissionDecisionReason, /toolUseId/);
});
