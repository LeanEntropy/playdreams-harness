// The lesson-line grammar: what parses, what is ignored, and the per-message caps.
import assert from "node:assert/strict";
import { test } from "node:test";
import { claimKey, KB_SCOPES, KINDS, MARKER_RE, parseAgentLines } from "./agent-lesson-line.mjs";

const CLAIM =
  "Short tutorial levels keep new players, because a long first level hides the core loop.";

const line = (over = {}) => ({
  ...{ kind: null, scope: null, engine: null, ev: null, for: [], claim: CLAIM },
  ...over,
});

test("the short tag: ev= and for= in any order, or nothing", () => {
  const one = (tag) => parseAgentLines(`lesson: [${tag}] ${CLAIM}`).lessons;
  assert.deepEqual(one(""), [line()]);
  for (const ev of ["feature:f-12", "gate:B_gdd", "verify:f-12"])
    for (const tag of [`ev=${ev} for=shop,win-popup`, `for=shop for=win-popup godot ev=${ev}`]) {
      const engine = tag.includes("godot") ? "godot" : null;
      assert.deepEqual(one(tag), [line({ ev, engine, for: ["shop", "win-popup"] })], tag);
    }
});

test("the older kind and scope words, and `unproven`, are still read", () => {
  for (const kind of KINDS)
    for (const scope of KB_SCOPES) {
      const r = parseAgentLines(`lesson: [${kind} ${scope} UNPROVEN] ${CLAIM}`);
      assert.deepEqual(r.lessons, [line({ kind, scope })]);
    }
  const r = parseAgentLines(`lesson: [method universal ev=none] ${CLAIM} (Unproven)`);
  assert.deepEqual(r.lessons, [line({ kind: "method", scope: "universal" })]);
  for (const t of [`[unproven ev=gate:B_gdd] ${CLAIM}`, `[ev=gate:B_gdd] ${CLAIM} (unproven)`])
    assert.equal(parseAgentLines(`lesson: ${t}`).refused[0].reason, "unproven-with-ev", t);
});

test("bulleted and backticked lines parse", () => {
  for (const line of [
    `- lesson: [rule universal] ${CLAIM}`,
    `* \`lesson: [rule universal] ${CLAIM}\``,
    `> lesson: [rule universal] ${CLAIM}`,
  ])
    assert.equal(parseAgentLines(line).lessons[0]?.claim, CLAIM, line);
});

test("rejected shapes are ignored, never rewritten", () => {
  const bad = [
    `lesson: [lore universal] ${CLAIM}`,
    `lesson: [rule universal ev=edge:gate:B_gdd:pending>approved] ${CLAIM}`,
    `lesson: [rule universal ev=docs/x.md] ${CLAIM}`,
    `lesson: [rule universal] ${"a".repeat(301)}`,
    `lesson(jen): [rule universal] ${CLAIM}`,
    `lesson: rule universal ${CLAIM}`,
    `lesson: [ev=gate:A ev=gate:B] ${CLAIM}`,
    `lesson: [rule universal] ${CLAIM}\n  and it continues on the next line`,
  ];
  for (const t of bad) assert.deepEqual(parseAgentLines(t).lessons, [], t);
  assert.equal(parseAgentLines(`lesson: [rule universal] ${"a".repeat(300)}`).lessons.length, 1);
});

test("at most 3 lessons and 3 marks per message, counted separately; duplicates collapse", () => {
  const lessons = [1, 2, 3, 4].map(
    (n) => `lesson: [rule universal] Claim number ${n} holds on any game.`,
  );
  const marks = [
    "used: fk-civi-rule-abc",
    "used: L-20261026-aa11bb",
    "wrong: fk-jen-rule-x ev=feature:f-1 — the palette rule broke on dark maps",
    "used: fk-dani-rule-z",
  ];
  const r = parseAgentLines([...lessons, ...marks].join("\n"));
  assert.equal(r.lessons.length, 3);
  assert.equal(r.marks.length, 3);
  const six = parseAgentLines([...marks.slice(0, 3), ...lessons.slice(0, 3)].join("\n"));
  assert.equal(six.lessons.length + six.marks.length, 6);
  const dup = parseAgentLines(
    `lesson: [rule universal] ${CLAIM}\nlesson: [pitfall genre]   ${CLAIM.toUpperCase()}`,
  );
  assert.equal(dup.lessons.length, 1);
});

test("marks: used parses; wrong is `<id> <reason>`, for memory, log sections and shared records", () => {
  assert.deepEqual(parseAgentLines("used: fk-civi-rule-0123456789").marks, [
    { mark: "used", id: "fk-civi-rule-0123456789" },
  ]);
  for (const t of [
    "M-jen-0a1b2c the icon has text",
    "- wrong: LOG-civi-0a1b2c3d: moved to the map",
  ]) {
    const [m] = parseAgentLines(t.startsWith("-") ? t : `wrong: ${t}`).marks;
    assert.equal(m.mark, "wrong", t);
    assert.match(m.reason, /^(the icon has text|moved to the map)$/);
  }
  const at = parseAgentLines("wrong: M-jen-0a1b2c@3 — stale").marks[0];
  assert.deepEqual(at, { mark: "wrong", id: "M-jen-0a1b2c", rev: "3", reason: "stale" });
  for (const t of ["fk-x-rule-1", "fk-x-rule-1 ev=feature:f-2", "that was a bad idea"])
    assert.deepEqual(parseAgentLines(`wrong: ${t}`).marks, [], t);
  const w = parseAgentLines(
    "wrong: fk-x-rule-1 ev=feature:f-2 — it broke the boss fight pacing",
  ).marks;
  assert.equal(w[0].mark, "wrong");
  assert.equal(w[0].ev, "feature:f-2");
  assert.equal(w[0].reason, "it broke the boss fight pacing");
});

test("marks: moved takes a local L- id only", () => {
  assert.deepEqual(parseAgentLines("- moved: L-20261026-abcdef").marks, [
    { mark: "moved", id: "L-20261026-abcdef" },
  ]);
  assert.deepEqual(parseAgentLines("moved: fk-civi-rule-0123456789").marks, []);
  assert.deepEqual(parseAgentLines("moved: L-20261026-abcdef extra words").marks, []);
  assert.ok(MARKER_RE.test("moved: L-20261026-abcdef"));
});

test("control characters are stripped and the scan is capped", () => {
  const r = parseAgentLines(
    `lesson: [rule universal] Keep\u0007 hit stops under 80 ms so combat reads as snappy.`,
  );
  assert.equal(r.lessons[0].claim, "Keep hit stops under 80 ms so combat reads as snappy.");
  const far = `${"x".repeat(70 * 1024)}\nlesson: [rule universal] ${CLAIM}`;
  assert.deepEqual(parseAgentLines(far).lessons, []);
});

test("claimKey ignores whitespace, case and trailing punctuation; the marker pre-check", () => {
  assert.equal(claimKey("  Keep it   SHORT.  "), claimKey("keep it short"));
  assert.ok(MARKER_RE.test(`done\n- lesson: [rule universal] ${CLAIM}`));
  assert.ok(!MARKER_RE.test("no markers here, just a lesson mention"));
});
