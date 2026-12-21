// THE LEARNING BASELINE — the write budget. A compaction save is unattended: it must always LAND,
// bounded, newest-first, with the full pre-drop record recoverable. Session identity and content
// fidelity are in precompact-baseline.test.mjs; the shared fixtures in precompact-fixture.mjs.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { memoryWarnings } from "../scripts/memory-status.mjs";
import { MEMORY_BUDGET_CHARS, overflowPathFor } from "../scripts/memory-write.mjs";
import { datedMemory } from "../scripts/paths.mjs";
import {
  assistantEntry,
  jsonl,
  makeSession,
  outputs,
  runWithHome,
  TODAY,
  userEntry,
} from "./precompact-fixture.test.mjs";
import { readTranscriptMessages } from "./transcript-extract.mjs";

// Hermetic: the developer's own auto-memory settings must never reach these assertions.
process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";

test("BASELINE no-transcript: the manual region survives byte for byte", async () => {
  // The measured bug: the no-transcript path composed a fresh minimal record and wrote it
  // straight over the daily log. Manual-region protection lived only on the successful-transcript
  // path — so the one case where a human's notes were most likely to be the file's ONLY content
  // was the case that erased them. Both paths now go through writeDaily.
  const { root, fakeHome } = makeSession("ph-baseline-notranscript-");
  const manual = `# Session Log ${TODAY}\n\n- MANUAL-NOTE-MARKER a human wrote this\n- and a second line\n`;
  const daily = join(root, datedMemory(TODAY));
  mkdirSync(dirname(daily), { recursive: true });
  writeFileSync(daily, manual);

  // No transcript anywhere: the fake HOME's project dir is empty and stdin names nothing.
  await runWithHome(fakeHome, { root, hookInput: {} });

  const after = readFileSync(daily, "utf8");
  assert.ok(after.startsWith(manual.trimEnd()), "the manual region must survive byte for byte");
  assert.ok(after.includes("MANUAL-NOTE-MARKER"), "a hand-written line was overwritten");
  assert.ok(after.includes("<!-- precompact:auto"), "the auto region was still written");
  assert.ok(after.includes("No transcript found"), "the minimal record is the auto region");
});

test("BASELINE no-transcript: a second run replaces only the auto region", async () => {
  const { root, fakeHome } = makeSession("ph-baseline-notranscript2-");
  await runWithHome(fakeHome, { root, hookInput: {} });
  const daily = join(root, datedMemory(TODAY));
  writeFileSync(daily, `- MANUAL-LATER-MARKER\n\n${readFileSync(daily, "utf8")}`);
  await runWithHome(fakeHome, { root, hookInput: {} });
  const after = readFileSync(daily, "utf8");
  assert.ok(after.startsWith("- MANUAL-LATER-MARKER"), "the manual region stays on top");
  assert.equal(
    after.split("<!-- precompact:auto").length - 1,
    1,
    "the auto region is replaced, never appended",
  );
});

test("BASELINE budget: the cleaned extract is bounded, newest-first", async () => {
  const dir = makeTempDir("ph-baseline-budget-");
  const path = join(dir, "huge.jsonl");
  const entries = Array.from({ length: 400 }, (_, i) =>
    userEntry(`Message ${i} ${"x".repeat(500)}`),
  );
  writeFileSync(path, jsonl(entries));
  const messages = readTranscriptMessages(path, { maxChars: 5000 });
  const total = messages.reduce((n, m) => n + m.text.length, 0);
  assert.ok(total <= 6000, `budget exceeded: ${total}`);
  assert.ok(
    messages[messages.length - 1].text.includes("Message 399"),
    "the newest message must always be kept",
  );
});

test("BASELINE bounded: an over-budget save still lands, drops oldest-first, and stays recoverable", async () => {
  // The write must NEVER be refused: PreCompact is unattended, so the save it declined would be
  // the only pre-compaction record there was. Over budget it fits by dropping the oldest
  // low-priority entries — and the full pre-drop record goes to the overflow file, where the
  // dropped fact is still recoverable and SessionStart announces it.
  const { root, fakeHome, projectDir } = makeSession("ph-baseline-bounded-");
  const dropped = "DROPPED-FACT-MARKER";
  const pad = (s, n) => `${s} ${"y".repeat(Math.max(0, n - s.length - 1))}`;
  writeFileSync(
    join(projectDir, "s.jsonl"),
    jsonl([
      userEntry("Start: instrument the bounded memory write"),
      assistantEntry([
        { type: "text", text: "Editing." },
        {
          type: "tool_use",
          name: "Edit",
          input: {
            file_path: ".playdreams/scripts/memory-write.mjs",
            old_string: "a",
            new_string: "b",
          },
        },
        { type: "tool_use", name: "Bash", input: { command: "node --test memory-write.test.mjs" } },
      ]),
      // 15 long user turns; #5 carries the marker and is the OLDEST bullet the formatter keeps,
      // therefore the first real entry the budget drops.
      ...Array.from({ length: 15 }, (_, i) =>
        userEntry(pad(i === 5 ? `${dropped} decision ${i}` : `Routine request ${i}`, 320)),
      ),
      ...Array.from({ length: 15 }, (_, i) =>
        assistantEntry([{ type: "text", text: pad(`Did routine work ${i}`, 250) }]),
      ),
      // Ten more tool calls (long script names, so the anchor index is large too), so the record is
      // genuinely over the 6000-char budget. The two early
      // ones above are still inside the twelve the extractor keeps, so their identifiers are in
      // the file and the budget is what decides whether they survive.
      ...Array.from({ length: 10 }, (_, i) =>
        assistantEntry([
          {
            type: "tool_use",
            name: "Bash",
            input: {
              command: pad(
                `node .playdreams/scripts/routine-step-${i}-long-script-name.mjs --check`,
                150,
              ),
            },
          },
        ]),
      ),
    ]),
  );
  await runWithHome(fakeHome, {
    root,
    hookInput: { transcript_path: join(projectDir, "s.jsonl") },
  });

  const { dated, notes } = outputs(root);
  assert.ok(dated.length <= MEMORY_BUDGET_CHARS, `daily log over budget: ${dated.length}`);
  assert.ok(notes.length <= MEMORY_BUDGET_CHARS, `session notes over budget: ${notes.length}`);
  assert.ok(dated.startsWith("<!-- precompact:auto"), "the write landed, it was not refused");
  assert.ok(!dated.includes(dropped), "precondition: the oldest entry was dropped to fit");

  const overflow = join(root, overflowPathFor(datedMemory(TODAY)));
  assert.ok(existsSync(overflow), "an over-budget write leaves a recoverable full record");
  assert.ok(
    readFileSync(overflow, "utf8").includes(dropped),
    "a fact pushed out by the budget must still be recoverable from the overflow file",
  );
  // And the identifier given EARLY in the long transcript still survives the bounded notes.
  assert.ok(
    (dated + notes).includes(".playdreams/scripts/memory-write.mjs"),
    "an early identifier must survive the budget",
  );
  const warnings = memoryWarnings(root);
  assert.ok(
    warnings.some((w) => w.includes("overflow:") && w.includes("--prune-overflow")),
    "SessionStart must announce the overflow",
  );
});
