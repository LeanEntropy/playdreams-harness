// Memory notes are committed, and a project whose commit check forbids tracked files naming wip/ paths
// must be able to commit them: no part of a note may carry such a path.
import assert from "node:assert/strict";
import { test } from "node:test";
import { deriveHandoff } from "../scripts/lib/handoff-derive.mjs";
import { buildSummary, formatDatedLog, formatSessionNotes } from "./summary-extractive.mjs";
import { WIP_PATH, withoutWipPaths } from "./transcript-anchors.mjs";

test("a path under wip/ becomes a neutral word, everything else stays", () => {
  for (const [text, want] of [
    ["see wip/a.md now", "see (scratch file) now"],
    ["`C:\\game\\wip\\b.txt`", "`(scratch file)`"],
    ["(res://wip/c.tscn)", "((scratch file))"],
    ["file: C:/x/wip/d, done", "file: (scratch file), done"],
    ["tools/kiwip/e.md and WIP later", "tools/kiwip/e.md and WIP later"],
    ["my-wip/f.md", "my-wip/f.md"],
  ])
    assert.equal(withoutWipPaths(text), want);
});

test("no part of the notes names a wip path", () => {
  const toolLines = [
    "Edit(file_path: C:/game/wip/level-3/plan.md)",
    "Edit(file_path: C:/game/src/a.gd)",
  ];
  const prose = "I am blocked by wip/x.md here.\nNext: merge wip/level-3/plan.md";
  const messages = [
    { role: "user", text: "Please finish the level draft in wip/level-3/plan.md today" },
    { role: "assistant", text: `${toolLines.join("\n")}\n${prose}`, toolLines },
  ];
  const handoff = deriveHandoff({ messages, root: ".", scope: null });
  assert.equal(handoff.next, "merge (scratch file)");
  const fields = Object.entries({ ...handoff, typed: "see wip/typed.md" });
  const lines = fields.map(([k, v]) => `- ${k}: ${v}`);
  const log = formatDatedLog(buildSummary(messages), {}, "2026-01-01", lines);
  for (const text of [log, formatSessionNotes({}, lines)])
    for (const word of text.split(/\s+/)) assert.doesNotMatch(word, WIP_PATH);
  assert.match(log, /src\/a\.gd/);
  assert.match(log, /finish the level draft/);
});
