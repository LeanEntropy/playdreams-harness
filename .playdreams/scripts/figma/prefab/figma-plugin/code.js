// Prefab to Figma Importer — plugin main thread. Consumes a bundle.json
// ({ plan, images }) produced by prefab-to-figma.mjs and builds ONE Figma
// COMPONENT per frame: a "bg" image layer (the pre-composited 9-slice/tint PNG)
// plus LIVE, editable TEXT layers positioned from the plan. Nothing about the
// text is baked. Idempotent: re-running updates each component by name in place.
//
// Deterministic input in, same nodes out. No network (see manifest networkAccess).

figma.showUI(__html__, { width: 380, height: 320 });

function hexToRgb(hex) {
  const h = String(hex || "#000000").replace(/^#/, "");
  const n = h.length >= 6 ? h : "000000";
  return {
    r: parseInt(n.slice(0, 2), 16) / 255,
    g: parseInt(n.slice(2, 4), 16) / 255,
    b: parseInt(n.slice(4, 6), 16) / 255,
  };
}

const ALIGN = { left: "LEFT", center: "CENTER", right: "RIGHT" };

// Candidate weights per family; first that loads wins. Falls back to Inter.
const FONT_STYLES = {
  Sen: ["ExtraBold", "Bold", "SemiBold", "Medium", "Regular"],
  Cairo: ["Bold", "SemiBold", "Medium", "Regular"],
};
const fontCache = new Map(); // family -> resolved {family, style} | null

async function resolveFont(family) {
  if (fontCache.has(family)) return fontCache.get(family);
  const styles = FONT_STYLES[family] || ["Regular"];
  for (const style of styles) {
    try { await figma.loadFontAsync({ family, style }); fontCache.set(family, { family, style }); return { family, style }; }
    catch (e) { /* try next */ }
  }
  // fallback
  try { await figma.loadFontAsync({ family: "Inter", style: "Regular" }); const fb = { family: "Inter", style: "Regular" }; fontCache.set(family, fb); return fb; }
  catch (e) { fontCache.set(family, null); return null; }
}

async function ensurePage(name) {
  await figma.loadAllPagesAsync();
  let page = figma.root.children.find((p) => p.name === name);
  if (!page) { page = figma.createPage(); page.name = name; }
  await figma.setCurrentPageAsync(page);
  return page;
}

function makeBgLayer(comp, w, h, b64) {
  const rect = figma.createRectangle();
  rect.name = "bg";
  rect.resize(Math.max(1, w), Math.max(1, h));
  rect.x = 0; rect.y = 0;
  const bytes = figma.base64Decode(b64);
  const image = figma.createImage(bytes);
  rect.fills = [{ type: "IMAGE", scaleMode: "FILL", imageHash: image.hash }];
  comp.appendChild(rect);
  return rect;
}

async function makeTextLayer(comp, tl) {
  const font = await resolveFont(tl.f || "Sen");
  if (!font) return null;
  const t = figma.createText();
  t.name = tl.t && tl.t.length ? tl.t : "text";
  t.fontName = font;
  t.fontSize = Math.max(1, tl.s || 24);
  t.characters = String(tl.t == null ? "" : tl.t);
  t.textAutoResize = "NONE";
  const [x, y, w, h] = tl.r || [0, 0, 100, 40];
  t.resize(Math.max(1, w), Math.max(1, h));
  t.x = x; t.y = y;
  t.textAlignHorizontal = ALIGN[tl.a] || "CENTER";
  t.textAlignVertical = "CENTER";
  t.fills = [{ type: "SOLID", color: hexToRgb(tl.c) }];
  comp.appendChild(t);
  return t;
}

async function build(bundle) {
  const plan = bundle.plan;
  const images = bundle.images || {};
  const page = await ensurePage(plan.page || "Imported Prefabs");

  const existing = new Map();
  for (const child of page.children) if (child.type === "COMPONENT") existing.set(child.name, child);

  const built = [];
  let i = 0;
  for (const frame of plan.frames) {
    i++;
    if (i % 10 === 0 || i === plan.frames.length) {
      figma.ui.postMessage({ type: "progress", text: `Building ${i}/${plan.frames.length}…` });
    }
    let comp = existing.get(frame.name);
    if (comp) { for (const c of [...comp.children]) c.remove(); }
    else { comp = figma.createComponent(); comp.name = frame.name; page.appendChild(comp); }
    comp.resizeWithoutConstraints(Math.max(1, frame.w), Math.max(1, frame.h));
    comp.x = frame.x; comp.y = frame.y;
    comp.fills = [];

    if (frame.bg && images[frame.bg]) makeBgLayer(comp, frame.w, frame.h, images[frame.bg]);
    for (const tl of frame.texts || []) await makeTextLayer(comp, tl);
    built.push(comp);
  }

  if (built.length) {
    figma.currentPage.selection = built;
    figma.viewport.scrollAndZoomIntoView(built);
  }
  figma.ui.postMessage({ type: "done", text: `Done: ${built.length} components on page "${page.name}".` });
  figma.notify(`Prefab import: ${built.length} components built.`);
}

figma.ui.onmessage = async (msg) => {
  if (msg.type !== "build") return;
  try { await build(msg.bundle); }
  catch (e) { figma.ui.postMessage({ type: "error", text: (e && e.message) || String(e) }); figma.notify("Prefab import failed: " + ((e && e.message) || e)); }
};
