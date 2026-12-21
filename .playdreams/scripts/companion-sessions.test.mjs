import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { handleReply } from "./companion-serve.mjs";
import { deriveStatus, renderSessionBody, validateSession } from "./companion-sessions.mjs";
import {
  appendAgentEvent,
  appendReply,
  readAgentEvents,
  resolveFeedback,
} from "./decision-companion.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const CHOICE = {
  id: "hud-7",
  mode: "visual-choice",
  agent: "jen",
  title: "Combat HUD",
  question: "Which direction gives better combat readability?",
  options: [
    { id: "a", label: "Framed HUD", image: "art/hud-a.webp", sourceType: "generated-concept" },
    { id: "b", label: "Integrated HUD", image: "art/hud-b.webp", sourceType: "godot-capture" },
  ],
  rationale: "**why**",
  recommendation: "pick b",
};

test("validateSession: clean session yields no warnings; density rules warn", () => {
  assert.deepEqual(validateSession(CHOICE), []);
  const bad = {
    ...CHOICE,
    id: "x",
    question: "q".repeat(150),
    options: [
      ...CHOICE.options,
      { id: "c", label: "one two three four five six seven", image: "c.png", sourceType: "mockup" },
      { id: "d" }, // no image, no sourceType
    ],
  };
  const w = validateSession(bad);
  assert.ok(w.some((m) => m.includes("140 chars")));
  assert.ok(w.some((m) => m.includes("max 3")));
  assert.ok(w.some((m) => m.includes("6 words")));
  assert.ok(w.some((m) => m.includes("no image")));
});

test("deriveStatus: awaiting -> agent-working on reply -> done on ack", () => {
  const scope = "session:hud-7";
  assert.equal(deriveStatus(CHOICE, [], []), "awaiting-review");
  const replies = [{ ts: "2026-06-11T10:00:00Z", scope, ref: "a", verdict: "choose", comment: "" }];
  assert.equal(deriveStatus(CHOICE, replies, []), "agent-working");
  const acks = [{ ts: "2026-06-11T11:00:00Z", type: "ack", scope, message: "applied" }];
  assert.equal(deriveStatus(CHOICE, replies, acks), "done");
});

test("renderSessionBody visual-choice: choose controls, badges, pins, collapsed recommendation, ask composer", () => {
  const scope = "session:hud-7";
  const replies = [
    {
      ts: "1",
      scope,
      ref: "b",
      verdict: "",
      comment: "icon too similar",
      anchor: { x: 0.742, y: 0.186 },
    },
    { ts: "2", scope, ref: "ask", verdict: "", comment: "works on small phones?" },
  ];
  const ev = [{ ts: "3", type: "answer", scope, message: "yes, labels become icons below 720px" }];
  const html = renderSessionBody(CHOICE, { replies, agentEvents: ev });
  assert.match(html, /NEEDS YOUR ATTENTION|AGENT WORKING/);
  assert.equal((html.match(/data-v="choose"/g) || []).length, 2);
  assert.match(html, /src-badge st-godot-capture/);
  assert.match(html, /class="pin" style="left:74\.2%;top:18\.6%"/);
  assert.match(html, /open after you choose/);
  assert.match(html, /data-ref="ask"/);
  assert.match(html, /labels become icons/);
  assert.match(html, /data-v="neither"/);
});

test('session reply controls use a multi-line <textarea class="cm"> (control())', () => {
  const html = renderSessionBody(CHOICE, { replies: [] });
  assert.match(html, /<textarea class="cm"/, "session control() renders a multi-line textarea");
  assert.doesNotMatch(
    html,
    /<input class="cm"/,
    "session control() no longer uses a single-line input",
  );
});

// --- Phase 2b: deriveStatus / renderSessionBody consume the RESOLVED reply set ---
test("deriveStatus reads the resolved set: a withdrawn reply no longer flips status", () => {
  const scope = "session:hud-7";
  const raw = [
    { ts: "1", id: "r1", scope, ref: "a", verdict: "choose", comment: "" },
    { ts: "2", id: "r2", scope, ref: "a", amends: "r1", withdrawn: true },
  ];
  // Raw (unfolded) still has a reply -> agent-working. Resolved drops the root.
  assert.equal(deriveStatus(CHOICE, raw, []), "agent-working");
  assert.equal(
    deriveStatus(CHOICE, resolveFeedback(raw), []),
    "awaiting-review",
    "the withdrawn reply is folded out, so status is not stale",
  );
});

test("renderSessionBody over resolved replies: withdrawn absent, an amendment shows only its final text", () => {
  const scope = "session:hud-7";
  const raw = [
    { ts: "1", id: "r1", scope, ref: "b", verdict: "", comment: "first take" },
    { ts: "2", id: "r2", scope, ref: "b", amends: "r1", verdict: "", comment: "edited take" },
    { ts: "3", id: "r3", scope, ref: "a", verdict: "", comment: "drop me" },
    { ts: "4", id: "r4", scope, ref: "a", amends: "r3", withdrawn: true },
  ];
  const html = renderSessionBody(CHOICE, { replies: resolveFeedback(raw) });
  assert.match(html, /edited take/, "amendment's final content shows");
  assert.doesNotMatch(html, /first take/, "superseded content does not");
  assert.doesNotMatch(html, /drop me/, "withdrawn feedback does not render");
});

test("renderSessionBody playtest: embedded build + question blocks; ack banner on done", () => {
  const s = {
    id: "pt-1",
    mode: "playtest",
    agent: "civi",
    title: "First playable",
    question: "Is the jump fun?",
    play: { src: "export/web/index.html" },
    questions: [{ id: "fun", q: "Fun 1-5?", kind: "scale" }],
  };
  const ev = [
    {
      ts: "9",
      type: "ack",
      scope: "session:pt-1",
      message: "Tuned jump",
      appliedIn: "session pt-2",
    },
  ];
  const html = renderSessionBody(s, { replies: [], agentEvents: ev });
  assert.match(html, /play-frame/);
  assert.match(html, /data-ref="fun"/);
  assert.match(html, /✓ Tuned jump/);
  assert.match(html, /session pt-2/);
});

test("visual-choice option shows the in-context screen preview and the generation prompt", () => {
  const s = {
    id: "tile-1",
    mode: "visual-choice",
    agent: "jen",
    title: "Board tile",
    question: "Which tile reads best on the board?",
    options: [
      {
        id: "a",
        label: "Ruby",
        image: "art/tile-a.webp",
        sourceType: "generated-concept",
        context: "art/screen-board.png",
        contextLabel: "Board",
        prompt: "isometric ruby tile, flat key",
        generatedAt: "2026-06-13T08:15:00Z",
      },
    ],
  };
  const html = renderSessionBody(s, { replies: [] });
  assert.match(html, /class="in-context"/);
  assert.match(html, /class="ctx-img" src="\.\.\/\.\.\/\.\.\/art\/screen-board\.png"/);
  assert.match(html, /in context: Board/);
  assert.match(
    html,
    /<details class="gen-prompt"><summary>prompt<\/summary>/,
    "foldable prompt container",
  );
  assert.match(html, /isometric ruby tile/);
  assert.match(
    html,
    /class="gen-at">generated 2026-06-13 08:15/,
    "asset shows when it was generated",
  );
});

test("renderSessionBody shows the session's updated timestamp when present", () => {
  const html = renderSessionBody({ ...CHOICE, updatedAt: "2026-06-22T09:05:00Z" }, { replies: [] });
  assert.match(html, /updated 2026-06-22 09:05/);
});

test("anchor: handleReply passes it through; appendReply clamps + stores", async () => {
  const dir = makeTempDir("comp-");
  const path = join(dir, "replies.events");
  await handleReply(
    JSON.stringify({
      scope: "session:x",
      ref: "a",
      verdict: "choose",
      comment: "",
      anchor: { x: 1.4, y: -0.1 },
    }),
    path,
  );
  appendReply({ scope: "s", ref: "r", verdict: "", comment: "no anchor" }, path);
  const rows = readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.deepEqual(rows[0].anchor, { x: 1, y: 0 });
  assert.equal("anchor" in rows[1], false);
});

test("agent events: append validates type, round-trips", () => {
  const dir = makeTempDir("comp-ev-");
  const path = join(dir, "agent.events");
  appendAgentEvent(
    { type: "ack", agent: "jen", scope: "session:x", appliedIn: "round 8", message: "done" },
    path,
  );
  appendAgentEvent({ type: "answer", agent: "jen", scope: "session:x", message: "yes" }, path);
  assert.throws(() => appendAgentEvent({ type: "bogus", scope: "s" }, path));
  const rows = readAgentEvents(path);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].appliedIn, "round 8");
});
