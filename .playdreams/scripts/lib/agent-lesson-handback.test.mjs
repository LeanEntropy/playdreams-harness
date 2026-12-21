// @policy-exempt: unit test of the SubagentHandback capture
// SubagentHandback (Claude Code >= 2.1.271). A subagent may hand its report back through the
// `SubagentHandback` tool: the report is `tool_input.message`, and SubagentStop's
// `last_assistant_message` then holds only the closing text. The handback is captured live
// (PostToolUse on SubagentHandback, the log-dispatch entry), read back from the transcript at
// SubagentStop when the live hook did not run, and replayed by the backfill — all with the same
// identity (edge = the parent dispatch, claim key, mark key), so nothing stages twice.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { sanitizedDirName } from "../../hooks/transcript-locate.mjs";
import { readCandidates } from "../lesson-events.mjs";
import { NEUTRAL, project } from "./agent-lesson.fixtures.test.mjs";
import { onHandback, onSubagentStop } from "./agent-lesson-hooks.mjs";
import { MARKS, readLines } from "./agent-lesson-store.mjs";
import { backfill } from "./lesson-backfill.mjs";
import { makeTempDir } from "./test-tmp.mjs";

delete process.env.CLAUDE_PROJECT_DIR;
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const REPORT = `Report.\nlesson: [method universal] ${NEUTRAL}\nused: fk-engineering-method-0123456789`;
const godot = () =>
  project({ feature: { id: "f-1", status: "done" }, engine: { engine: "godot" } });
const handbackUse = {
  type: "tool_use",
  id: "toolu_hb",
  name: "SubagentHandback",
  input: { message: REPORT },
};
const line = (o) => `${JSON.stringify({ timestamp: "2026-11-02T10:00:00.000Z", ...o })}\n`;

/** One session dir under `base` whose subagent `id` handed back REPORT and closed with "Done.". */
function session(base, id) {
  const sub = join(base, "s1", "subagents");
  mkdirSync(sub, { recursive: true });
  writeFileSync(join(base, "s1.jsonl"), "");
  writeFileSync(join(sub, `agent-${id}.meta.json`), JSON.stringify({ toolUseId: `toolu_${id}` }));
  const tp = join(sub, `agent-${id}.jsonl`);
  writeFileSync(
    tp,
    line({ type: "assistant", message: { content: [handbackUse] } }) +
      line({ type: "assistant", message: { content: [{ type: "text", text: "Done." }] } }),
  );
  return { transcript_path: join(base, "s1.jsonl"), agent_transcript_path: tp };
}
const stop = (root, id, paths) => ({
  cwd: root,
  session_id: "s1",
  agent_id: id,
  agent_type: "general-purpose",
  last_assistant_message: "Done.",
  ...paths,
});

test("the live SubagentHandback capture stages the report; SubagentStop then adds nothing", async () => {
  const root = godot();
  const paths = session(join(root, "_t"), "ahb");
  const r = await onHandback({
    tool_name: "SubagentHandback",
    cwd: root,
    session_id: "s1",
    agent_id: "ahb",
    transcript_path: paths.agent_transcript_path,
    tool_input: { message: REPORT },
  });
  assert.equal(r.staged.length, 1);
  await onSubagentStop(stop(root, "ahb", paths));
  assert.equal(readCandidates(root).length, 1);
  assert.equal(readLines(root, MARKS).length, 1);
});

test("SubagentStop reads a handback from the transcript when only the closing text is in the payload", async () => {
  const root = godot();
  const r = await onSubagentStop(stop(root, "ast", session(join(root, "_t"), "ast")));
  assert.equal(r.staged.length, 1);
});

test("the backfill replays handback tool_use inputs, deduped against the live capture", async () => {
  const root = godot();
  const projects = makeTempDir("pd-hb-projects-");
  const paths = session(join(projects, sanitizedDirName(root)), "abf");
  const first = await backfill(root, { since: "2026-01-01", projectsDir: projects });
  assert.equal(first.staged, 1);
  await onSubagentStop(stop(root, "abf", paths));
  assert.equal(readCandidates(root).length, 1);
});

test("the stock settings wire log-dispatch on SubagentHandback", () => {
  for (const rel of [".claude/settings.json", ".playdreams/engines/web/settings.json"]) {
    const s = JSON.parse(readFileSync(join(REPO, rel), "utf8"));
    const wired = s.hooks.PostToolUse.some(
      (g) =>
        String(g.matcher).split("|").includes("SubagentHandback") &&
        g.hooks.some((h) => /log-dispatch\.mjs/.test(h.command)),
    );
    assert.ok(wired, rel);
  }
});
