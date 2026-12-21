// The PreCompact records carry the TYPED handoff (goal / state / next / waiting / blockers / where,
// the same lines as handoff.md) — not truncated assistant sentences as "progress", and no template
// placeholders. The handoff section is pinned against the write budget.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { boundedWrite } from "../scripts/memory-write.mjs";
import { datedMemory, HANDOFF_NOTE } from "../scripts/paths.mjs";
import {
  assistantEntry,
  jsonl,
  makeSession,
  outputs,
  runWithHome,
  TODAY,
  userEntry,
} from "./precompact-fixture.test.mjs";
import { formatSessionNotes, memoryUnits } from "./summary-extractive.mjs";

const LONG = `I rewrote the bounded writer so a compaction never refuses the save ${"x".repeat(260)}`;

async function saved(prefix) {
  const { root, fakeHome, projectDir } = makeSession(prefix);
  writeFileSync(
    join(projectDir, "s.jsonl"),
    jsonl([
      userEntry("Make the precompact notes carry the typed handoff instead of progress bullets"),
      assistantEntry([{ type: "text", text: LONG }]),
      assistantEntry([{ type: "text", text: "Next: run the precompact tests.\nShall I commit?" }]),
    ]),
  );
  await runWithHome(fakeHome, {
    root,
    hookInput: { transcript_path: join(projectDir, "s.jsonl") },
  });
  return { root, ...outputs(root) };
}

test("session notes are the typed handoff, with no progress bullets or placeholders", async () => {
  const { root, notes } = await saved("ph-handoff-notes-");
  assert.match(notes, /^# Session Notes\n/);
  assert.match(notes, /## Handoff\n\n- goal: Make the precompact notes carry the typed handoff/);
  assert.match(notes, /- next: run the precompact tests\./);
  assert.match(notes, /- waiting: .*Shall I commit\?/);
  for (const gone of [
    "## Current Progress",
    "Update with actual game details",
    "## Project Summary",
    "(review after compaction)",
    "## Active Issues",
  ])
    assert.ok(!notes.includes(gone), `still written: ${gone}`);
  // The same lines as the handoff note itself — one derivation, two carriers.
  const note = readFileSync(join(root, HANDOFF_NOTE), "utf8").split("\n").slice(1).filter(Boolean);
  for (const line of note) assert.ok(notes.includes(line), `notes miss: ${line}`);
});

test("the daily log carries the handoff and the user's requests, not the work summary", async () => {
  const { dated } = await saved("ph-handoff-daily-");
  assert.match(dated, /## Handoff\n\n- goal: /);
  assert.match(dated, /## Tasks \/ User Requests\n\n- Make the precompact notes/);
  assert.ok(!dated.includes("## Work Summary"), "the truncated work summary is gone");
  assert.ok(!dated.includes("## Next Steps"), "the placeholder next steps are gone");
  assert.ok(!dated.includes(LONG.slice(0, 120)), "assistant prose is not copied as progress");
});

test("the no-transcript save still writes a handoff section, never a placeholder", async () => {
  const root = makeTempDir("ph-handoff-empty-");
  await runWithHome(makeTempDir("ph-handoff-empty-home-"), { root });
  const dated = readFileSync(join(root, datedMemory(TODAY)), "utf8");
  assert.match(dated, /## Handoff\n\n- /);
  assert.ok(!dated.includes("resume from last known state"));
});

test("memoryUnits pins the handoff: an over-budget write drops other bullets first", () => {
  const dir = makeTempDir("ph-handoff-units-");
  const handoff = ["- goal: keep me", "- next: and me"];
  const filler = Array.from({ length: 30 }, (_, i) => `- filler bullet ${i} ${"z".repeat(40)}`);
  const content = `${formatSessionNotes({ trigger: "manual" }, handoff)}\n## Other\n\n${filler.join("\n")}\n`;
  const r = boundedWrite({
    path: join(dir, "n.md"),
    content,
    budgetChars: 600,
    splitEntries: memoryUnits,
  });
  const out = readFileSync(join(dir, "n.md"), "utf8");
  assert.ok(r.dropped.length > 0, "precondition: the write was over budget");
  for (const l of handoff) assert.ok(out.includes(l), `handoff line dropped: ${l}`);
});
