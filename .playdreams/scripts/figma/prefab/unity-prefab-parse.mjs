/**
 * unity-prefab-parse — PURE (no I/O, no LLM) Unity UI prefab -> component spec.
 *
 * Walks the prefab object graph (from unity-yaml.parsePrefab), finds the root
 * RectTransform (m_Father == 0), and depth-first emits one layer per renderable
 * node in back-to-front order (parent behind children; siblings in m_Children
 * order — Unity's UGUI draw order). Each layer is:
 *   - image : an Image with a sprite (9-sliced when m_Type==1), optional tint/opacity
 *   - rect  : a sprite-less Image (a solid colour fill)
 *   - text  : a TextMeshPro label (kept LIVE — the compositor skips these; the
 *             Figma plugin re-creates them as editable text layers)
 *
 * Sprite/font resolution is INJECTED (resolveSprite/resolveFont) so this module
 * stays pure and golden-testable with stubs. resolveSprite(guid) ->
 *   { asset, nativePx:[w,h], nineSlice:{l,b,r,t}, ppu } | null
 *
 * The output spec matches the shipped scratchpad schema (spec.json).
 */

import {
  estimateTextWidth,
  GUID_CONTENT_SIZE_FITTER,
  GUID_LAYOUT_ELEMENT,
  LAYOUT_GUIDS,
  layoutChildren,
  parseLayoutGroup,
} from "./layout-group.mjs";
import { num, resolveLocalRect, rootSize, vec2 } from "./rect-resolve.mjs";
import { parsePrefab } from "./unity-yaml.mjs";

// The SuperCasual demo CanvasScaler reference resolution — the design canvas a
// full-screen (stretched-root) prefab fills. Used as the fallback size for a
// layout-driven root axis when there is no explicit DEFAULT_FIXED_SIZES override.
export const DEFAULT_CANVAS = [1080, 2340];

// Stable Unity/TMP MonoBehaviour script GUIDs (engine-versioned but stable for years).
export const GUID_IMAGE = "fe87c0e1cc204ed48ad3b37840f39efc"; // UnityEngine.UI.Image
export const GUID_TMP_UGUI = "f4688fdb7df04437aeb418b961361dc5"; // TextMeshProUGUI

// Runtime-layout-driven components have a 0 in one root axis (stretched to parent
// or content-sized). We can't derive a real frame, so we substitute a documented
// fixed size (per-axis: a real, non-zero parsed axis is always kept).
export const DEFAULT_FIXED_SIZES = {
  // 4 full-bleed popups: width is screen-stretched (0); height is real.
  Popup_FullWidth_Dark: [1080, 772],
  Popup_FullWidth_White: [1080, 772],
  // 2 vertical-list popups: both axes are content-driven (VerticalLayoutGroup +
  // ContentSizeFitter). Values are an editable placeholder frame in Figma.
  Popup_List_VerticalLayout_Dark: [1080, 1200],
  Popup_List_VerticalLayout_White: [1080, 1200],
  // 2 bottom-nav bars: width is screen-stretched (0); height is real.
  Menu_BottomBtn: [1080, 240],
  Menu_MiddleBtn: [1080, 240],
};

function hex2(n) {
  return Math.max(0, Math.min(255, Math.round(n)))
    .toString(16)
    .padStart(2, "0");
}
function colorHex(c) {
  return (
    "#" +
    hex2(num(c?.r) * 255) +
    hex2(num(c?.g) * 255) +
    hex2(num(c?.b) * 255)
  ).toUpperCase();
}
function isWhite(c) {
  return num(c?.r) >= 0.999 && num(c?.g) >= 0.999 && num(c?.b) >= 0.999;
}

// TMP HorizontalAlignmentOptions bitmask -> spec token.
function tmpAlign(v) {
  const n = num(v);
  if (n === 1) return "left";
  if (n === 4) return "right";
  return "center"; // 2 = center; default for anything else
}

const round3 = (n) => Math.round(n * 1000) / 1000;
const rectArr = (r) => [round3(r.x), round3(r.y), round3(r.w), round3(r.h)];

/**
 * @param {string} text        raw .prefab contents
 * @param {object} opts
 *   name         override component name (default: root GameObject m_Name)
 *   category     "button" | "popup" | ...
 *   resolveSprite(guid) -> { asset, nativePx, nineSlice, ppu } | null
 *   resolveFont(guid) -> string | null    (advisory only)
 *   fixedSizes   name -> [w,h] override map (default DEFAULT_FIXED_SIZES)
 * @returns {{ component, warnings }}
 */
export function prefabToComponent(text, opts = {}) {
  const { byId } = parsePrefab(text);
  const resolveSprite = opts.resolveSprite || (() => null);
  const resolveFont = opts.resolveFont || (() => null);
  const fixedSizes = opts.fixedSizes || DEFAULT_FIXED_SIZES;
  const warnings = [];

  // Root RectTransform = the one with no parent.
  let rootRT = null;
  for (const node of byId.values()) {
    if (node.classId === "224" && node.props?.m_Father?.fileID === "0") {
      rootRT = node;
      break;
    }
  }
  if (!rootRT) return { component: null, warnings: ["no root RectTransform (m_Father: 0) found"] };

  const rootGO = byId.get(rootRT.props.m_GameObject?.fileID);
  const name = opts.name || rootGO?.props?.m_Name || "Component";

  const base = rootSize(rootRT.props);
  const override = fixedSizes[name];
  const canvas = opts.defaultCanvas || DEFAULT_CANVAS;
  const aMin = vec2(rootRT.props.m_AnchorMin, 0, 0);
  const aMax = vec2(rootRT.props.m_AnchorMax, 0, 0);
  const stretchedX = aMin.x !== aMax.x; // full-screen axis -> canvas dim; else content-driven
  const stretchedY = aMin.y !== aMax.y;

  // GameObject of a RectTransform node.
  const goOf = (rt) => byId.get(rt.props?.m_GameObject?.fileID);
  // MonoBehaviours attached to a GameObject.
  const monosOf = (go) => {
    const out = [];
    for (const entry of go?.props?.m_Component || []) {
      const id = entry?.component?.fileID;
      const c = id && byId.get(id);
      if (c && c.classId === "114") out.push(c);
    }
    return out;
  };

  // --- UGUI layout-group support -------------------------------------------
  // A GameObject's Horizontal/Vertical LayoutGroup (normalized), or null.
  const layoutGroupOf = (go) => {
    for (const mb of monosOf(go)) {
      const type = LAYOUT_GUIDS[mb.props?.m_Script?.guid];
      if (type) return parseLayoutGroup(mb.props, type);
    }
    return null;
  };
  // A child's LayoutElement (min/pref/flex are -1 when "not set"; ignore = opt-out).
  const layoutElementOf = (go) => {
    for (const mb of monosOf(go)) {
      if (mb.props?.m_Script?.guid === GUID_LAYOUT_ELEMENT) {
        return {
          ignore: num(mb.props?.m_IgnoreLayout) === 1,
          min: [num(mb.props?.m_MinWidth, -1), num(mb.props?.m_MinHeight, -1)],
          pref: [num(mb.props?.m_PreferredWidth, -1), num(mb.props?.m_PreferredHeight, -1)],
          flex: [num(mb.props?.m_FlexibleWidth, -1), num(mb.props?.m_FlexibleHeight, -1)],
        };
      }
    }
    return null;
  };
  // A child's ContentSizeFitter fit modes (0=Unconstrained, 1=MinSize, 2=PreferredSize).
  const contentSizeFitterOf = (go) => {
    for (const mb of monosOf(go)) {
      if (mb.props?.m_Script?.guid === GUID_CONTENT_SIZE_FITTER) {
        return { h: num(mb.props?.m_HorizontalFit), v: num(mb.props?.m_VerticalFit) };
      }
    }
    return null;
  };

  // Per-child layout metric: own size (from sizeDelta/anchors — position ignored)
  // plus intrinsic/LayoutElement/ContentSizeFitter-derived min/preferred/flexible.
  const childMetric = (crt, cgo, le, cw, ch) => {
    const local = resolveLocalRect(crt.props, cw, ch);
    const own = [local.w, local.h];
    const pref = [null, null];
    const min = [null, null];
    const flex = [null, null];
    for (const mb of monosOf(cgo)) {
      const guid = mb.props?.m_Script?.guid;
      if (guid === GUID_IMAGE) {
        const sprite = mb.props?.m_Sprite;
        if (sprite && sprite.fileID !== "0" && sprite.guid) {
          const info = resolveSprite(sprite.guid);
          if (info?.nativePx) {
            pref[0] = info.nativePx[0];
            pref[1] = info.nativePx[1];
          }
        }
      } else if (guid === GUID_TMP_UGUI) {
        const autoSize = mb.props?.m_enableAutoSizing === "1";
        const fontSize = autoSize
          ? num(mb.props?.m_fontSizeMax, num(mb.props?.m_fontSize, 24))
          : num(mb.props?.m_fontSize, 24);
        pref[0] = estimateTextWidth(mb.props?.m_text, fontSize); // charCount * fontSize * K
        pref[1] = fontSize * 1.2; // single-line height estimate
      }
    }
    if (le) {
      // explicit LayoutElement values (>= 0) win over intrinsic ones
      for (let a = 0; a < 2; a++) {
        if (le.min[a] >= 0) min[a] = le.min[a];
        if (le.pref[a] >= 0) pref[a] = le.pref[a];
        if (le.flex[a] >= 0) flex[a] = le.flex[a];
      }
    }
    const csf = contentSizeFitterOf(cgo);
    if (csf) {
      // a fitter drives the child's own size to its preferred/min
      if (csf.h === 2 && pref[0] != null) own[0] = pref[0];
      else if (csf.h === 1 && min[0] != null) own[0] = min[0];
      if (csf.v === 2 && pref[1] != null) own[1] = pref[1];
      else if (csf.v === 1 && min[1] != null) own[1] = min[1];
    }
    return { own, pref, min, flex };
  };

  // Resolve a layout-group container's children -> Map<childFileID, localRect>.
  // Only ACTIVE, non-ignoreLayout children participate (in sibling order); the
  // rest fall back to their own RectTransform rect in the caller.
  const computeLayout = (containerRT, group, cw, ch) => {
    const participants = [];
    for (const child of containerRT.props?.m_Children || []) {
      const crt = byId.get(child.fileID);
      if (crt?.classId !== "224") continue;
      const cgo = goOf(crt);
      if (!cgo || cgo.props?.m_IsActive === "0") continue; // inactive -> no layout slot
      const le = layoutElementOf(cgo);
      if (le?.ignore) continue; // ignoreLayout -> keeps its own rect
      participants.push({ id: child.fileID, metric: childMetric(crt, cgo, le, cw, ch) });
    }
    const rects = layoutChildren(
      { w: cw, h: ch },
      group,
      participants.map((p) => p.metric),
    );
    const map = new Map();
    participants.forEach((p, i) => {
      map.set(p.id, rects[i]);
    });
    return map;
  };

  // Walk the tree emitting layers into `sink`; warnings pushed only when `warn`.
  function emitNode(rt, absX, absY, w, h, isRoot, sink, warn) {
    const go = goOf(rt);
    if (!go) return;
    if (!isRoot && go.props?.m_IsActive === "0") return; // inactive -> not rendered

    for (const mb of monosOf(go)) {
      const guid = mb.props?.m_Script?.guid;
      const nodeName = go.props?.m_Name || "";
      if (guid === GUID_IMAGE) {
        const sprite = mb.props?.m_Sprite;
        const color = mb.props?.m_Color || {};
        const opacity = num(color.a, 1);
        const hasSprite = sprite && sprite.fileID !== "0" && sprite.guid;
        if (!hasSprite) {
          if (opacity <= 0.003) continue; // invisible hit-area rect
          const rl = {
            type: "rect",
            node: nodeName,
            rect: rectArr({ x: absX, y: absY, w, h }),
            fill: colorHex(color),
          };
          if (opacity < 0.999) rl.opacity = round3(opacity);
          sink.push(rl);
        } else {
          const info = resolveSprite(sprite.guid);
          if (!info) {
            if (warn)
              warnings.push(`unresolved sprite guid ${sprite.guid} on "${nodeName}" in "${name}"`);
            continue;
          }
          const sliced = mb.props?.m_Type === "1";
          const il = {
            type: "image",
            node: nodeName,
            asset: info.asset,
            rect: rectArr({ x: absX, y: absY, w, h }),
            imageType: sliced ? "sliced" : "simple",
          };
          if (sliced && info.nineSlice) il.nineSlice = info.nineSlice;
          if (!isWhite(color)) il.tint = colorHex(color);
          if (opacity < 0.999) il.opacity = round3(opacity);
          if (info.nativePx) il.nativePx = info.nativePx;
          sink.push(il);
        }
      } else if (guid === GUID_TMP_UGUI) {
        const autoSize = mb.props?.m_enableAutoSizing === "1";
        const fontSize = autoSize
          ? num(mb.props?.m_fontSizeMax, num(mb.props?.m_fontSize, 24))
          : num(mb.props?.m_fontSize, 24);
        const tl = {
          type: "text",
          node: nodeName,
          text: mb.props?.m_text ?? "",
          fontSize: round3(fontSize),
          color: colorHex(mb.props?.m_fontColor || { r: 1, g: 1, b: 1, a: 1 }),
          align: tmpAlign(mb.props?.m_HorizontalAlignment),
          font: resolveFont(mb.props?.m_fontAsset?.guid) || null,
          rect: rectArr({ x: absX, y: absY, w, h }),
        };
        if (autoSize) tl.autoSizeMax = round3(fontSize);
        sink.push(tl);
      }
    }

    // Recurse children in sibling (draw) order. A Horizontal/Vertical LayoutGroup
    // on this node overrides its participating children's rects (their serialized
    // anchoredPosition/sizeDelta are runtime-stale); everything else keeps the
    // standard anchor/pivot resolve.
    const group = layoutGroupOf(go);
    const laidOut = group ? computeLayout(rt, group, w, h) : null;
    for (const child of rt.props?.m_Children || []) {
      const crt = byId.get(child.fileID);
      if (crt?.classId !== "224") continue;
      const local = laidOut?.get(child.fileID) || resolveLocalRect(crt.props, w, h);
      emitNode(crt, absX + local.x, absY + local.y, local.w, local.h, false, sink, warn);
    }
  }

  // Resolve the final root size, falling back per zero axis.
  let rw = base.w,
    rh = base.h,
    degenerate = null;
  if (base.w < 1 || base.h < 1) {
    // Content bounds are only needed for a content-driven (non-stretched) zero
    // axis without an override — measure once against a provisional canvas.
    const needMeasure =
      (base.w < 1 && !override && !stretchedX) || (base.h < 1 && !override && !stretchedY);
    let contentW = 0,
      contentH = 0;
    if (needMeasure) {
      const probe = [];
      emitNode(
        rootRT,
        0,
        0,
        base.w < 1 ? canvas[0] : base.w,
        base.h < 1 ? canvas[1] : base.h,
        true,
        probe,
        false,
      );
      for (const l of probe) {
        contentW = Math.max(contentW, l.rect[0] + l.rect[2]);
        contentH = Math.max(contentH, l.rect[1] + l.rect[3]);
      }
    }
    const axis = (b, ov, stretched, cdim, content) => {
      if (b >= 1) return b; // real axis kept
      if (ov != null) return ov; // explicit override wins
      if (stretched) return cdim; // full-screen -> canvas dim
      return content >= 1 && content <= cdim ? content : cdim; // content-driven -> bounds (else canvas)
    };
    rw = axis(base.w, override ? override[0] : null, stretchedX, canvas[0], contentW);
    rh = axis(base.h, override ? override[1] : null, stretchedY, canvas[1], contentH);
    const how = override
      ? "override"
      : (base.w < 1 && stretchedX) || (base.h < 1 && stretchedY)
        ? "canvas"
        : "content";
    degenerate = {
      parsed: [round3(base.w), round3(base.h)],
      applied: [round3(rw), round3(rh)],
      hadOverride: !!override,
      fallback: how,
    };
    if (!override)
      warnings.push(
        `layout-driven size ${degenerate.parsed} for "${name}"; using ${degenerate.applied} (${how} fallback)`,
      );
  }

  const layers = [];
  emitNode(rootRT, 0, 0, rw, rh, true, layers, true);

  const component = {
    name,
    size: [round3(rw), round3(rh)],
    layers,
    category: opts.category || "component",
  };
  if (degenerate) component.degenerate = degenerate;
  return { component, warnings };
}
