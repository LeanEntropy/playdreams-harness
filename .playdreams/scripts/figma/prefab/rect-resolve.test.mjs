import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveLocalRect, rootSize } from "./rect-resolve.mjs";

const near = (a, b, eps = 0.02) => Math.abs(a - b) <= eps;

test("stretched child of a 370x160 button (real Layer Lab values)", () => {
  const rt = {
    m_AnchorMin: { x: "0", y: "0" },
    m_AnchorMax: { x: "1", y: "1" },
    m_AnchoredPosition: { x: "0", y: "4" },
    m_SizeDelta: { x: "-58.000008", y: "-43.3" },
    m_Pivot: { x: "0.5", y: "0.5" },
  };
  const r = resolveLocalRect(rt, 370, 160);
  assert.ok(near(r.x, 29), `x=${r.x}`);
  assert.ok(near(r.y, 17.65), `y=${r.y}`);
  assert.ok(near(r.w, 312), `w=${r.w}`);
  assert.ok(near(r.h, 116.7), `h=${r.h}`);
});

test("centered fixed-size child sits at frame center", () => {
  const rt = {
    m_AnchorMin: { x: "0.5", y: "0.5" },
    m_AnchorMax: { x: "0.5", y: "0.5" },
    m_AnchoredPosition: { x: "0", y: "0" },
    m_SizeDelta: { x: "100", y: "80" },
    m_Pivot: { x: "0.5", y: "0.5" },
  };
  const r = resolveLocalRect(rt, 370, 160);
  assert.ok(near(r.x, 135), `x=${r.x}`); // (370-100)/2
  assert.ok(near(r.y, 40), `y=${r.y}`); // (160-80)/2
  assert.equal(r.w, 100);
  assert.equal(r.h, 80);
});

test("top-anchored child measures from the top edge (y-down)", () => {
  const rt = {
    m_AnchorMin: { x: "0.5", y: "1" },
    m_AnchorMax: { x: "0.5", y: "1" },
    m_AnchoredPosition: { x: "0", y: "-50" }, // 50px below the top
    m_SizeDelta: { x: "200", y: "40" },
    m_Pivot: { x: "0.5", y: "0.5" },
  };
  const r = resolveLocalRect(rt, 400, 300);
  assert.ok(near(r.x, 100), `x=${r.x}`);
  // pivot at 50px below top, rect is 40 tall centered on pivot -> top = 30px from top
  assert.ok(near(r.y, 30), `y=${r.y}`);
});

test("rootSize: anchor-equal root -> sizeDelta; stretched axis -> 0 (override)", () => {
  assert.deepEqual(
    rootSize({
      m_AnchorMin: { x: "0.5", y: "0.5" },
      m_AnchorMax: { x: "0.5", y: "0.5" },
      m_SizeDelta: { x: "370", y: "160" },
    }),
    { w: 370, h: 160 },
  );
  // Popup_FullWidth: width stretched (0..1), height fixed 772
  assert.deepEqual(
    rootSize({
      m_AnchorMin: { x: "0", y: "0.5" },
      m_AnchorMax: { x: "1", y: "0.5" },
      m_SizeDelta: { x: "0", y: "772" },
    }),
    { w: 0, h: 772 },
  );
});
