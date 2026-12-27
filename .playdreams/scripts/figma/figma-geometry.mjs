/**
 * Layout maths shared by both exporters. All rects are {x,y,w,h}, y down, relative to the parent's
 * top-left. Checked against public REST responses: `relativeTransform` is relative to the direct
 * parent (groups included) and `rotation` is in radians, so only the matrix is used here.
 */

const EPS = 1e-4;
export const round = (n, d = 3) => {
  const r = Number(Number(n || 0).toFixed(d));
  return r === 0 ? 0 : r;
};

export const multiply = (a, b) => [
  [
    a[0][0] * b[0][0] + a[0][1] * b[1][0],
    a[0][0] * b[0][1] + a[0][1] * b[1][1],
    a[0][0] * b[0][2] + a[0][1] * b[1][2] + a[0][2],
  ],
  [
    a[1][0] * b[0][0] + a[1][1] * b[1][0],
    a[1][0] * b[0][1] + a[1][1] * b[1][1],
    a[1][0] * b[0][2] + a[1][1] * b[1][2] + a[1][2],
  ],
];

/** Axis-aligned bounds of a w x h box after matrix m. */
export function boundsOf(m, w, h) {
  const xs = [];
  const ys = [];
  for (const [x, y] of [
    [0, 0],
    [w, 0],
    [0, h],
    [w, h],
  ]) {
    xs.push(m[0][0] * x + m[0][1] * y + m[0][2]);
    ys.push(m[1][0] * x + m[1][1] * y + m[1][2]);
  }
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/**
 * A Figma node -> { rect, rotation (degrees, clockwise), flip, matrix }. The rect is the unrotated
 * box; rotation turns it around its own top-left; `flip` mirrors it vertically before rotating,
 * which together cover every flip Figma can make. `exact` is false when the transform is missing.
 */
export function localTransform(node, parentBox) {
  const box = node.absoluteBoundingBox ?? { x: 0, y: 0, width: 0, height: 0 };
  const t = node.relativeTransform;
  if (!t || !node.size) {
    const x = box.x - (parentBox?.x ?? box.x);
    const y = box.y - (parentBox?.y ?? box.y);
    return {
      rect: { x: round(x), y: round(y), w: round(box.width), h: round(box.height) },
      rotation: 0,
      flip: false,
      exact: Math.abs(node.rotation ?? 0) < EPS,
      matrix: [
        [1, 0, x],
        [0, 1, y],
      ],
    };
  }
  const deg = (Math.atan2(t[1][0], t[0][0]) * 180) / Math.PI;
  return {
    rect: { x: round(t[0][2]), y: round(t[1][2]), w: round(node.size.x), h: round(node.size.y) },
    rotation: round(deg, 2),
    flip: t[0][0] * t[1][1] - t[0][1] * t[1][0] < 0,
    exact: Math.abs(t[0][0] * t[0][1] + t[1][0] * t[1][1]) < 1e-3, // axes still at right angles
    matrix: t,
  };
}

// Constraint -> [anchor of the near edge, anchor of the far edge]. SCALE depends on the rect.
const ANCHORS = { MIN: [0, 0], MAX: [1, 1], CENTER: [0.5, 0.5], STRETCH: [0, 1] };

function axisAnchors(mode, pos, size, parentSize) {
  const [near, far] =
    mode === "SCALE" && parentSize > 0
      ? [pos / parentSize, (pos + size) / parentSize]
      : (ANCHORS[mode] ?? ANCHORS.MIN);
  return {
    near: round(near, 6),
    far: round(far, 6),
    from: round(pos - near * parentSize),
    to: round(pos + size - far * parentSize),
  };
}

/**
 * Resize behaviour as anchors (0..1 of the parent) plus pixel offsets from them. A rotated layer
 * cannot stretch along the parent's axes, so it keeps its size and follows the centre instead.
 */
export function anchorsFor(rect, constraints, parent, rotated = false) {
  const fix = (mode) => (rotated && (mode === "STRETCH" || mode === "SCALE") ? "CENTER" : mode);
  return {
    h: axisAnchors(fix(constraints.h), rect.x, rect.w, parent.w),
    v: axisAnchors(fix(constraints.v), rect.y, rect.h, parent.h),
  };
}

/**
 * Turn a Figma auto-layout frame into { dir, gap, pad, main, cross } or { reason } when an engine
 * box container cannot place the children exactly where Figma did. The arrangement is replayed and
 * compared with the real rects, so a wrong assumption falls back to plain positions.
 */
export function resolveAutoLayout(raw, size, flow) {
  if (raw.wrap) return { reason: "wrapping auto-layout" };
  if (raw.mode === "GRID") return { reason: "grid auto-layout" };
  if (raw.cross === "BASELINE") return { reason: "baseline alignment" };
  if (flow.some((c) => c.rotation || c.flip)) return { reason: "a rotated layer in auto-layout" };
  const across = raw.mode === "HORIZONTAL";
  const [pos, len, cPos, cLen] = across ? ["x", "w", "y", "h"] : ["y", "h", "x", "w"];
  const [start, end, cStart, cEnd] = across ? ["l", "r", "t", "b"] : ["t", "b", "l", "r"];
  const { pad } = raw;
  const used = flow.reduce((sum, c) => sum + c.rect[len], 0);
  const inner = size[len] - pad[start] - pad[end];
  const between = raw.main === "SPACE_BETWEEN" && flow.length > 1;
  const gap = between ? (inner - used) / (flow.length - 1) : raw.gap;
  const main = raw.main === "CENTER" ? "CENTER" : raw.main === "MAX" ? "MAX" : "MIN";
  const free = inner - used - gap * Math.max(0, flow.length - 1);
  if (free < -1) return { reason: "auto-layout content larger than its frame" };
  let at = pad[start] + (main === "CENTER" ? free / 2 : main === "MAX" ? free : 0);
  for (const c of flow) {
    const room = size[cLen] - pad[cStart] - pad[cEnd] - c.rect[cLen];
    const side = raw.cross === "CENTER" ? room / 2 : raw.cross === "MAX" ? room : 0;
    if (Math.abs(c.rect[pos] - at) > 1 || Math.abs(c.rect[cPos] - pad[cStart] - side) > 1) {
      return { reason: "auto-layout that does not match Figma's own positions" };
    }
    at += c.rect[len] + gap;
  }
  return { dir: across ? "H" : "V", gap: round(gap), pad, main, cross: raw.cross };
}
