// The answer point: the main session answered a single-domain question itself, with no dispatch to
// the owner. Plus the Stop surfacing line, once per session per domain.
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { checkAnswer, onStopRoute } from "./domain-answer-check.mjs";
import { recordRoute } from "./domain-route.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const ART =
  "For the main menu I'd go with this art direction: a muted colour palette and soft light.";
const turn = (over = {}) => ({ ok: true, text: ART, dispatches: [], userText: "Ideas?", ...over });
const main = { session_id: "s1" };

test("an art answer with no Jen dispatch -> event (answer, art, jen, main)", () => {
  assert.deepEqual(checkAnswer(main, { track: "orchestrator", turn: turn() }), {
    point: "answer",
    domain: "art",
    owner: "jen",
    actor: "main",
  });
  // last_assistant_message is preferred over the transcript text
  const p = { ...main, last_assistant_message: ART };
  assert.equal(checkAnswer(p, { track: "orchestrator", turn: turn({ text: "" }) }).domain, "art");
});

test("silent: after a Task(jen), with /jen adopted, on an override, multi-domain, unreadable tail", () => {
  const silent = [
    [{ track: "orchestrator", turn: turn({ dispatches: ["jen"] }) }, "dispatched to jen"],
    [{ track: "jen", turn: turn() }, "/jen adopted"],
    [{ track: "orchestrator", turn: turn({ userText: "Just answer it yourself." }) }, "override"],
    [
      { track: "orchestrator", turn: turn({ text: `${ART} Also the game design document.` }) },
      "multi-domain",
    ],
    [{ track: "orchestrator", turn: turn({ ok: false }) }, "unreadable tail"],
    [{ track: "orchestrator", turn: turn({ text: "Refactored the loader." }) }, "no domain"],
  ];
  for (const [opts, why] of silent) assert.equal(checkAnswer(main, opts), null, why);
  // a Civi persona answering an art question is still a miss
  assert.equal(checkAnswer(main, { track: "civi", turn: turn() }).actor, "civi");
});

test("reads dispatches and the user text from a real transcript tail", () => {
  const root = makeTempDir("dac-");
  try {
    const tp = join(root, "t.jsonl");
    const rec = (r) => JSON.stringify(r);
    const user = (text) => rec({ type: "user", message: { content: [{ type: "text", text }] } });
    const asst = (content) => rec({ type: "assistant", message: { content } });
    writeFileSync(
      tp,
      [
        user("old"),
        asst([{ type: "tool_use", name: "Task", input: { subagent_type: "jen" } }]),
        user("What palette for the menu?"),
        asst([{ type: "text", text: ART }]),
      ].join("\n"),
    );
    const p = { ...main, transcript_path: tp };
    assert.equal(
      checkAnswer(p, { track: "orchestrator" }).owner,
      "jen",
      "old dispatch not counted",
    );
    writeFileSync(
      tp,
      [
        user("What palette for the menu?"),
        asst([{ type: "tool_use", name: "Agent", input: { subagent_type: "Jen" } }]),
        asst([{ type: "text", text: ART }]),
      ].join("\n"),
    );
    assert.equal(checkAnswer(p, { track: "orchestrator" }), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("onStopRoute: records the answer and shows one line; held while a gate blocks", () => {
  const root = makeTempDir("dac-");
  try {
    const rows = [];
    const append = (kind, data) => rows.push({ kind, ...data });
    const base = { root, track: "orchestrator", append };
    recordRoute(
      { point: "write", domain: "art", owner: "jen", actor: "main" },
      { root, session: "s1", append },
    );
    assert.equal(onStopRoute(main, { ...base, turn: turn(), canShow: false }), "");
    assert.equal(rows.length, 2, "the answer event is recorded even when the line is held");
    const line = onStopRoute(main, { ...base, turn: turn({ text: "ok" }), canShow: true });
    assert.match(line, /art work was done outside Jen 2× this session/);
    assert.equal(onStopRoute(main, { ...base, turn: turn({ text: "ok" }), canShow: true }), "");
    assert.equal(onStopRoute(null, { ...base, canShow: true }), "");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
