// The stipple eval set: four 480x270 frames, exactly one with a white stippled far band. Built in
// memory and round-tripped through the PNG codec (no binary fixture ships), then auto-flagged.
import assert from "node:assert/strict";
import { test } from "node:test";
import { frameFlags } from "./flags.mjs";
import { addStipple, addSun, decodeOwnPng, encodePng, landscape } from "./png-testkit.mjs";

const w = 480;
const h = 270;
const frames = {
  "a-clean": landscape(w, h, 11),
  "b-sun": addSun(landscape(w, h, 12), w, 360, 45, 28),
  "c-far-band": addStipple(landscape(w, h, 13), w, [60, 30, 300, 100]),
  "d-lake": landscape(w, h, 14),
};

test("only the stippled frame is flagged (a bright sun and a flat lake are not)", () => {
  const flagged = [];
  for (const [id, px] of Object.entries(frames)) {
    const decoded = decodeOwnPng(encodePng(px, w, h));
    if (frameFlags(decoded.px, decoded.w, decoded.h).stippleFail) flagged.push(id);
  }
  assert.deepEqual(flagged, ["c-far-band"]);
});
