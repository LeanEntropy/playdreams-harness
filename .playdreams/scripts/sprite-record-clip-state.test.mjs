// S7 (plan 2026-11-20 §6.2, §6.5): "Add state from clip". A Gallery clip becomes a new state of the
// sprite: extracted at `sampledFps` through the existing importer (injected here, no ffmpeg), the
// frames between in and out selected, and the record saved into the tab's edit target. A second
// state from a second clip leaves the first exactly as it was.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { clipWorkspace } from "./lib/sprite-clip-state-testkit.mjs";
import { HDR, workspace } from "./lib/sprite-workspace-testkit.mjs";

const JSON_REL = "art/sprites/sparrow/sparrow.sprite.json";
const read = (s) => JSON.parse(readFileSync(join(s.L.a, JSON_REL), "utf8"));

async function addState(s, body) {
  const add = await s.api("POST", "sprite/add-state", body, { [HDR]: s.idA });
  assert.equal(add.status, 202, JSON.stringify(add.json));
  const status = await s.api(
    "GET",
    `sprite/state-status?characterId=sparrow&actionId=${add.json.actionId}`,
  );
  assert.equal(status.json.state, "done", JSON.stringify(status.json));
  const done = await s.api(
    "POST",
    "sprite/state/finish",
    { characterId: "sparrow", actionId: add.json.actionId },
    { [HDR]: s.idA },
  );
  assert.equal(done.status, 200, JSON.stringify(done.json));
  return { add: add.json, done: done.json };
}

test("a new state from a clip carries source.ref, inSec, outSec and sampledFps; its frames join the pool", async () => {
  const s = await clipWorkspace(workspace());
  const { add, done } = await addState(s, {
    characterId: "sparrow",
    clipId: s.clips.fly,
    name: "fly",
    inSec: 0.25,
    outSec: 0.75,
    sampledFps: 8,
  });
  assert.equal(add.state, "fly");
  assert.equal(done.path, JSON_REL);
  const doc = read(s);
  const fly = doc.states.find((x) => x.name === "fly");
  assert.ok(fly.source, "the state names its clip");
  assert.equal(doc.sources[fly.source.ref].path, "art/ui/wip/fly/clip.mp4");
  assert.deepEqual([fly.source.inSec, fly.source.outSec, fly.source.sampledFps], [0.25, 0.75, 8]);
  assert.equal(fly.frames.length, 5, "frames 3..7 of the 8 fps extraction lie between in and out");
  for (const e of fly.frames) assert.ok(doc.frames[e.frame], "every state frame is in the pool");
  assert.equal(fly.frames[0].durationMs, 125);
  const missing = await s.api("POST", "sprite/add-state", {
    characterId: "sparrow",
    clipId: s.clips.fly,
  });
  assert.equal(missing.json.code, "EDIT_TARGET_REQUIRED");
});

test("a second state from a second clip keeps the first state, its source and its frames unchanged", async () => {
  const s = await clipWorkspace(workspace());
  await addState(s, {
    characterId: "sparrow",
    clipId: s.clips.fly,
    name: "fly",
    inSec: 0,
    outSec: 0.5,
    sampledFps: 8,
  });
  const first = read(s);
  const flyBefore = first.states.find((x) => x.name === "fly");
  await addState(s, {
    characterId: "sparrow",
    clipId: s.clips.hop,
    name: "hop",
    inSec: 0.125,
    outSec: 0.5,
    sampledFps: 8,
  });
  const doc = read(s);
  assert.deepEqual(
    doc.states.find((x) => x.name === "fly"),
    flyBefore,
  );
  assert.deepEqual(doc.sources[flyBefore.source.ref], first.sources[flyBefore.source.ref]);
  for (const e of flyBefore.frames) assert.deepEqual(doc.frames[e.frame], first.frames[e.frame]);
  const hop = doc.states.find((x) => x.name === "hop");
  assert.notEqual(hop.source.ref, flyBefore.source.ref);
  assert.equal(doc.sources[hop.source.ref].path, "art/ui/wip/hop/clip.mp4");
  assert.deepEqual([hop.source.inSec, hop.source.outSec], [0.125, 0.5]);
  assert.equal(doc.rev, first.rev + 1);
});
