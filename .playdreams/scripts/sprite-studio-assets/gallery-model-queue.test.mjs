// The automatic thumbnail queue's pure parts (gallery-model-queue.js): which cards are still owed a
// thumbnail, and the per-browser on/off switch (off by default).
import assert from "node:assert/strict";
import { test } from "node:test";
import { modelTileMedia } from "./gallery-model.js";
import { pendingCards, queueEnabled, setQueueEnabled } from "./gallery-model-queue.js";

const card = (ds, hasThumb = false) => ({
  dataset: ds,
  parentElement: { querySelector: () => (hasThumb ? {} : null) },
});
const grid = (cards) => ({ querySelectorAll: () => cards });

test("owed cards: a complete version, no thumbnail yet, not failed", () => {
  const ok = card({ modelPath: "p-1", modelSha: "a", modelRev: "r" });
  const cards = [
    ok,
    card({ modelPath: "p-2", modelSha: "b", modelRev: "" }),
    card({ modelPath: "p-3", modelSha: "c", modelRev: "r" }, true),
    card({ modelPath: "p-4", modelSha: "d", modelRev: "r" }),
  ];
  assert.deepEqual(
    pendingCards(grid(cards), new Set(["d"])).map((c) => c.pathId),
    ["p-1"],
  );
});

test("only a card with no thumbnail names its version", () => {
  const it = { pathId: "p-1", sha256: "a".repeat(64), rev: "r1" };
  assert.match(modelTileMedia(it), /data-model-sha="a{64}"/);
  assert.doesNotMatch(modelTileMedia({ ...it, thumb: "b".repeat(64) }), /data-model-sha/);
});

test("the queue is off until switched on", () => {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
  };
  assert.equal(queueEnabled(), false);
  setQueueEnabled(true);
  assert.equal(queueEnabled(), true);
  setQueueEnabled(false);
  assert.equal(queueEnabled(), false);
});
