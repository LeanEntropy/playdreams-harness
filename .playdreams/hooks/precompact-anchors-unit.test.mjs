// The anchor index's own bounds, as unit tests over collectAnchors/formatAnchors: the caps hold
// under a flood of identifiers, and an identifier past the RENDERED tool-argument cap is still
// indexed because the collector reads the typed events. The ablation arms live in
// precompact-baseline-anchors.test.mjs (saturated fixture) and precompact-natural-ablation.test.mjs
// (real transcripts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { assistantEntry } from "./precompact-fixture.test.mjs";
import {
  ANCHOR_CHAR_CAP,
  collectAnchors,
  formatAnchors,
  PER_CATEGORY_CAP,
} from "./transcript-anchors.mjs";
import { extractEntry } from "./transcript-extract.mjs";

test("ANCHORS cap: a flood of identifiers still fits the char cap and the per-category cap", () => {
  const messages = Array.from({ length: 200 }, (_, i) => ({
    role: "assistant",
    text: `res://a/very/long/generated/path/number/${i}/Scene${i}.tscn ERR_CODE_${i}`,
    tools: [{ name: "Bash", args: { command: `node .playdreams/scripts/s${i}.mjs` } }],
  }));
  const index = collectAnchors(messages);
  for (const [key, entries] of index) {
    assert.ok(entries.length <= PER_CATEGORY_CAP, `${key} exceeded the per-category cap`);
  }
  assert.ok(formatAnchors(index).length <= ANCHOR_CHAR_CAP, "anchor block exceeded its char cap");
});

test("ANCHORS typed events: an identifier past the rendered tool-arg cap is still indexed", () => {
  // The reason this reads `tools` and not the rendered text: renderToolUse truncates at
  // MAX_TOOL_ARG_CHARS (200), so the tail of a long shell line is invisible to the prose path.
  const tail = "node .playdreams/scripts/late-anchor-probe.mjs --check";
  const command = `node .playdreams/scripts/pad.mjs ${"--flag ".repeat(40)}&& ${tail}`;
  const entry = assistantEntry([{ type: "tool_use", name: "Bash", input: { command } }]);
  const { text, tools } = extractEntry(entry);
  assert.ok(!text.includes("late-anchor-probe.mjs"), "precondition: rendering truncated the tail");
  const ids = (collectAnchors([{ role: "assistant", text, tools }]).get("scripts") ?? []).map(
    (e) => e.id,
  );
  assert.ok(ids.includes("late-anchor-probe.mjs"), `typed args missed it: ${ids.join(", ")}`);
});

test("ANCHORS skip wip/: scratch paths under a wip/ dir are never indexed", () => {
  const messages = [
    {
      role: "assistant",
      text: "edited wip/spike/board.gd and Game/scripts/wip/probe.gd, loaded res://wip/Try.tscn",
      tools: [{ name: "Edit", args: { file_path: "C:\\p\\wip\\notes\\x.gd" } }],
    },
    { role: "assistant", text: "kept Game/scripts/board.gd and Game/scripts/wipe.gd" },
  ];
  const ids = [...collectAnchors(messages).values()].flat().map((e) => e.id);
  assert.ok(!ids.some((id) => /wip[/\\]/i.test(id)), `a wip/ path was indexed: ${ids.join(", ")}`);
  assert.ok(ids.includes("Game/scripts/board.gd"), "a normal path is still indexed");
  assert.ok(ids.includes("Game/scripts/wipe.gd"), "only a wip/ SEGMENT is skipped");
});
