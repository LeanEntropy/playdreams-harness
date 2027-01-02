import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir, spawnEnvForTests } from "../scripts/lib/test-tmp.mjs";
import { resolveWriters } from "../scripts/ownership.mjs";
import {
  clearGrant,
  GRANT_TTL_MS,
  grantsFor,
  recordRoleBinding,
  roleBindingFor,
} from "./ownership-grant.mjs";
import { decide } from "./ownership-guard.mjs";

function fakeRuntime(dir, session = "sess1") {
  const transcript = join(dir, `${session}.jsonl`);
  writeFileSync(transcript, "");
  const subs = join(dir, session, "subagents");
  mkdirSync(subs, { recursive: true });
  const spawn = (agentId, toolUseId) =>
    writeFileSync(join(subs, `agent-${agentId}.meta.json`), JSON.stringify({ toolUseId }));
  return { transcript, subs, spawn };
}

const hud = "scenes/ui/hud.tscn";
const impl = "ROLE: impl";
const review = "ROLE: impl\nAUTHORED-BY: opus";
function fixture() {
  const root = makeTempDir("own-bind-");
  const rt = fakeRuntime(root);
  const session = { session_id: "sess1", transcript_path: rt.transcript };
  const dispatch = (tool_use_id, prompt, tool_name = "Task") => ({
    ...session,
    tool_name,
    tool_use_id,
    tool_input: { prompt, subagent_type: "general-purpose" },
  });
  const write = (agent_id, file_path = hud) => ({
    ...session,
    tool_name: "Write",
    agent_id,
    agent_type: "general-purpose",
    tool_input: { file_path },
  });
  return { root, rt, dispatch, write };
}

test("the running implementer cannot write Jen's UI even without a prompt on Write", () => {
  const { root, rt, dispatch, write } = fixture();
  recordRoleBinding(dispatch("toolu_impl", impl), { root });
  rt.spawn("A", "toolu_impl");
  const refusal = decide(write("A"), { root });
  assert.equal(refusal.block, true);
  assert.match(refusal.reason, /OWNERSHIP-GRANT: dev/);
  assert.match(refusal.reason, /user can .*write the file themselves/i);
  assert.doesNotMatch(refusal.reason, /--claim-track|SESSION-GLOBAL/);
  assert.deepEqual(resolveWriters(write("A"), { root }), {
    tracks: ["dev"],
    source: "dispatch-binding",
  });
});

test("the generated agents bind like the general-purpose ones: dev for one, reviewer for the other", () => {
  const { root, rt, dispatch, write } = fixture();
  const as = (p, type) =>
    p.tool_name === "Write"
      ? { ...p, agent_type: type }
      : { ...p, tool_input: { ...p.tool_input, subagent_type: type } };
  recordRoleBinding(as(dispatch("toolu_i", impl), "pd-implementer"), { root });
  recordRoleBinding(as(dispatch("toolu_r", review), "pd-reviewer"), { root });
  rt.spawn("I", "toolu_i");
  rt.spawn("R", "toolu_r");
  assert.equal(decide(as(write("I"), "pd-implementer"), { root }).block, true, "Jen's UI");
  const own = as(write("I", "scripts/game/x.gd"), "pd-implementer");
  assert.equal(decide(own, { root }).block, false);
  const rev = as(write("R"), "pd-reviewer");
  assert.equal(resolveWriters(rev, { root }).source, "dispatch-reviewer");
});

test("an unverifiable shell target explains which overrides require a project path", () => {
  const { root, rt, dispatch, write } = fixture();
  recordRoleBinding(dispatch("toolu_impl", impl), { root });
  rt.spawn("A", "toolu_impl");
  const sh = (command) => ({ ...write("A"), tool_name: "Bash", tool_input: { command } });
  // Two cd's: the relative target cannot be resolved, so it stays unverifiable.
  const refusal = decide(sh("cd a && cd b && echo x > x.gd"), { root });
  assert.equal(refusal.block, true);
  assert.match(refusal.reason, /OWNERSHIP-GRANT: dev/);
  assert.match(refusal.reason, /user can write the file themselves/i);
});

test("M4: a bound implementer may redirect output OUTSIDE the project, as its Write tool may", () => {
  const { root, rt, dispatch, write } = fixture();
  recordRoleBinding(dispatch("toolu_impl", impl), { root });
  rt.spawn("A", "toolu_impl");
  const sh = (command) => ({ ...write("A"), tool_name: "Bash", tool_input: { command } });
  for (const command of [
    "echo x > ../x",
    "node --test a.test.mjs > ../out.txt",
    "docker build . > C:/work/other-repo/build.log",
  ])
    assert.equal(decide(sh(command), { root }).block, false, command);
  // Back into the project through `..` is still judged by ownership (Jen's UI is not dev's).
  const back = `echo x > ../${process.cwd().split(/[\\/]/).pop()}/${hud}`;
  assert.equal(decide(sh(back), { root }).block, true, back);
});

test("interleaved general-purpose calls keep B a reviewer and A on dev until its own stop", () => {
  const { root, rt, dispatch, write } = fixture();
  recordRoleBinding(dispatch("toolu_impl", impl), { root });
  recordRoleBinding(dispatch("toolu_rev", review, "Agent"), { root });
  rt.spawn("A", "toolu_impl");
  rt.spawn("B", "toolu_rev");
  assert.equal(resolveWriters(write("B"), { root }).source, "dispatch-reviewer");
  assert.deepEqual(roleBindingFor(write("B"), { root }), { role: "reviewer" });
  assert.equal(decide(write("B"), { root }).block, false);
  assert.equal(decide(write("A"), { root }).block, true);
  assert.equal(decide(write("A", "scripts/game/x.gd"), { root }).block, false);
  clearGrant(write("B"), { root });
  assert.equal(roleBindingFor(write("B"), { root }), null);
  assert.deepEqual(roleBindingFor(write("A"), { root }), { track: "dev" });
  clearGrant(write("A"), { root });
  assert.equal(resolveWriters(write("A"), { root }).source, "runtime-nonpersona");
});

test("only declarations at dispatch bind a role, and runtime personas retain precedence", () => {
  const { root, rt, dispatch, write } = fixture();
  rt.spawn("A", "toolu_impl");
  const a = write("A");
  for (const p of [
    dispatch("toolu_impl", "~~~\nROLE: impl\n~~~"),
    dispatch("toolu_impl", impl, "Write"),
    { ...dispatch("toolu_impl", impl), tool_use_id: "../bad" },
    { ...dispatch("toolu_impl", impl), session_id: undefined },
  ]) {
    assert.equal(recordRoleBinding(p, { root }).block, false);
    assert.equal(roleBindingFor(a, { root }), null);
  }
  a.tool_input.prompt = impl;
  assert.equal(resolveWriters(a, { root }).source, "runtime-nonpersona");
  recordRoleBinding(dispatch("toolu_impl", "BRIEF: reviewer\nROLE: impl"), { root });
  assert.deepEqual(resolveWriters(a, { root }), { tracks: [], source: "dispatch-reviewer" });
  assert.deepEqual(resolveWriters({ ...a, agent_type: "jen" }, { root }), {
    tracks: ["jen"],
    source: "runtime",
  });
});

test("the binding requires a live record in the sidecar's session and transcript", () => {
  const { root, rt, dispatch, write } = fixture();
  const now = Date.now();
  const a = write("A");
  recordRoleBinding(dispatch("toolu_impl", impl), { root, now });
  assert.equal(roleBindingFor(a, { root, now }), null);
  rt.spawn("A", "toolu_impl");
  const own = {
    ...a,
    transcript_path: undefined,
    agent_transcript_path: join(rt.subs, "agent-A.jsonl"),
  };
  assert.deepEqual(roleBindingFor(own, { root, now }), { track: "dev" });
  assert.equal(roleBindingFor({ ...a, session_id: "other" }, { root, now }), null);
  const other = fakeRuntime(makeTempDir("own-other-"));
  other.spawn("A", "toolu_impl");
  assert.equal(roleBindingFor({ ...a, transcript_path: other.transcript }, { root, now }), null);
  assert.equal(roleBindingFor(a, { root, now: now - 120_000 }), null);
  const expired = resolveWriters(a, { root, now: now + GRANT_TTL_MS + 1 });
  assert.equal(expired.source, "runtime-nonpersona");
  rt.spawn("A", "toolu_other");
  assert.equal(roleBindingFor(a, { root, now }), null);
});

test("real Agent dispatch preserves the user's scoped grant alongside its binding", () => {
  const { root, rt, dispatch, write } = fixture();
  const hook = fileURLToPath(new URL("./pretool-dispatch.mjs", import.meta.url));
  const run = (payload, cwd = root) =>
    execFileSync(process.execPath, [hook], {
      cwd,
      windowsHide: true,
      env: { ...spawnEnvForTests(), HARNESS_PROJECT_DIR: root },
      input: JSON.stringify(payload),
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    });
  assert.equal(run(dispatch("toolu_impl", `${impl}\nOWNERSHIP-GRANT: dev ${hud}`, "Agent")), "");
  rt.spawn("A", "toolu_impl");
  assert.deepEqual(roleBindingFor(write("A"), { root }), { track: "dev" });
  assert.deepEqual(grantsFor(write("A"), { root }), [{ track: "dev", glob: hud }]);
  const checkout = makeTempDir("own-checkout-");
  assert.equal(run(write("A"), checkout), "");
  const deny = JSON.parse(run(write("A", "scenes/ui/menu.tscn"), checkout)).hookSpecificOutput;
  assert.equal(deny.permissionDecision, "deny");
  assert.match(deny.permissionDecisionReason, /OWNERSHIP-GRANT: dev/);
  clearGrant(write("A"), { root });
  assert.deepEqual(grantsFor(write("A"), { root }), []);
  assert.equal(roleBindingFor(write("A"), { root }), null);
});
