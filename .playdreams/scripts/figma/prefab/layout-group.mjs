/**
 * layout-group — PURE (no I/O, no LLM) emulation of Unity's UGUI
 * Horizontal/Vertical LayoutGroup so that layout-driven children (whose
 * serialized RectTransform anchoredPosition/sizeDelta are 0 or stale because
 * Unity computes them at runtime) resolve to a visually-reasonable absolute
 * rect instead of piling up off-canvas.
 *
 * This is a faithful port of the geometry in Unity's
 * HorizontalOrVerticalLayoutGroup.{CalcAlongAxis,SetChildrenAlongAxis}: for the
 * MAIN axis children are packed cursor-style (leading padding -> child size +
 * spacing), sized from their preferred/min (when childControl*) or their own
 * sizeDelta (when not), with flexible surplus distributed via forceExpand; on
 * the CROSS axis each child is fit into the inner box per childControl* /
 * childAlignment. Coordinates come out in the container's TOP-LEFT, y-DOWN, px
 * frame — the same frame rect-resolve.mjs uses — so the caller just substitutes
 * these for the (garbage) resolveLocalRect result of a layout-driven child.
 *
 * Same inputs in -> byte-identical rects out, so it is golden-file testable
 * (layout-group.test.mjs).
 */
import { num } from "./rect-resolve.mjs";

// Stable Unity built-in MonoBehaviour script GUIDs (confirmed by frequency across
// the Layer Lab pack: Horizontal 421x, Vertical 72x, LayoutElement 333x, CSF 316x).
export const LAYOUT_GUIDS = {
  "30649d3a9faa99c48a7b1166b86bf2a0": "horizontal", // HorizontalLayoutGroup
  "59f8146938fff824cb5fd77236b75775": "vertical", // VerticalLayoutGroup
};
export const GUID_CONTENT_SIZE_FITTER = "3245ec927659c4140ac4f8d17403cc18";
export const GUID_LAYOUT_ELEMENT = "306cc8c2b49d7114eaa3623786fc2126";

// Mean glyph advance as a fraction of font size, for width-estimating a TMP label
// that has no explicit preferred size. UI fonts (Sen/Cairo) average ~0.5–0.6 em
// per glyph; 0.55 is the midpoint and keeps the estimate within a hand-cleanable
// margin (text stays live/editable in Figma, so exactness is not required).
export const TEXT_WIDTH_K = 0.55;

/** Unity TextAnchor (0..8, row-major Upper/Middle/Lower x Left/Center/Right) ->
 *  the 0/0.5/1 alignment fraction on axis 0 (x) or axis 1 (y). */
export function alignFactor(childAlignment, axis) {
  const a = num(childAlignment, 0);
  return (axis === 0 ? a % 3 : Math.floor(a / 3)) * 0.5;
}

/** charCount * fontSize * K — an approximation of a label's rendered width. */
export function estimateTextWidth(text, fontSize, k = TEXT_WIDTH_K) {
  return [...String(text ?? "")].length * num(fontSize) * k;
}

/** A layout-group MonoBehaviour's props (all string leaves) -> normalized settings. */
export function parseLayoutGroup(props, type) {
  const p = props?.m_Padding || {};
  const bool = (v) => num(v) === 1;
  return {
    type,
    padding: { l: num(p.m_Left), r: num(p.m_Right), t: num(p.m_Top), b: num(p.m_Bottom) },
    spacing: num(props?.m_Spacing),
    align: num(props?.m_ChildAlignment, 0),
    controlW: bool(props?.m_ChildControlWidth),
    controlH: bool(props?.m_ChildControlHeight),
    expandW: bool(props?.m_ChildForceExpandWidth),
    expandH: bool(props?.m_ChildForceExpandHeight),
    reverse: bool(props?.m_ReverseArrangement),
  };
}

const clamp01 = (v) => Math.max(0, Math.min(1, v));
const lerp = (a, b, t) => a + (b - a) * t;

// A child's {min, preferred, flexible} contribution on one axis.
// When the group does NOT control the size on this axis Unity uses the child's
// own rect size for both min and preferred; when it DOES, it uses the child's
// LayoutElement/Image/TMP-provided sizes (here: pref/min/flex), falling back to
// the own size (rather than Unity's 0) so a missing provider degrades to
// "keep current size" instead of collapsing — friendlier to hand-cleanup.
function childSizesOnAxis(child, axis, controlSize, forceExpand) {
  const own = num(child.own?.[axis]);
  let min, preferred, flexible;
  if (!controlSize) {
    min = own;
    preferred = own;
    flexible = 0;
  } else {
    const pv = child.pref?.[axis];
    const mv = child.min?.[axis];
    const fv = child.flex?.[axis];
    min = mv != null && mv >= 0 ? mv : 0;
    preferred = pv != null && pv >= 0 ? pv : Math.max(min, own);
    flexible = fv != null && fv >= 0 ? fv : 0;
  }
  if (forceExpand) flexible = Math.max(flexible, 1);
  return { min, preferred, flexible };
}

// Unity GetStartOffset: leading padding + surplus * alignment. requiredSpace is
// WITHOUT padding (the caller passes the inner content size on that axis).
function startOffset(requiredSpaceNoPad, size, padLead, combinedPad, alignF) {
  const surplus = size - (requiredSpaceNoPad + combinedPad);
  return padLead + surplus * alignF;
}

/**
 * Lay out `children` inside a horizontal/vertical group.
 * @param container {w,h}   the group RectTransform's resolved px size
 * @param group     parseLayoutGroup(...) settings
 * @param children  [{ own:[w,h], min?:[w,h], pref?:[w,h], flex?:[w,h] }]
 *                  ONLY the layout-participating children, in sibling order
 *                  (caller excludes inactive + ignoreLayout children). Each
 *                  min/pref/flex entry is a number, or null/undefined = "unset".
 * @returns [{x,y,w,h}] aligned to `children`, in the container's top-left,
 *          y-down, px frame.
 */
export function layoutChildren(container, group, children) {
  const rects = children.map(() => ({ x: 0, y: 0, w: 0, h: 0 }));
  if (children.length === 0) return rects;

  const isVertical = group.type === "vertical";
  const mainAxis = isVertical ? 1 : 0;
  const crossAxis = isVertical ? 0 : 1;
  layoutAxis(mainAxis, true);
  layoutAxis(crossAxis, false);
  return rects;

  function set(i, axis, pos, size) {
    if (axis === 0) {
      rects[i].x = pos;
      rects[i].w = size;
    } else {
      rects[i].y = pos;
      rects[i].h = size;
    }
  }

  function layoutAxis(axis, isMain) {
    const size = axis === 0 ? container.w : container.h;
    const controlSize = axis === 0 ? group.controlW : group.controlH;
    const forceExpand = axis === 0 ? group.expandW : group.expandH;
    const padLead = axis === 0 ? group.padding.l : group.padding.t;
    const padTrail = axis === 0 ? group.padding.r : group.padding.b;
    const combinedPad = padLead + padTrail;
    const { spacing } = group;
    const alignF = alignFactor(group.align, axis);
    const s = children.map((c) => childSizesOnAxis(c, axis, controlSize, forceExpand));

    if (!isMain) {
      const innerSize = size - combinedPad;
      for (let i = 0; i < children.length; i++) {
        const requiredSpace = Math.max(
          s[i].min,
          Math.min(innerSize, s[i].flexible > 0 ? size : s[i].preferred),
        );
        const off = startOffset(requiredSpace, size, padLead, combinedPad, alignF);
        if (controlSize) {
          set(i, axis, off, requiredSpace);
        } else {
          const own = num(children[i].own?.[axis]);
          set(i, axis, off + (requiredSpace - own) * alignF, own);
        }
      }
      return;
    }

    // main axis: cursor packing
    let totalMin = combinedPad;
    let totalPreferred = combinedPad;
    let totalFlexible = 0;
    for (const c of s) {
      totalMin += c.min + spacing;
      totalPreferred += c.preferred + spacing;
      totalFlexible += c.flexible;
    }
    totalMin -= spacing;
    totalPreferred -= spacing;

    let pos = padLead;
    let flexMultiplier = 0;
    const surplus = size - totalPreferred;
    if (surplus > 0) {
      if (totalFlexible === 0)
        pos = startOffset(totalPreferred - combinedPad, size, padLead, combinedPad, alignF);
      else flexMultiplier = surplus / totalFlexible;
    }
    let minMaxLerp = 0;
    if (totalMin !== totalPreferred)
      minMaxLerp = clamp01((size - totalMin) / (totalPreferred - totalMin));

    const order = group.reverse
      ? Array.from(children.keys()).reverse()
      : Array.from(children.keys());
    for (const i of order) {
      const childSize = lerp(s[i].min, s[i].preferred, minMaxLerp) + s[i].flexible * flexMultiplier;
      if (controlSize) {
        set(i, axis, pos, childSize);
      } else {
        const own = num(children[i].own?.[axis]);
        set(i, axis, pos + (childSize - own) * alignF, own);
      }
      pos += childSize + spacing;
    }
  }
}
