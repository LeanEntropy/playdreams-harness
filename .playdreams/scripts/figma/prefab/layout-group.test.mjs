import assert from "node:assert/strict";
import { test } from "node:test";
import {
  alignFactor,
  estimateTextWidth,
  LAYOUT_GUIDS,
  layoutChildren,
  parseLayoutGroup,
  TEXT_WIDTH_K,
} from "./layout-group.mjs";

const near = (a, b, eps = 0.02) => Math.abs(a - b) <= eps;
const nearRect = (r, [x, y, w, h], eps = 0.05) =>
  near(r.x, x, eps) && near(r.y, y, eps) && near(r.w, w, eps) && near(r.h, h, eps);

// ---- alignFactor (Unity TextAnchor -> per-axis 0/0.5/1) --------------------
test("alignFactor: horizontal = (align%3)*0.5, vertical = floor(align/3)*0.5", () => {
  assert.equal(alignFactor(0, 0), 0); // UpperLeft: left
  assert.equal(alignFactor(0, 1), 0); // UpperLeft: upper
  assert.equal(alignFactor(1, 0), 0.5); // UpperCenter: center-x
  assert.equal(alignFactor(1, 1), 0); // UpperCenter: upper
  assert.equal(alignFactor(4, 0), 0.5); // MiddleCenter
  assert.equal(alignFactor(4, 1), 0.5);
  assert.equal(alignFactor(8, 0), 1); // LowerRight
  assert.equal(alignFactor(8, 1), 1);
});

// ---- estimateTextWidth -----------------------------------------------------
test("estimateTextWidth: charCount * fontSize * K", () => {
  assert.equal(estimateTextWidth("SETTINGS", 50), 8 * 50 * TEXT_WIDTH_K);
  assert.equal(estimateTextWidth("", 50), 0);
});

// ---- parseLayoutGroup ------------------------------------------------------
test("parseLayoutGroup: coerces string props into a normalized settings object", () => {
  const g = parseLayoutGroup(
    {
      m_Padding: { m_Left: "5", m_Right: "6", m_Top: "7", m_Bottom: "8" },
      m_Spacing: "67",
      m_ChildAlignment: "1",
      m_ChildControlWidth: "0",
      m_ChildControlHeight: "0",
      m_ChildForceExpandWidth: "0",
      m_ChildForceExpandHeight: "0",
      m_ReverseArrangement: "1",
    },
    "vertical",
  );
  assert.equal(g.type, "vertical");
  assert.deepEqual(g.padding, { l: 5, r: 6, t: 7, b: 8 });
  assert.equal(g.spacing, 67);
  assert.equal(g.align, 1);
  assert.equal(g.controlW, false);
  assert.equal(g.controlH, false);
  assert.equal(g.reverse, true);
});

test("LAYOUT_GUIDS maps the two Unity layout-group script GUIDs", () => {
  assert.equal(LAYOUT_GUIDS["30649d3a9faa99c48a7b1166b86bf2a0"], "horizontal");
  assert.equal(LAYOUT_GUIDS["59f8146938fff824cb5fd77236b75775"], "vertical");
});

// ---- layoutChildren: vertical stack, no control/expand ---------------------
test("layoutChildren: vertical, UpperLeft, spacing -> stacked top-down, full given width", () => {
  const g = parseLayoutGroup(
    { m_Spacing: "10", m_ChildAlignment: "0", m_ChildControlWidth: "0", m_ChildControlHeight: "0" },
    "vertical",
  );
  const kids = [0, 1, 2].map(() => ({ own: [100, 50] }));
  const rects = layoutChildren({ w: 200, h: 400 }, g, kids);
  assert.ok(nearRect(rects[0], [0, 0, 100, 50]), JSON.stringify(rects[0]));
  assert.ok(nearRect(rects[1], [0, 60, 100, 50]), JSON.stringify(rects[1]));
  assert.ok(nearRect(rects[2], [0, 120, 100, 50]), JSON.stringify(rects[2]));
});

// ---- layoutChildren: horizontal with childControlWidth + preferred sizes ---
test("layoutChildren: horizontal, controlWidth + MiddleCenter -> sized to preferred, centered block", () => {
  const g = parseLayoutGroup(
    { m_Spacing: "20", m_ChildAlignment: "4", m_ChildControlWidth: "1", m_ChildControlHeight: "0" },
    "horizontal",
  );
  const kids = [
    { own: [0, 80], pref: [60, null] },
    { own: [0, 90], pref: [100, null] },
  ];
  const rects = layoutChildren({ w: 300, h: 100 }, g, kids);
  // block width = 60+20+100 = 180; surplus 120, centered -> starts at x=60
  assert.ok(nearRect(rects[0], [60, 10, 60, 80]), JSON.stringify(rects[0]));
  assert.ok(nearRect(rects[1], [140, 5, 100, 90]), JSON.stringify(rects[1]));
});

// ---- layoutChildren: reverse arrangement -----------------------------------
test("layoutChildren: reverseArrangement places the last child first (leftmost)", () => {
  const g = parseLayoutGroup(
    {
      m_Spacing: "10",
      m_ChildAlignment: "0",
      m_ChildControlWidth: "0",
      m_ChildControlHeight: "0",
      m_ReverseArrangement: "1",
    },
    "horizontal",
  );
  const kids = [{ own: [40, 40] }, { own: [40, 40] }];
  const rects = layoutChildren({ w: 200, h: 60 }, g, kids);
  // list index 1 gets the leading (leftmost) slot; index 0 goes to the right
  assert.ok(nearRect(rects[1], [0, 0, 40, 40]), JSON.stringify(rects[1]));
  assert.ok(nearRect(rects[0], [50, 0, 40, 40]), JSON.stringify(rects[0]));
});

// ---- layoutChildren: forceExpand distributes flexible surplus --------------
test("layoutChildren: childForceExpandWidth spreads surplus across children", () => {
  const g = parseLayoutGroup(
    {
      m_Spacing: "0",
      m_ChildAlignment: "0",
      m_ChildControlWidth: "1",
      m_ChildControlHeight: "0",
      m_ChildForceExpandWidth: "1",
    },
    "horizontal",
  );
  const kids = [
    { own: [0, 40], pref: [50, null] },
    { own: [0, 40], pref: [50, null] },
  ];
  const rects = layoutChildren({ w: 300, h: 50 }, g, kids);
  // 2 items, pref 50 each -> 100 used, 200 surplus / 2 flexible = +100 each -> 150 wide
  assert.ok(nearRect(rects[0], [0, 0, 150, 40]), JSON.stringify(rects[0]));
  assert.ok(nearRect(rects[1], [150, 0, 150, 40]), JSON.stringify(rects[1]));
});

// ---- layoutChildren: empty child list is a no-op ---------------------------
test("layoutChildren: empty children -> empty result", () => {
  const g = parseLayoutGroup({ m_ChildAlignment: "0" }, "vertical");
  assert.deepEqual(layoutChildren({ w: 100, h: 100 }, g, []), []);
});
