/**
 * rect-resolve — PURE UGUI RectTransform geometry. Resolves a child RectTransform
 * into a pixel rect in TOP-LEFT, y-DOWN coordinates relative to its parent's
 * top-left corner, given the parent's resolved size. This is the standard Unity
 * UI anchor/pivot/anchoredPosition/sizeDelta math (no rotation, no scale — the UI
 * prefabs use identity for both; that assumption is documented in the spec).
 *
 * Verified against a known Layer Lab value: a stretched text child of a 370x160
 * button (anchors 0,0..1,1; anchoredPosition 0,4; sizeDelta -58,-43.3; pivot .5)
 * resolves to x=29, y≈17.65, w=312, h=116.7 — matching the shipped spec.
 */

export function num(v, d = 0) {
  const n = typeof v === "number" ? v : parseFloat(v);
  return Number.isFinite(n) ? n : d;
}

export function vec2(o, dx = 0, dy = 0) {
  return { x: num(o?.x, dx), y: num(o?.y, dy) };
}

/**
 * @param rt      RectTransform props (m_AnchorMin/Max, m_AnchoredPosition, m_SizeDelta, m_Pivot)
 * @param parentW parent rect width (px)
 * @param parentH parent rect height (px)
 * @returns {x,y,w,h} in the parent's top-left, y-down frame
 */
export function resolveLocalRect(rt, parentW, parentH) {
  const aMin = vec2(rt.m_AnchorMin, 0, 0);
  const aMax = vec2(rt.m_AnchorMax, 0, 0);
  const aPos = vec2(rt.m_AnchoredPosition, 0, 0);
  const sd = vec2(rt.m_SizeDelta, 0, 0);
  const piv = vec2(rt.m_Pivot, 0.5, 0.5);

  const aMinX = aMin.x * parentW,
    aMinY = aMin.y * parentH;
  const aMaxX = aMax.x * parentW,
    aMaxY = aMax.y * parentH;

  const w = aMaxX - aMinX + sd.x;
  const h = aMaxY - aMinY + sd.y;

  // pivot position within the parent (y-up, origin = parent bottom-left)
  const refX = aMinX + piv.x * (aMaxX - aMinX);
  const refY = aMinY + piv.y * (aMaxY - aMinY);
  const pivotX = refX + aPos.x;
  const pivotY = refY + aPos.y;

  const bottomLeftX = pivotX - piv.x * w;
  const bottomLeftY = pivotY - piv.y * h;
  const topY = bottomLeftY + h;

  return { x: bottomLeftX, y: parentH - topY, w, h };
}

/**
 * Root frame size = the root RectTransform's own sizeDelta (anchor-equal roots).
 * A stretched root axis (anchorMin != anchorMax) yields a runtime-driven size and
 * comes out as ~0 in that axis — the caller applies a fixed-size override.
 */
export function rootSize(rt) {
  const sd = vec2(rt.m_SizeDelta, 0, 0);
  const aMin = vec2(rt.m_AnchorMin, 0, 0);
  const aMax = vec2(rt.m_AnchorMax, 0, 0);
  // If a root axis is stretched there is no parent to stretch against -> 0.
  const w = aMax.x - aMin.x === 0 ? sd.x : 0;
  const h = aMax.y - aMin.y === 0 ? sd.y : 0;
  return { w, h };
}
