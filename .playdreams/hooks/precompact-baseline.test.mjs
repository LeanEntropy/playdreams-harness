// THE LEARNING BASELINE — session identity and content fidelity. What "the next context window
// correctly inherits the session" means, stated as executable assertions rather than as prose in a
// doc. Every property here FAILED before 2026-09-02 (wrong session picked by mtime, identifiers
// dropped with the tool_use blocks, runtime notifications saved as if they were project lessons).
//
// The write budget is in precompact-baseline-budget.test.mjs, the anchor ablation in
// precompact-baseline-anchors.test.mjs, and the shared transcript/HOME fixtures in
// precompact-fixture.mjs.
import assert from "node:assert/strict";
import { utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import {
  assistantEntry,
  jsonl,
  makeSession,
  outputs,
  runWithHome,
  userEntry,
} from "./precompact-fixture.test.mjs";
import { readTranscriptMessages } from "./transcript-extract.mjs";

test("BASELINE correct-session: stdin names the transcript, not the newest mtime", async () => {
  // Two sessions compacting against the SAME project. The mtime scan alone always picks the
  // newest file, so a concurrent session's memory used to be written into this one's.
  const { root, fakeHome, projectDir } = makeSession("ph-baseline-session-");
  const mine = join(projectDir, "mine.jsonl");
  const theirs = join(projectDir, "theirs.jsonl");
  writeFileSync(mine, jsonl([userEntry("Fix the wrong-session transcript selection")]));
  writeFileSync(theirs, jsonl([userEntry("Unrelated concurrent session about tilemaps")]));
  // Make the OTHER session unambiguously newer.
  const old = new Date(Date.now() - 60_000);
  utimesSync(mine, old, old);

  await runWithHome(fakeHome, { root, hookInput: { transcript_path: mine } });
  const { dated } = outputs(root);
  assert.match(dated, /wrong-session transcript selection/);
  assert.doesNotMatch(dated, /tilemaps/, "the newer, unrelated session must not be saved");
});

test("BASELINE fallback: no transcript_path on stdin falls back to the mtime scan", async () => {
  const { root, fakeHome, projectDir } = makeSession("ph-baseline-fallback-");
  writeFileSync(
    join(projectDir, "only.jsonl"),
    jsonl([userEntry("Fallback path must still find the transcript")]),
  );
  await runWithHome(fakeHome, { root, hookInput: { session_id: "x", trigger: "manual" } });
  assert.match(outputs(root).dated, /Fallback path must still find the transcript/);
});

test("BASELINE fallback: a transcript_path that does not exist degrades to the scan", async () => {
  const { root, fakeHome, projectDir } = makeSession("ph-baseline-stale-");
  writeFileSync(join(projectDir, "only.jsonl"), jsonl([userEntry("Stale path degrades safely")]));
  await runWithHome(fakeHome, {
    root,
    hookInput: { transcript_path: join(projectDir, "deleted.jsonl") },
  });
  assert.match(outputs(root).dated, /Stale path degrades safely/);
});

test("BASELINE identifiers: paths, script names and commit hashes survive verbatim", async () => {
  // Before the fix these lived only in tool_use arguments, which were never read — so the notes
  // could say "fixed the hook" and never say WHICH file, which is the whole value of the record.
  const { root, fakeHome, projectDir } = makeSession("ph-baseline-ident-");
  writeFileSync(
    join(projectDir, "s.jsonl"),
    jsonl([
      userEntry("Rebase the fix onto 4f9c1ab before shipping"),
      assistantEntry([
        { type: "text", text: "Editing the hook now." },
        {
          type: "tool_use",
          name: "Edit",
          input: {
            file_path: ".playdreams/hooks/precompact-save.mjs",
            old_string: "SHOULD-NOT-APPEAR-IN-NOTES",
            new_string: "SHOULD-NOT-APPEAR-EITHER",
          },
        },
        {
          type: "tool_use",
          name: "Bash",
          input: { command: "node .playdreams/scripts/gen-stock-hashes.mjs" },
        },
      ]),
      // Deliberately BURIED: 50 later messages, so the identifiers cannot survive merely by
      // being the last thing said. They have to reach the dedicated section.
      ...Array.from({ length: 50 }, (_, i) =>
        assistantEntry([{ type: "text", text: `Later routine step ${i}` }]),
      ),
    ]),
  );
  await runWithHome(fakeHome, {
    root,
    hookInput: { transcript_path: join(projectDir, "s.jsonl") },
  });
  const all = outputs(root).dated + outputs(root).notes;
  for (const id of ["4f9c1ab", ".playdreams/hooks/precompact-save.mjs", "gen-stock-hashes.mjs"]) {
    assert.ok(all.includes(id), `identifier lost in compaction: ${id}`);
  }
  assert.ok(!all.includes("SHOULD-NOT-APPEAR"), "file bodies must not be copied into memory");
});

test("BASELINE corrections: a repeated user correction survives compaction", async () => {
  const { root, fakeHome, projectDir } = makeSession("ph-baseline-correct-");
  const correction = "never use npx here — use the vendored biome binary";
  const filler = Array.from({ length: 40 }, (_, i) =>
    assistantEntry([{ type: "text", text: `Routine step ${i}` }]),
  );
  writeFileSync(
    join(projectDir, "s.jsonl"),
    jsonl([userEntry(correction), ...filler, userEntry(`Again: ${correction}`)]),
  );
  await runWithHome(fakeHome, {
    root,
    hookInput: { transcript_path: join(projectDir, "s.jsonl") },
  });
  const { dated } = outputs(root);
  assert.ok(dated.includes(correction), "a repeated correction must reach the next context");
});

test("BASELINE cleanliness: no runtime wrapper reaches either memory file", async () => {
  // The measured contamination: session-notes.md "Next Steps" held a `<task-notification>` with a
  // killed subagent's status, presented as if it were a project lesson.
  const { root, fakeHome, projectDir } = makeSession("ph-baseline-clean-");
  writeFileSync(
    join(projectDir, "s.jsonl"),
    jsonl([
      userEntry(
        "<task-notification>\n<task-id>abc</task-id>\n<status>killed</status>\n</task-notification>",
      ),
      userEntry("<system-reminder>Remember to be nice.</system-reminder>\nShip the gate."),
      userEntry("[SYSTEM NOTIFICATION] agent finished\nAnd then run the suite."),
      userEntry("<command-name>/status</command-name>"),
      { type: "progress", message: { content: [{ type: "text", text: "progress noise" }] } },
      { type: "summary", summary: "summary noise" },
      userEntry("meta noise", { isMeta: true }),
      userEntry("sidechain noise", { isSidechain: true }),
      assistantEntry([{ type: "text", text: "Gate shipped." }]),
    ]),
  );
  await runWithHome(fakeHome, {
    root,
    hookInput: { transcript_path: join(projectDir, "s.jsonl") },
  });
  const { dated, notes } = outputs(root);
  for (const file of [dated, notes]) {
    for (const wrapper of [
      "<task-notification>",
      "<system-reminder>",
      "[SYSTEM NOTIFICATION",
      "<command-name>",
      "killed",
      "progress noise",
      "summary noise",
      "meta noise",
      "sidechain noise",
    ]) {
      assert.ok(!file.includes(wrapper), `contamination reached memory: ${wrapper}`);
    }
  }
  // The prose that SHARED an entry with a wrapper must survive; stripping is surgical.
  assert.ok(dated.includes("Ship the gate."), "prose beside a wrapper must be kept");
  assert.ok(dated.includes("And then run the suite."), "prose beside a notification must be kept");
});

test("BASELINE depth: extraction reads the whole transcript, not the last 60 rows", async () => {
  // The old reader took `slice(-60)` of the rows, so anything said earlier in a long session was
  // structurally unreachable no matter how important it was.
  const dir = makeTempDir("ph-baseline-depth-");
  const path = join(dir, "long.jsonl");
  const early = userEntry("The decision made early: keep the ledger single-writer");
  const filler = Array.from({ length: 300 }, (_, i) =>
    assistantEntry([{ type: "text", text: `Step ${i}` }]),
  );
  writeFileSync(path, jsonl([early, ...filler]));
  const messages = readTranscriptMessages(path);
  assert.ok(
    messages.some((m) => m.text.includes("keep the ledger single-writer")),
    "an early decision must still be reachable in a long session",
  );
  assert.ok(messages.length > 60, `expected the whole transcript, kept ${messages.length}`);
});
