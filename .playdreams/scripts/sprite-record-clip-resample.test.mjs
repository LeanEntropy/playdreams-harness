// S8 (plan 2026-11-20 §6.6): picking a clip opens the sprite editor at once. state-from-clip with no
// character makes the sprite and its state, extracting at the clip's native fps; its progress is the
// state's status; an over-long clip asks for in/out first. "Re-sample at N fps" re-extracts the take
// in place under the record's If-Match and keeps the selected frames where their times map.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { clipWorkspace } from "./lib/sprite-clip-state-testkit.mjs";
import { HDR, workspace } from "./lib/sprite-workspace-testkit.mjs";
import { readSelection } from "./sprite-studio-selection.mjs";

const JSON_REL = "art/sprites/fly/fly.sprite.json";
const read = (s) => JSON.parse(readFileSync(join(s.L.a, JSON_REL), "utf8"));
const status = (s, actionId) =>
  s.api("GET", `sprite/state-status?characterId=fly&actionId=${actionId}`);
const finish = (s, actionId) =>
  s.api("POST", "sprite/state/finish", { characterId: "fly", actionId }, { [HDR]: s.idA });

test("state-from-clip with no character creates the sprite and its state at the clip's native fps", async () => {
  const s = await clipWorkspace(workspace(), { character: false });
  const r = await s.api(
    "POST",
    "sprite/state-from-clip",
    { clipId: s.clips.fly },
    { [HDR]: s.idA },
  );
  assert.equal(r.status, 202, JSON.stringify(r.json));
  assert.deepEqual([r.json.characterId, r.json.state, r.json.jsonRel], ["fly", "fly", JSON_REL]);
  assert.equal(s.calls[0].fps, 30, "the probe's native rate");
  const st = await status(s, r.json.actionId);
  assert.equal(st.json.state, "done");
  const done = await finish(s, r.json.actionId);
  assert.equal(done.status, 200, JSON.stringify(done.json));
  const doc = read(s);
  assert.equal(doc.states[0].name, "fly");
  assert.equal(doc.states[0].frames.length, 38, "the whole 1.25 s clip at 30 fps");
  assert.equal(doc.states[0].source.sampledFps, 30);
});

test("an over-long clip is refused with the prefilled in/out; with in/out it opens", async () => {
  const s = await clipWorkspace(workspace(), { character: false, durationS: 40, native: 30 });
  const long = await s.api(
    "POST",
    "sprite/state-from-clip",
    { clipId: s.clips.fly },
    { [HDR]: s.idA },
  );
  assert.equal(long.status, 409);
  assert.equal(long.json.code, "CLIP_TOO_LONG");
  assert.deepEqual(
    [long.json.sampling.fps, long.json.sampling.frames, long.json.sampling.outSec],
    [30, 1200, 34.1],
  );
  assert.equal(s.calls.length, 0, "nothing was queued");
  const ok = await s.api(
    "POST",
    "sprite/state-from-clip",
    { clipId: s.clips.fly, inSec: 0, outSec: 1, sampledFps: 2 },
    { [HDR]: s.idA },
  );
  assert.equal(ok.status, 202, JSON.stringify(ok.json));
});

test("re-sample re-extracts the take in place under the record's If-Match; selected frames stay where their times map", async () => {
  const s = await clipWorkspace(workspace(), { character: false });
  const r = await s.api(
    "POST",
    "sprite/state-from-clip",
    { clipId: s.clips.fly, inSec: 0.2, outSec: 0.6 },
    { [HDR]: s.idA },
  );
  await finish(s, r.json.actionId);
  const before = read(s);
  const oldSel = readSelection(s.ctx.root, {
    characterId: "fly",
    actionId: r.json.actionId,
    checkoutId: s.idA,
  });
  assert.equal(before.states[0].frames.length, 13);
  const body = { characterId: "fly", actionId: r.json.actionId, fps: 12 };
  const noRev = await s.api("POST", "sprite/resample", body, { [HDR]: s.idA });
  assert.equal(noRev.status, 400);
  const stale = await s.api("POST", "sprite/resample", body, { [HDR]: s.idA, "if-match": "5" });
  assert.equal(stale.status, 409);
  const go = await s.api("POST", "sprite/resample", body, {
    [HDR]: s.idA,
    "if-match": String(before.rev),
  });
  assert.equal(go.status, 202, JSON.stringify(go.json));
  assert.equal(s.calls.at(-1).fps, 12);
  assert.equal(s.calls.at(-1).lineage.path, "art/ui/wip/fly/clip.mp4", "the same source clip");
  assert.equal((await status(s, r.json.actionId)).json.state, "done");
  const done = await finish(s, r.json.actionId);
  assert.equal(done.status, 200, JSON.stringify(done.json));
  assert.deepEqual(done.json.unmapped, []);
  const doc = read(s);
  assert.equal(doc.rev, before.rev + 1);
  const fly = doc.states[0];
  assert.equal(fly.source.sampledFps, 12);
  assert.equal(fly.frames.length, before.states[0].frames.length, "no selected frame was lost");
  // The store selection, in clean-frame numbers of each extraction: old at 30 fps, new at 12.
  const oldTimes = oldSel.frames.map((n) => (n - 1) / 30);
  const newSel = readSelection(s.ctx.root, {
    characterId: "fly",
    actionId: r.json.actionId,
    checkoutId: s.idA,
  });
  const newTimes = newSel.frames.map((n) => (n - 1) / 12);
  for (const [i, t] of newTimes.entries())
    assert.ok(Math.abs(t - oldTimes[i]) <= 1 / 24 + 1e-9, `${t} vs ${oldTimes[i]}`);
  assert.deepEqual(Object.keys(doc.sources), Object.keys(before.sources), "the same source");
});
