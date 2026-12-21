// THE EXPLICIT "NO EVIDENCE" MARKER. The doctrine says a lesson without evidence "travels labelled
// unproven", so writers put `unproven` in the tag (or `ev=none`, or a trailing "(unproven)"). Each
// parses as a line with no ev=; beside a real ev= it is a contradiction and is refused. A tag with no
// scope is refused as `missing-scope`, never as a generic bad tag.
import assert from "node:assert/strict";
import { test } from "node:test";
import { NEUTRAL, project, stage } from "./agent-lesson.fixtures.test.mjs";
import { parseAgentLines, REFUSAL_REASONS } from "./agent-lesson-line.mjs";
import { agentCandidates } from "./agent-lesson-store.mjs";

const CLAIM =
  "Short tutorial levels keep new players, because a long first level hides the core loop.";
const one = (line) => parseAgentLines(line);

test("`unproven` in the tag parses as a line with no ev=, in any case and beside an engine", () => {
  const plain = one(`lesson: [rule universal] ${CLAIM}`).lessons;
  for (const tag of [
    "rule universal unproven",
    "rule universal UNPROVEN",
    "rule universal Unproven",
  ])
    assert.deepEqual(one(`lesson: [${tag}] ${CLAIM}`).lessons, plain, tag);
  for (const tag of ["pitfall genre godot unproven", "pitfall genre unproven godot"])
    assert.deepEqual(one(`lesson: [${tag}] ${CLAIM}`).lessons, [
      { kind: "pitfall", scope: "genre", engine: "godot", ev: null, claim: CLAIM },
    ]);
});

test("ev=none is the same marker as `unproven`", () => {
  const r = one(`lesson: [method universal ev=none] ${CLAIM}`);
  assert.deepEqual(r.refused, []);
  assert.deepEqual(r.lessons, [
    { kind: "method", scope: "universal", engine: null, ev: null, claim: CLAIM },
  ]);
  assert.equal(one(`lesson: [method universal EV=None] ${CLAIM}`).lessons.length, 1);
});

test("a trailing (unproven) is stripped from the claim and marks the line unproven", () => {
  const r = one(`lesson: [method universal ev=none] ${CLAIM} (unproven)`);
  assert.equal(r.lessons[0].claim, CLAIM);
  assert.equal(r.lessons[0].ev, null);
  assert.equal(one(`lesson: [rule universal] ${CLAIM} (Unproven)`).lessons[0].claim, CLAIM);
});

test("unproven beside a real ev= is refused as unproven-with-ev", () => {
  for (const line of [
    `lesson: [rule universal unproven ev=feature:f-1] ${CLAIM}`,
    `lesson: [rule universal ev=feature:f-1 unproven] ${CLAIM}`,
    `lesson: [rule universal ev=none ev=gate:B_gdd] ${CLAIM}`,
    `lesson: [rule universal ev=feature:f-1] ${CLAIM} (unproven)`,
  ]) {
    const r = one(line);
    assert.deepEqual(r.lessons, [], line);
    assert.deepEqual(
      r.refused.map((x) => x.reason),
      ["unproven-with-ev"],
      line,
    );
  }
  assert.ok(REFUSAL_REASONS.includes("unproven-with-ev"));
});

test("a tag without a scope is refused as missing-scope; a wrong scope stays unknown-scope", () => {
  for (const tag of ["rule unproven", "rule", "rule ev=feature:f-1", "rule godot", "rule ev=none"])
    assert.deepEqual(
      one(`lesson: [${tag}] ${CLAIM}`).refused.map((x) => x.reason),
      ["missing-scope"],
      tag,
    );
  assert.deepEqual(
    one(`lesson: [rule planet] ${CLAIM}`).refused.map((x) => x.reason),
    ["unknown-scope"],
  );
  assert.ok(REFUSAL_REASONS.includes("missing-scope"));
});

test("the field shapes from the persona evals: three parse, the scope-less one is refused", () => {
  const lines = [
    `lesson: [rule universal unproven] ${CLAIM}`,
    "lesson: [pitfall universal unproven] Name the fail state before tuning, because otherwise tuning chases noise.",
    `lesson: [rule unproven] ${CLAIM}`,
    "lesson: [method universal ev=none] Greybox the loop first, because art hides a dull loop. (unproven)",
  ];
  const r = parseAgentLines(lines.join("\n"));
  assert.equal(r.lessons.length, 3);
  assert.deepEqual(
    r.refused.map((x) => x.reason),
    ["missing-scope"],
  );
});

test("an unproven-tagged line stages with proof `unproven`", async () => {
  const root = project({ feature: { id: "f-1", status: "done" }, engine: { engine: "godot" } });
  await stage(root, `lesson: [method universal unproven] ${NEUTRAL}`);
  const [c] = agentCandidates(root);
  assert.ok(c, "staged");
  assert.equal(c.proof, "unproven");
});
