// web-text-probe — the function run-web-capture.mjs hands to Playwright's page.evaluate on the
// SAME page state as the screenshot. It is serialised into the browser, so it must stay
// self-contained (no imports, no outer variables). Output is in CSS px; lib/capture-rects.mjs
// webRectsDoc converts it to image px. What it cannot see: text drawn INTO a <canvas> (Phaser text,
// three.js sprites) — only DOM-overlay text exists for it; the sidecar says so (`canvasText`).
//
// One item per element that directly owns non-blank text: its text nodes' tight bounding box
// (a Range, not the element box), clipped to the viewport, plus the computed font size, colour,
// opacity product up the tree, -webkit-text-stroke and text-shadow colour.
export function domTextProbe(max = 2000) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const items = [];
  const pathOf = (el) => {
    const parts = [];
    for (let e = el; e?.tagName && parts.length < 5; e = e.parentElement) {
      if (e.id) {
        parts.unshift(`#${e.id}`);
        break;
      }
      const sibs = e.parentElement ? [...e.parentElement.children] : [e];
      parts.unshift(`${e.tagName.toLowerCase()}:nth-child(${sibs.indexOf(e) + 1})`);
    }
    return parts.join(" > ");
  };
  const all = document.body ? document.body.querySelectorAll("*") : [];
  let truncated = false;
  for (const el of all) {
    const texts = [...el.childNodes].filter((c) => c.nodeType === 3 && c.textContent.trim());
    if (!texts.length) continue;
    if (items.length >= max) {
      truncated = true;
      break;
    }
    const cs = getComputedStyle(el);
    let hidden = cs.visibility !== "visible";
    let opacity = 1;
    for (let p = el; p?.tagName; p = p.parentElement) {
      const s = p === el ? cs : getComputedStyle(p);
      if (s.display === "none") hidden = true;
      opacity *= Number(s.opacity);
    }
    const range = document.createRange();
    range.setStartBefore(texts[0]);
    range.setEndAfter(texts[texts.length - 1]);
    const r = range.getBoundingClientRect();
    const x = Math.max(0, r.left);
    const y = Math.max(0, r.top);
    const w = Math.max(0, Math.min(vw, r.right) - x);
    const h = Math.max(0, Math.min(vh, r.bottom) - y);
    const shadow = cs.textShadow && cs.textShadow !== "none" ? cs.textShadow : null;
    items.push({
      name: el.id || el.tagName.toLowerCase(),
      path: pathOf(el),
      tag: el.tagName.toLowerCase(),
      text: texts.map((t) => t.textContent.trim()).join(" "),
      visible: !hidden && opacity > 0 && w > 0 && h > 0,
      rect: { x, y, w, h },
      fontPx: Number.parseFloat(cs.fontSize) || 0,
      color: cs.color,
      opacity,
      strokePx: Number.parseFloat(cs.webkitTextStrokeWidth) || 0,
      strokeColor: cs.webkitTextStrokeColor,
      shadow: shadow ? (shadow.match(/rgba?\([^)]*\)/) || ["rgb(0, 0, 0)"])[0] : null,
    });
  }
  return {
    innerWidth: vw,
    innerHeight: vh,
    dpr: window.devicePixelRatio || 1,
    canvases: document.querySelectorAll("canvas").length,
    truncated,
    items,
  };
}
