// THE CORRECTION NUDGE AT STOP. A main-session turn that saved a memory or insight entry in Jen's,
// Civi's or Dani's domain gets ONE advisory line naming the owning persona and the commands that reach
// them. Advisory: never a block, once per entry per session.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { correctionEntries, onStopNudge } from "./correction-nudge.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import { readTurn } from "./turn-tail.mjs";

const GROWTH_RULE =
  "Owner rule: keep the en-US store listing line 'Tap or slide two matching tiles' unchanged.";
const rec = (o) => `${JSON.stringify(o)}\n`;
const user = (text) => rec({ type: "user", message: { content: [{ type: "text", text }] } });
const assistant = (content) => rec({ type: "assistant", message: { content } });
const memWrite = (text) => ({
  type: "tool_use",
  name: "Write",
  input: { file_path: "C:/Users/u/.claude/projects/x/memory/store-line.md", content: text },
});
const insightCmd = (text) => ({
  type: "tool_use",
  name: "Bash",
  input: { command: `node .playdreams/scripts/harness-insights.mjs friction "${text}"` },
});

function transcript(...lines) {
  const dir = makeTempDir("pd-nudge-");
  mkdirSync(dir, { recursive: true });
  const p = join(dir, "s1.jsonl");
  writeFileSync(p, user("keep that store line, do not change it") + lines.join(""));
  return { root: dir, path: p };
}
const payload = (path, last) => ({
  session_id: "s1",
  transcript_path: path,
  last_assistant_message: last,
});

test("a growth-domain memory write yields one advisory line naming Dani", () => {
  const t = transcript(
    assistant([memWrite(GROWTH_RULE)]),
    assistant([{ type: "text", text: "Saved." }]),
  );
  assert.deepEqual(
    correctionEntries(readTurn(t.path)).map((e) => [e.kind, e.owner]),
    [["memory", "dani"]],
  );
  const msg = onStopNudge(payload(t.path, "Saved."), { root: t.root });
  assert.match(msg, /^\[owner-rule\] Dani .*agent-memory\.mjs add --role dani .*--quote/);
  assert.equal(msg.split("\n").length, 1);
  assert.equal(onStopNudge(payload(t.path, "Saved."), { root: t.root }), "", "once per entry");
});

test("an insight command is an entry too; a turn that already told the persona gets no line", () => {
  const told = (cmd) => ({
    type: "tool_use",
    name: "Bash",
    input: { command: `node .playdreams/scripts/${cmd} --role dani --rule "x"` },
  });
  const nudge = (...calls) => {
    const t = transcript(assistant([insightCmd(GROWTH_RULE), ...calls]));
    assert.equal(correctionEntries(readTurn(t.path))[0].kind, "insight");
    return onStopNudge(payload(t.path, "Saved."), { root: t.root });
  };
  assert.match(nudge(), /Dani/);
  assert.equal(nudge(told("agent-memory.mjs add")), "");
  assert.equal(nudge(told("owner-rule.mjs")), "");
});

test("no domain, no nudge; nothing shown while a gate blocks", () => {
  const t = transcript(assistant([memWrite("Remember to run the tests before pushing.")]));
  assert.equal(onStopNudge(payload(t.path, "ok"), { root: t.root }), "");
  const g = transcript(assistant([memWrite(GROWTH_RULE)]));
  assert.equal(onStopNudge(payload(g.path, "ok"), { root: g.root, canShow: false }), "");
});
