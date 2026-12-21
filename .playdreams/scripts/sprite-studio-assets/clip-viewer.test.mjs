// The shared clip viewer (plan 2026-11-20 §6.7, Task V3): the clip keeps its aspect, only the
// height is resizable (drag handle + keyboard), portrait clips start tall, and a dragged height is
// remembered per viewer kind and orientation — storage that throws never breaks the page.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clampHeight,
  heightBounds,
  initialHeight,
  keyHeight,
  orientationOf,
  rememberHeight,
  renderClipViewer,
  separatorAria,
  storageKey,
  storedHeight,
  viewerHeight,
} from "./clip-viewer.js";

const VH = 1000; // viewport height: bounds 160..900, portrait start 700

function memStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    map: m,
  };
}
const throwing = {
  getItem() {
    throw new Error("SecurityError");
  },
  setItem() {
    throw new Error("QuotaExceeded");
  },
};

test("initialHeight: 9:16 starts at 70% of the viewport; 1:1 and 16:9 keep 260px", () => {
  assert.equal(initialHeight({ width: 1080, height: 1920 }, VH), 700);
  assert.equal(initialHeight({ width: 512, height: 512 }, VH), 260);
  assert.equal(initialHeight({ width: 1920, height: 1080 }, VH), 260);
  assert.equal(initialHeight({ width: 0, height: 0 }, VH), 260, "unknown size: today's height");
  assert.equal(orientationOf(1080, 1920), "portrait");
  assert.equal(orientationOf(1000, 1150), "landscape", "ratio 1.15 is not portrait");
  assert.equal(orientationOf(1000, 1151), "portrait");
  assert.equal(orientationOf(1920, 1080), "landscape");
});

test("heights clamp to 160px and 90% of the viewport", () => {
  assert.deepEqual(heightBounds(VH), { min: 160, max: 900 });
  assert.equal(clampHeight(40, VH), 160);
  assert.equal(clampHeight(5000, VH), 900);
  assert.equal(clampHeight(333.6, VH), 334);
  assert.equal(clampHeight(Number.NaN, VH), 160);
  // A short window: the portrait start clamps, and the max never drops below the min.
  assert.equal(initialHeight({ width: 9, height: 16 }, 200), 160);
  assert.deepEqual(heightBounds(100), { min: 160, max: 160 });
});

test("keyboard: Up/Down 16px, Shift 64px, Home/End to the bounds, other keys ignored", () => {
  assert.equal(keyHeight("ArrowDown", { shift: false }, 300, VH), 316);
  assert.equal(keyHeight("ArrowUp", { shift: false }, 300, VH), 284);
  assert.equal(keyHeight("ArrowDown", { shift: true }, 300, VH), 364);
  assert.equal(keyHeight("ArrowUp", { shift: true }, 300, VH), 236);
  assert.equal(keyHeight("Home", {}, 300, VH), 160);
  assert.equal(keyHeight("End", {}, 300, VH), 900);
  assert.equal(keyHeight("ArrowUp", { shift: true }, 170, VH), 160, "clamped at the min");
  assert.equal(keyHeight("ArrowDown", { shift: true }, 890, VH), 900, "clamped at the max");
  assert.equal(keyHeight("ArrowLeft", {}, 300, VH), null);
  assert.equal(keyHeight("Enter", {}, 300, VH), null);
});

test("the handle is a horizontal separator carrying now/min/max", () => {
  assert.deepEqual(separatorAria(420, VH), {
    role: "separator",
    "aria-orientation": "horizontal",
    "aria-valuenow": "420",
    "aria-valuemin": "160",
    "aria-valuemax": "900",
  });
  const html = renderClipViewer({
    kind: "take",
    videoId: "clip-video",
    clip: "/x?a=1&b=<2>",
    viewportH: VH,
  });
  assert.match(html, /class="clip-viewer"[^>]*data-kind="take"/);
  assert.match(
    html,
    /<video id="clip-video" class="cv-video"[^>]*data-clip="\/x\?a=1&amp;b=&lt;2&gt;"/,
  );
  assert.match(html, /role="separator"/);
  assert.match(html, /aria-orientation="horizontal"/);
  assert.match(html, /tabindex="0"/);
  assert.match(html, /aria-valuenow="260" aria-valuemin="160" aria-valuemax="900"/);
  assert.doesNotMatch(html, /style=/, "class names only in markup");
  assert.throws(() => renderClipViewer({ kind: "Bad Kind" }), /kind/);
});

test("a stored height wins over the automatic one, per kind and per orientation", () => {
  const s = memStorage();
  const portrait = { width: 1080, height: 1920 };
  const landscape = { width: 1920, height: 1080 };
  assert.equal(viewerHeight({ storage: s, kind: "take", ...portrait, viewportH: VH }), 700);
  assert.equal(rememberHeight(s, "take", "portrait", 480), true);
  assert.equal(s.map.get(storageKey("take", "portrait")), "480");
  assert.equal(storageKey("take", "portrait"), "ss.clipViewer.take.portrait");
  assert.equal(viewerHeight({ storage: s, kind: "take", ...portrait, viewportH: VH }), 480);
  // Another orientation and another kind keep their automatic heights.
  assert.equal(viewerHeight({ storage: s, kind: "take", ...landscape, viewportH: VH }), 260);
  assert.equal(viewerHeight({ storage: s, kind: "drawer", ...portrait, viewportH: VH }), 700);
  rememberHeight(s, "take", "landscape", 300);
  assert.equal(viewerHeight({ storage: s, kind: "take", ...landscape, viewportH: VH }), 300);
  // A stored value is still clamped to today's viewport; junk is ignored.
  assert.equal(viewerHeight({ storage: s, kind: "take", ...portrait, viewportH: 400 }), 360);
  s.setItem(storageKey("drawer", "landscape"), "tall");
  assert.equal(storedHeight(s, "drawer", "landscape"), null);
  assert.equal(viewerHeight({ storage: s, kind: "drawer", ...landscape, viewportH: VH }), 260);
});

test("storage that throws, or none at all, falls back silently to the automatic height", () => {
  const portrait = { width: 1080, height: 1920 };
  assert.equal(storedHeight(throwing, "take", "portrait"), null);
  assert.equal(rememberHeight(throwing, "take", "portrait", 400), false);
  assert.equal(viewerHeight({ storage: throwing, kind: "take", ...portrait, viewportH: VH }), 700);
  assert.equal(storedHeight(undefined, "take", "portrait"), null);
  assert.equal(rememberHeight(null, "take", "portrait", 400), false);
  assert.equal(viewerHeight({ storage: undefined, kind: "take", ...portrait, viewportH: VH }), 700);
});

test("the video SCALES with the box: one minmax(0,1fr) track, the video at 100% with no min size", async () => {
  // An auto grid track grows to the video's intrinsic height, so the overflow-hidden box cropped the
  // clip on a drag instead of scaling it (field report). The CSS must pin the track to the box.
  const { readFileSync } = await import("node:fs");
  const css = readFileSync(new URL("./clip-viewer.css", import.meta.url), "utf8");
  const rule = (sel) => {
    const at = css.indexOf(`${sel}{`);
    return at < 0 ? "" : css.slice(at + sel.length + 1, css.indexOf("}", at));
  };
  const box = rule("body.sprite-studio .clip-viewer .cv-box");
  assert.match(box, /grid-template:minmax\(0,1fr\)\/minmax\(0,1fr\)/);
  const video = rule("body.sprite-studio .clip-viewer .cv-video");
  for (const d of ["width:100%", "height:100%", "min-height:0", "object-fit:contain"])
    assert.ok(video.includes(d), d);
});
