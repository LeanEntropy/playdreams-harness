// The hook glue (1.1 capture/apply, 1.8 capture points): a Task and an Agent PostToolUse payload each
// stage a lesson; the main session's Stop stages and applies, silently and without a question; a
// payload with no marker loads nothing; the no-lesson Stop stays cheap; no lesson module asks.
import assert from "node:assert/strict";
import fs, { existsSync, readdirSync, readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { captureLessons } from "../../hooks/log-dispatch.mjs";
import { KNOWLEDGE_OUTBOX } from "../field-knowledge.mjs";
import { readCandidates } from "../lesson-events.mjs";
import { NEUTRAL, project } from "./agent-lesson.fixtures.test.mjs";
import { lessonsNeedStop, onPostTool, onStop, responseText } from "./agent-lesson-hooks.mjs";
import { RESEARCH_ROLES } from "./research-index.mjs";

delete process.env.CLAUDE_PROJECT_DIR; // the hook root must come from the payload's cwd here
const godot = () =>
  project({ feature: { id: "f-1", status: "done" }, engine: { engine: "godot" } });
const dispatchPayload = (root, tool, response) => ({
  tool_name: tool,
  cwd: root,
  session_id: "s1",
  tool_use_id: `toolu_${tool}`,
  tool_input: { subagent_type: "general-purpose", prompt: "do the work" },
  tool_response: response,
});
const outboxLines = (root) =>
  existsSync(join(root, KNOWLEDGE_OUTBOX))
    ? readFileSync(join(root, KNOWLEDGE_OUTBOX), "utf8").trim().split("\n").filter(Boolean).length
    : 0;

test("1.1(a): a Task and an Agent PostToolUse payload each stage one candidate", async () => {
  for (const tool of ["Task", "Agent"]) {
    const root = godot();
    const r = await captureLessons(
      dispatchPayload(root, tool, {
        content: [{ type: "text", text: `Done.\n- lesson: [method universal] ${NEUTRAL}` }],
      }),
    );
    assert.equal(r.staged.length, 1, tool);
    assert.equal(readCandidates(root)[0].role, "engineering");
  }
});

test("a payload with no marker, or a non-dispatch tool, loads and writes nothing", async () => {
  const root = godot();
  assert.equal(
    await captureLessons(dispatchPayload(root, "Task", "all done, nothing learned")),
    null,
  );
  for (const tool of ["Skill", "AskUserQuestion"])
    assert.equal(
      await captureLessons(dispatchPayload(root, tool, `lesson: [method universal] ${NEUTRAL}`)),
      null,
      tool,
    );
  assert.equal(await onPostTool({ tool_name: "Bash", cwd: root }), null);
  assert.equal(readCandidates(root).length, 0);
});

test("1.1(b): the main session's Stop stages and applies at once, returns nothing, asks nothing", async () => {
  const root = godot();
  const out = await onStop(
    {
      cwd: root,
      session_id: "s1",
      last_assistant_message: `Shipped.\nlesson: [method universal] ${NEUTRAL}`,
    },
    { root },
  );
  assert.equal(out, null);
  const [c] = readCandidates(root);
  assert.equal(c.source, "main");
  assert.equal(c.status, "applied");
  assert.equal(outboxLines(root), 1);
  assert.equal(lessonsNeedStop(root), false, "an applied, queued lesson no longer wakes the Stop");
});

test("1.1(b): a dispatch's lesson staged mid-feature is applied at the next Stop", async () => {
  const root = project({ feature: { id: "f-1", status: "built" }, engine: { engine: "godot" } });
  await captureLessons(dispatchPayload(root, "Task", `lesson: [method universal] ${NEUTRAL}`));
  assert.equal(lessonsNeedStop(root), true);
  assert.equal(await onStop({ cwd: root, session_id: "s1", last_assistant_message: "" }), null);
  assert.equal(readCandidates(root)[0].status, "applied");
});

test("responseText reads every Task result shape", () => {
  assert.equal(responseText("a"), "a");
  assert.equal(
    responseText({
      content: [
        { type: "text", text: "a" },
        { type: "text", text: "b" },
      ],
    }),
    "a\nb",
  );
  assert.equal(responseText([{ text: "x" }]), "x");
  assert.equal(responseText({ content: "y" }), "y");
  assert.equal(responseText(null), "");
});

test("1.8: a Stop with no lesson stays cheap (only absent-path probes, no file read or write)", async () => {
  const root = godot();
  const p = { cwd: root, session_id: "s1", last_assistant_message: "Nothing to learn here." };
  await onStop(p, { root }); // warm the lazy imports, as a hook process pays them once
  // The cost is judged as WORK, not wall-clock: a fixed ms budget measured the machine, not the
  // code (each absent-path probe is ~0.25 ms idle and ~1.6 ms under a loaded full suite, so the
  // same five probes failed "< 5 ms" on 3 of 5 pushes). (1) Count the fs calls: one probe per
  // research role plus the candidates dir, nothing opened, read or written.
  const calls = {};
  const patched = [];
  for (const k of Object.keys(fs))
    if (/Sync$/.test(k) && typeof fs[k] === "function") {
      const orig = fs[k];
      patched.push([k, orig]);
      fs[k] = (...a) => {
        calls[k] = (calls[k] ?? 0) + 1;
        return orig(...a);
      };
    }
  syncBuiltinESMExports(); // named `node:fs` imports see the counters too
  try {
    await onStop(p, { root });
  } finally {
    for (const [k, orig] of patched) fs[k] = orig;
    syncBuiltinESMExports();
  }
  const probes = RESEARCH_ROLES.length + 1;
  const total = Object.values(calls).reduce((a, b) => a + b, 0);
  assert.ok(total <= probes, `${total} fs calls on a lesson-free Stop: ${JSON.stringify(calls)}`);
  assert.equal((calls.existsSync ?? 0) + (calls.readdirSync ?? 0), total, JSON.stringify(calls));
  // (2) CPU time (not wall: a preempted process accrues none), relative to the same probes measured
  // at the same moment, best of interleaved rounds: real CPU work (a scan, an eager import) shows,
  // contention slows both sides alike. Each side runs >= 200 ms of CPU because Windows charges
  // process CPU in ~15.6 ms ticks. Ratio measured 0.69-1.63 over 16 runs on 40 runnable processes
  // per 16 cores (wall-clock ratios reached 6.7 there).
  const absent = join(root, "absent");
  const cpuMs = () => {
    const c = process.cpuUsage();
    return (c.user + c.system) / 1000;
  };
  const perCall = async (fn) => {
    const c0 = cpuMs();
    let n = 0;
    do {
      await fn();
      n++;
    } while (cpuMs() - c0 < 200);
    return (cpuMs() - c0) / n;
  };
  const stops = [];
  const bare = [];
  for (let r = 0; r < 3; r++) {
    stops.push(await perCall(() => onStop(p, { root })));
    bare.push(
      await perCall(() => {
        for (let j = 0; j < probes; j++) existsSync(absent);
      }),
    );
  }
  const [stop, base] = [Math.min(...stops), Math.min(...bare)];
  assert.ok(
    stop < 2.5 * base + 0.25,
    `${stop.toFixed(2)} CPU ms per Stop vs ${base.toFixed(2)} for its ${probes} bare probes`,
  );
  assert.equal(lessonsNeedStop(root), false);
});

test("no lesson module references AskUserQuestion", () => {
  const scripts = join(import.meta.dirname, "..");
  const files = [
    ...readdirSync(join(scripts, "lib"))
      .filter((f) => /^(agent-lesson|knowledge-sweep|telemetry-knowledge|lesson-)/.test(f))
      .map((f) => join(scripts, "lib", f)),
    ...readdirSync(scripts)
      .filter((f) => /^lesson-.*\.mjs$/.test(f))
      .map((f) => join(scripts, f)),
    join(scripts, "..", "hooks", "log-dispatch.mjs"),
    join(scripts, "..", "hooks", "stop-dispatch.mjs"),
  ].filter((f) => !f.endsWith(".test.mjs"));
  for (const f of files) assert.ok(!readFileSync(f, "utf8").includes("AskUserQuestion"), f);
});
