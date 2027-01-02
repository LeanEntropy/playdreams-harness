/**
 * prefab-figma-plan — PURE (no I/O, no LLM) transform: component specs -> a
 * deterministic Figma build-plan. This is what the Figma plugin consumes to build
 * ONE layered component per spec: an image background layer (the pre-composited
 * 9-slice/tint bg PNG, one file per component) + a set of LIVE, editable text
 * layers positioned in the frame. Nothing about the text is baked.
 *
 * Same specs in -> byte-identical plan out (deterministic grid packing + sorted),
 * so it is golden-file testable (prefab-figma-plan.test.mjs).
 */

export const PLAN_SCHEMA = "prefab-to-figma.plan.v1";

// Font family selection for the plugin: Layer Lab uses Sen + Cairo (Google/OFL).
// The advisory spec font name carries the family; default Sen.
export function fontFamilyFor(fontName) {
  const n = String(fontName || "").toLowerCase();
  if (n.includes("cairo")) return "Cairo";
  return "Sen";
}

/** Deterministic left->right, top->down row packer. items keep their given order. */
export function packGrid(items, { maxRowW = 4000, gap = 40 } = {}) {
  const out = [];
  let x = 0,
    y = 0,
    rowH = 0;
  for (const it of items) {
    if (x > 0 && x + it.w > maxRowW) {
      x = 0;
      y += rowH + gap;
      rowH = 0;
    }
    out.push({ name: it.name, x, y, w: it.w, h: it.h });
    x += it.w + gap;
    rowH = Math.max(rowH, it.h);
  }
  return out;
}

function hasBg(component) {
  return (component.layers || []).some((l) => l.type === "image" || l.type === "rect");
}

/** component text layers -> compact {t,s,c,a,r} entries (the plugin builds live text). */
export function compactTexts(component) {
  return (component.layers || [])
    .filter((l) => l.type === "text")
    .map((l) => ({
      t: l.text ?? "",
      s: l.fontSize,
      c: l.color,
      a: l.align,
      r: l.rect,
      f: fontFamilyFor(l.font),
    }));
}

/**
 * @param components  array of specs from prefabToComponent (any order; sorted here)
 * @param opts        { page, gap, maxRowW }
 * @returns build-plan { schema, page, gap, frames:[{name,w,h,x,y,bg,texts}] }
 */
export function planFigmaBuild(components, opts = {}) {
  const gap = opts.gap ?? 40;
  const page = opts.page || "GUI Pro — Super Casual";
  // Stable order: category, then name.
  const sorted = [...components].sort(
    (a, b) => (a.category || "").localeCompare(b.category || "") || a.name.localeCompare(b.name),
  );
  const placed = packGrid(
    sorted.map((c) => ({ name: c.name, w: c.size[0], h: c.size[1] })),
    { maxRowW: opts.maxRowW ?? 4000, gap },
  );
  const posByName = new Map(placed.map((p) => [p.name, p]));

  const frames = sorted.map((c) => {
    const p = posByName.get(c.name);
    return {
      name: c.name,
      w: c.size[0],
      h: c.size[1],
      x: p.x,
      y: p.y,
      bg: hasBg(c) ? `${c.name}.png` : null,
      texts: compactTexts(c),
    };
  });

  return { schema: PLAN_SCHEMA, page, gap, frames };
}

/** bg PNG filenames the compositor must render (one per component with pixels). */
export function bgRenderList(components) {
  return components
    .filter(hasBg)
    .map((c) => `${c.name}.png`)
    .sort();
}
