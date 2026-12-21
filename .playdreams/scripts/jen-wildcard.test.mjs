import assert from "node:assert/strict";
import { test } from "node:test";
import { capacity, DEFAULT_FACETS, draw, FACET_ORDER } from "./jen-wildcard.mjs";

test("the corpus matches the source sizes", () => {
  assert.equal(capacity("domain"), 10);
  assert.equal(capacity("strategy"), 24);
  assert.equal(capacity("camera"), 16);
});

test("the same seed replays the same draw; a different seed differs", () => {
  const a = draw(4, DEFAULT_FACETS, 20260926);
  assert.deepEqual(draw(4, DEFAULT_FACETS, 20260926), a);
  assert.notDeepEqual(draw(4, DEFAULT_FACETS, 7), a);
});

test("spread is enforced: no repeated facet value, one card per cluster", () => {
  const cards = draw(10, FACET_ORDER, 1);
  for (const f of [...FACET_ORDER, "cluster"])
    assert.equal(new Set(cards.map((c) => c[f])).size, 10, `${f} repeated`);
  assert.deepEqual(
    cards.map((c) => c.label),
    ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"],
  );
});

test("impossible draws fail loudly", () => {
  assert.throws(() => draw(0, DEFAULT_FACETS, 1), /at least 1/);
  assert.throws(() => draw(11, ["domain"], 1), /exceeds/);
  assert.throws(() => draw(2, ["colour"], 1), /unknown facet/);
  assert.throws(() => draw(2, [], 1), /at least one facet/);
});
