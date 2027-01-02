// The studio layout's one sanctioned overlay, held in code beside studio-layout.test.mjs (which
// keeps every panel a docked column): the image lightbox may lay over the viewport, and only it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const asset = (dir, name) => readFileSync(join(HERE, dir, name), "utf8");
const rules = (dir, name) => asset(dir, name).replace(/\/\*[\s\S]*?\*\//g, "");

// The ONE sanctioned overlay: the image lightbox (studio-lightbox.js / .css). Overlay styles
// (a fixed position: a layer over the viewport) are allowed in a rule only when EVERY selector of
// that rule is the lightbox's own; everywhere else on the Images, Gallery and chat surfaces the
// docked-column rules above still hold.
const LIGHTBOX = ".ss-lightbox";
const OVERLAY_STYLE = /position:\s*fixed/;
const PANEL_SHEETS = [
  "sprite-studio-gallery.css",
  "sprite-studio-images.css",
  "studio-chat.css",
  "studio-chat-log.css",
  "studio-lightbox.css",
];
const overlayRules = (css) =>
  [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)]
    .filter((m) => OVERLAY_STYLE.test(m[2]))
    .map((m) => m[1].trim());
const isLightbox = (selector) =>
  selector.split(",").every((s) => s.trim() === LIGHTBOX || s.trim().startsWith(`${LIGHTBOX} `));

test("overlay styles on the panel pages belong to the lightbox's own selector and nothing else", () => {
  for (const name of PANEL_SHEETS)
    for (const sel of overlayRules(rules("sprite-studio-assets", name)))
      assert.ok(isLightbox(sel), `${name}: "${sel}" is an overlay outside the lightbox`);
  const lb = overlayRules(rules("sprite-studio-assets", "studio-lightbox.css"));
  assert.deepEqual(lb, [LIGHTBOX], "the lightbox stylesheet positions exactly .ss-lightbox");
  // The modal markup lives only in the lightbox module, never in the pages or the chat.
  for (const f of [
    "images.js",
    "images-view.js",
    "gallery.js",
    "gallery-view.js",
    "studio-thread.js",
  ])
    assert.doesNotMatch(asset("sprite-studio-assets", f), /aria-modal|<dialog|showModal/, f);
  assert.match(asset("sprite-studio-assets", "studio-lightbox.js"), /aria-modal/);
});

test("the lightbox exception is narrow: the same overlay under any other selector is refused", () => {
  for (const sel of [".ss-lightbox", ".ss-lightbox img", ".ss-lightbox, .ss-lightbox img"])
    assert.ok(isLightbox(sel), sel);
  for (const sel of [
    ".g-drawer",
    ".sc-panel",
    ".ss-lightbox-other",
    "body .ss-lightbox",
    ".ss-lightbox, .sc-panel",
  ])
    assert.ok(!isLightbox(sel), sel);
  const planted = ".sc-panel{position: fixed;inset: 0;} .ss-lightbox{position: fixed;inset: 0;}";
  assert.deepEqual(
    overlayRules(planted).filter((s) => !isLightbox(s)),
    [".sc-panel"],
    "a planted overlay elsewhere is caught",
  );
});
