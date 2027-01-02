// S8 (plan 2026-11-20 rule 11, §11): a tap in "Open from gallery" opens the item at once — no load
// form above the list. Only a guessed or missing grid, or a clip over 1024 frames at its own rate,
// asks first, in a small modal anchored at the tapped tile; the tile list never scrolls.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  anchorPosition,
  clipSampling,
  placeAnchor,
  renderLoadForm,
  renderPicker,
  tapPlan,
} from "./open-picker.js";

const clip = {
  id: "a-1",
  kind: "clip",
  name: "before_climb.mp4",
  path: "art/ui/wip/leaderboard-redesign/before_climb.mp4",
};

test("tapping a clip opens it with no form; a recorded sheet, a frame set and a still open too", () => {
  assert.equal(tapPlan(clip, { kind: "clip", fps: 30, frames: 150, durationSec: 5 }), "open");
  assert.equal(tapPlan(clip, {}), "open", "no probe: open at once, the server decides the rate");
  assert.equal(tapPlan({ id: "s", kind: "sheet" }, { columns: 6, rows: 5, frames: 29 }), "open");
  assert.equal(tapPlan({ id: "q", kind: "sequence" }, {}), "open");
  assert.equal(tapPlan({ id: "i", kind: "image" }, {}), "open");
  assert.doesNotMatch(renderPicker(), /op-panel/, "no load strip above the list");
});

test("an over-long clip and a guessed or missing grid ask first, prefilled", () => {
  const det = { kind: "clip", fps: 30, frames: 2000, durationSec: 66.667 };
  assert.equal(tapPlan(clip, det), "modal");
  assert.equal(tapPlan({ id: "s", kind: "sheet" }, { guessed: true }), "modal");
  assert.equal(tapPlan({ id: "s", kind: "sheet" }, { manual: true }), "modal");
  const s = clipSampling(det);
  assert.deepEqual([s.fps, s.frames, s.overLong, s.inSec, s.outSec], [30, 2000, true, 0, 34.1]);
  const html = renderLoadForm(clip, { ...det, sampling: s });
  assert.match(html, /name="inSec"[^>]*value="0"/);
  assert.match(html, /name="outSec"[^>]*value="34.1"/);
  assert.match(html, /name="sampledFps"[^>]*value="30"/);
  assert.match(html, /2000 frames at 30 fps is more than 1024/);
  assert.equal(clipSampling({ fps: 120, durationSec: 2 }).fps, 60);
});

function fakeDom() {
  const made = [];
  const el = () => {
    const e = {
      style: {},
      attrs: {},
      children: [],
      innerHTML: "",
      setAttribute: (k, v) => (e.attrs[k] = v),
      querySelector: () => null,
    };
    made.push(e);
    return e;
  };
  const modal = {
    children: [],
    getBoundingClientRect: () => ({
      left: 100,
      top: 50,
      width: 800,
      height: 600,
      right: 900,
      bottom: 650,
    }),
    querySelector: (sel) =>
      sel === "#op-anchor" ? (modal.children.find((c) => c.id === "op-anchor") ?? null) : null,
    appendChild: (c) => modal.children.push(c),
  };
  let scrollWrites = 0;
  const list = {
    get scrollTop() {
      return 900;
    },
    set scrollTop(_) {
      scrollWrites++;
    },
  };
  return { doc: { createElement: el }, modal, list, made, scrollWrites: () => scrollWrites };
}

test("the modal is positioned from the tapped tile's rect and the list's scroll is untouched", () => {
  const d = fakeDom();
  const tile = {
    getBoundingClientRect: () => ({
      left: 420,
      top: 430,
      right: 540,
      bottom: 560,
      width: 120,
      height: 130,
    }),
    scrollIntoView: () => assert.fail("never scroll the tile into view"),
  };
  const box = placeAnchor({ modal: d.modal, tile, html: renderLoadForm(clip, {}), doc: d.doc });
  assert.equal(box.id, "op-anchor");
  assert.deepEqual(
    [box.style.left, box.style.top],
    ["320px", "96px"],
    "above the tile: no room below",
  );
  assert.equal(d.modal.children.length, 1, "inside the picker, not above the list");
  assert.equal(d.list.scrollTop, 900);
  assert.equal(d.scrollWrites(), 0);
  placeAnchor({ modal: d.modal, tile, html: "<p>again</p>", doc: d.doc });
  assert.equal(d.modal.children.length, 1, "one modal, reused");
  assert.deepEqual(
    anchorPosition(
      { left: 110, top: 60, bottom: 160 },
      { left: 100, top: 50, width: 800, height: 600 },
    ),
    { left: 10, top: 114 },
  );
});
