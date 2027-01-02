import assert from "node:assert/strict";
import { test } from "node:test";
import { walkVerdict } from "../local-launch-smoke.mjs";
import { waitForContent } from "./launch-wait.mjs";

const blank = { isBlank: true };
const full = { isBlank: false };

async function walk({ pictures, limitMs = 100, dies = Infinity, first = blank }) {
  let time = 0;
  let looks = 0;
  const walked = [{ label: "hud", ...first }];
  await waitForContent({
    walked,
    alive: () => looks < dies,
    look: () => pictures[Math.min(looks++, pictures.length - 1)],
    limitMs,
    everyMs: 10,
    sleep: async (ms) => {
      time += ms;
    },
    now: () => time,
  });
  return { looks, ok: walkVerdict(walked).ok };
}

test("a game that loads longer than the walk passes once its screen is there", async () => {
  assert.deepEqual(await walk({ pictures: [blank, null, blank, full] }), { looks: 4, ok: true });
});

test("a screen that stays blank fails at the limit", async () => {
  assert.deepEqual(await walk({ pictures: [blank] }), { looks: 10, ok: false });
});

test("no more waiting once the app is gone, and none when the screen was fine", async () => {
  assert.deepEqual(await walk({ pictures: [blank], dies: 2 }), { looks: 2, ok: false });
  assert.deepEqual(await walk({ pictures: [blank], first: full }), { looks: 0, ok: true });
});
