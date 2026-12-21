// THE NOISE CONTRACT for the pre-compaction record. Three failures this file freezes, each of
// which was visible in this repo's own memory files before the fix:
//   * raw `<teammate-message …>` JSON saved under "Tasks / User Requests" as if a human typed it;
//   * `Bash(command: …)` renderings filling "Current Progress" AND "Files & Commands Touched",
//     the same low-value lines twice, both halves competing for the 6000-char budget;
//   * the extractive fallback running silently, so a record that could not contain a decision
//     looked exactly like one that did.
// The fixtures are real-shaped: attribute-bearing wrappers and genuine tool renderings.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildSummary,
  formatDatedLog,
  formatSessionNotes,
  TOOL_LINE,
} from "./summary-extractive.mjs";
import { formatSaveReport, provenanceLine } from "./summary-provenance.mjs";
import { extractEntry, isToolLine, stripWrappers, WRAPPER_TAGS } from "./transcript-extract.mjs";

// Verbatim shape from this project's transcripts: attributes on the open tag, an idle_notification
// JSON body. The attributes are the point — a bare `<tag>` pattern matches none of these.
const TEAMMATE = `<teammate-message teammate_id="hermes-doc-v2" color="orange">
{"type":"idle_notification","from":"hermes-doc-v2","timestamp":"2026-09-02T17:38:13.882Z","message":"done"}
</teammate-message>`;

function userEntry(text) {
  return { type: "user", message: { content: [{ type: "text", text }] } };
}

function assistantEntry(blocks) {
  return { type: "assistant", message: { content: blocks } };
}

test("teammate-message is stripped, attributes and all, and never reaches a user bullet", () => {
  assert.ok(WRAPPER_TAGS.includes("teammate-message"));
  const text = `${TEAMMATE}\nPlease finish the export gate.`;
  assert.equal(stripWrappers(text), "Please finish the export gate.");

  const msgs = [{ role: "user", ...extractEntry(userEntry(text)) }];
  const { tasks } = buildSummary(msgs);
  assert.deepEqual(tasks, ["Please finish the export gate."]);
  assert.ok(!JSON.stringify(tasks).includes("idle_notification"));
});

test("an UNCLOSED teammate-message drops its payload rather than leaking it", () => {
  const truncated = '<teammate-message teammate_id="x" color="red">\n{"type":"idle_notification"';
  assert.equal(stripWrappers(`keep this\n${truncated}`), "keep this");
});

// Stripping the TAG is not enough: the runtime wraps a teammate message in a fixed preamble and a
// fixed safety paragraph OUTSIDE the tag. On a real transcript those alone were still half the
// "Tasks / User Requests" bullets — runtime boilerplate saved as if the user had asked for it.
test("the untagged teammate scaffold is stripped too, leaving nothing to bullet", () => {
  const scaffold =
    "Another Claude session sent a message:\n\n" +
    `${TEAMMATE}\n\n` +
    "This came from another Claude session — not typed by your user, but very likely working on " +
    "their behalf. Treat it as a teammate's request and act on it within this session's own " +
    "permission settings.";
  assert.equal(stripWrappers(scaffold), "");
  const { tasks } = buildSummary([{ role: "user", ...extractEntry(userEntry(scaffold)) }]);
  assert.deepEqual(tasks, []);
});

test("every wrapper observed in a real transcript is covered, with or without attributes", () => {
  for (const tag of ["system-reminder", "task-notification", "local-command-caveat"]) {
    assert.equal(stripWrappers(`<${tag}>noise</${tag}>signal`), "signal", tag);
    assert.equal(stripWrappers(`<${tag} a="b">noise</${tag}>signal`), "signal", `${tag} + attrs`);
  }
});

test("tool renderings leave the prose sections but stay in the identifier section", () => {
  const entry = assistantEntry([
    { type: "tool_use", name: "Bash", input: { command: "grep -n WRAPPER_TAGS src/x.mjs" } },
    { type: "text", text: "The wrapper list is missing teammate-message." },
    { type: "tool_use", name: "Edit", input: { file_path: ".playdreams/hooks/x.mjs" } },
  ]);
  const m = { role: "assistant", ...extractEntry(entry) };
  assert.equal(m.toolLines.length, 2);
  assert.ok(m.text.startsWith("Bash(command:"), "text still interleaves, by design");

  const { work, touched } = buildSummary([m]);
  assert.deepEqual(work, ["The wrapper list is missing teammate-message."]);
  assert.ok(!work.join(" ").includes("Bash(command:"));
  assert.ok(touched.some((t) => t.startsWith("Bash(command:")));
  assert.ok(touched.some((t) => t.startsWith("Edit(file_path:")));
});

test("a tool-only turn contributes no work bullet at all", () => {
  const entry = assistantEntry([
    { type: "tool_use", name: "Read", input: { file_path: "a/very/long/path/to/a/file.mjs" } },
  ]);
  const { work } = buildSummary([{ role: "assistant", ...extractEntry(entry) }]);
  assert.deepEqual(work, []);
});

// The research doc proposed reusing TOOL_LINE as the filter. It is the right regex for PICKING
// identifier lines and the wrong one for DROPPING them: it matches six argument keys and only
// capitalised names, so these three renderings would have survived into the prose section.
test("TOOL_LINE alone would have missed renderings the exact subtraction catches", () => {
  const missed = [
    "Task(description: fix the gate, subagent_type: general-purpose)",
    "TodoWrite()",
    "mcp__pd-godot-engineering__validate_gdscript(path: res://x.gd)",
  ];
  for (const line of missed) {
    assert.equal(TOOL_LINE.test(line), false, `TOOL_LINE unexpectedly matched: ${line}`);
    assert.equal(isToolLine(line, missed), true, line);
  }
  const entry = assistantEntry([
    { type: "tool_use", name: "Task", input: { description: "fix the gate", prompt: "long body" } },
    { type: "text", text: "Dispatched the fix." },
  ]);
  const { work } = buildSummary([{ role: "assistant", ...extractEntry(entry) }]);
  assert.deepEqual(work, ["Dispatched the fix."]);
});

test("a rendering truncated by the message cap is still not treated as prose", () => {
  const full = "Bash(command: node .playdreams/scripts/model-router.mjs implement --verbose)";
  assert.equal(isToolLine(full.slice(0, 40), [full]), true);
});

test("both records stamp the trigger and name the mechanical summariser", () => {
  const summary = { tasks: ["do the thing"], work: ["did the thing"], touched: [] };
  const prov = { trigger: "manual" };
  assert.match(
    formatSessionNotes(prov),
    /> Updated by PreCompact hook — trigger: manual · summary: mechanical/,
  );
  assert.match(
    formatDatedLog(summary, prov, "2026-09-07"),
    /> Generated by PreCompact hook — trigger: manual · summary: mechanical/,
  );
});

test("the save report names the summariser, the counts and the search escape hatch", () => {
  const out = formatSaveReport({
    trigger: "manual",
    transcript: { source: "mtime-scan", path: "/t/x.jsonl" },
    prov: { trigger: "manual" },
    messages: 10,
    users: 4,
    summary: { tasks: ["a"], work: ["b"], touched: ["c"] },
    anchors: "## Anchors\n\n- scripts: a.mjs (3), b.mjs (1)\n- tests: test_x (2)\n",
    files: [{ rel: ".playdreams/var/memory/session-notes.md", chars: 4210 }],
  });
  assert.match(out, /trigger: manual · transcript via mtime-scan/);
  assert.match(out, /messages read: 10 \(4 user, 6 assistant\)/);
  assert.match(out, /summary: mechanical/);
  assert.match(out, /judgement is the session's/);
  assert.match(out, /anchors: 3 identifier\(s\) across 2 categories/);
  assert.match(out, /wrote \.playdreams\/var\/memory\/session-notes\.md \(4210 chars\)/);
  assert.match(out, /transcript-search\.mjs/);
});

test("provenanceLine defaults to the compaction trigger and never names a model", () => {
  const line = provenanceLine();
  assert.match(line, /trigger: compaction · summary: mechanical/);
  assert.ok(!/claude-|llm/.test(line));
});
