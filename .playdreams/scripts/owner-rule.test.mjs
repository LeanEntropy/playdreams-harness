// OWNER DOMAIN RULES REACH THE OWNING AGENT. The owner's rule "keep the en-US 'Tap or slide two
// matching tiles' line" lived only in orchestrator memory; Dani never saw it and changed the live
// store text two days later. `owner-rule.mjs` records it as an ACTIVE owner constraint, replayed first
// in every dispatch of that persona (lib/owner-constraints.mjs), and the Stop nudge names the
// command whenever a turn saved such a rule only in memory or an insight.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFeedback } from "./lib/agent-feedback.mjs";
import { onStopNudge } from "./lib/correction-nudge.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { gatherSources } from "./memory-replay.mjs";
import { runOwnerRule } from "./owner-rule.mjs";

const RULE = "Keep the en-US store listing line 'Tap or slide two matching tiles' unchanged.";
const NOW = () => "2026-11-03T10:00:00.000Z";

test("the CLI adds an owner constraint once, lists it, and Dani's dispatch replay carries it", () => {
  const root = makeTempDir("pd-owner-rule-");
  assert.match(runOwnerRule(["--role", "dani", "--rule", RULE], root).text, /add OC-dani-1/);
  assert.match(
    runOwnerRule(["add", "--role", "dani", "--rule", RULE], root).text,
    /nothing written/,
  );
  assert.match(runOwnerRule(["list", "--role", "dani"], root).text, /OC-dani-1 {2}\[active\]/);
  assert.match(
    gatherSources("dani", { root, now: NOW() }).block,
    /Tap or slide two matching tiles/,
  );
  assert.match(
    runOwnerRule(["supersede", "OC-dani-1", "--role", "dani", "--rule", "New."], root).text,
    /OC-dani-2/,
  );
  assert.match(
    runOwnerRule(["remove", "OC-dani-2", "--role", "dani"], root).text,
    /remove OC-dani-2/,
  );
});

// Task 6.3 (agent base/role-layer plan 10.1): an added owner rule is also a human-direct feedback row.
test("an added rule writes one human-direct feedback row with the verbatim rule; a repeat none", () => {
  const root = makeTempDir("pd-owner-rule-fb-");
  runOwnerRule(["--role", "dani", "--rule", RULE], root);
  runOwnerRule(["--role", "dani", "--rule", RULE], root);
  const rows = readFeedback({ root });
  assert.equal(rows.length, 1);
  assert.deepEqual(
    [rows[0].role, rows[0].kind, rows[0].trust, rows[0].ref, rows[0].text],
    ["dani", "owner-rule", "human-direct", "OC-dani-1", RULE],
  );
});

test("the CLI refuses an unknown role, an empty or multi-line rule, and a verb with no id", () => {
  const root = makeTempDir("pd-owner-rule-cli-");
  assert.throws(() => runOwnerRule(["--role", "architect", "--rule", "x y z"], root), /--role/);
  assert.throws(() => runOwnerRule(["--role", "dani"], root), /--rule/);
  assert.throws(() => runOwnerRule(["--role", "dani", "--rule", "a\nb"], root), /one paragraph/);
  assert.throws(() => runOwnerRule(["remove", "--role", "dani"], root), /needs a constraint id/);
});

test("the Stop nudge names owner-rule.mjs for a rule saved only in memory, and not once it ran", () => {
  const root = makeTempDir("pd-owner-rule-nudge-");
  const write = {
    type: "tool_use",
    name: "Write",
    input: { file_path: "C:/u/.claude/projects/x/memory/store.md", content: RULE },
  };
  const ran = {
    type: "tool_use",
    name: "Bash",
    input: { command: `node .playdreams/scripts/owner-rule.mjs --role dani --rule "${RULE}"` },
  };
  const turn = (extra) => ({
    ok: true,
    text: "Saved.",
    writeTexts: [{ path: write.input.file_path, text: RULE }],
    commands: extra,
    dispatches: [],
  });
  const msg = onStopNudge({ session_id: "s1" }, { root, turn: turn([]) });
  assert.match(msg, /owner-rule\.mjs --role dani/);
  const after = onStopNudge({ session_id: "s2" }, { root, turn: turn([ran.input.command]) });
  assert.doesNotMatch(after, /owner-rule\.mjs/);
});
