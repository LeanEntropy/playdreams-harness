// The owner's compact page header, held in code beside studio-layout.test.mjs: every studio page
// (Gallery, Images, Sprites, Settings) opens with the ONE shared header (ss-common.js pageHead), a
// single tinted row with a small title, the subtitle truncating on the same row and the page's
// actions at its right end. The band is a theme token, so it reads in dark and light alike.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { pageHead } from "./sprite-studio-assets/ss-common.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const asset = (name) => readFileSync(join(HERE, "sprite-studio-assets", name), "utf8");
const rules = (name) => asset(name).replace(/\/\*[\s\S]*?\*\//g, "");

test("pageHead is one row: title, a truncating subtitle with its tooltip, actions at the end", () => {
  const h = pageHead("<Images>", "a <code>sub</code>", '<button id="x">Create</button>');
  assert.match(h, /^<header class="screen-head"><h1 class="screen-title">&lt;Images&gt;<\/h1>/);
  assert.match(h, /<p class="screen-sub" title="a sub">a <code>sub<\/code><\/p>/);
  assert.match(h, /<div class="ph-actions"><button id="x">Create<\/button><\/div><\/header>$/);
  assert.equal(
    pageHead("Gallery"),
    '<header class="screen-head"><h1 class="screen-title">Gallery</h1></header>',
  );
});

test("every studio page builds its header with pageHead, never its own markup", () => {
  for (const f of ["gallery.js", "images.js", "settings.js", "list-view.js"]) {
    const src = asset(f);
    assert.match(src, /pageHead\("(Gallery|Images|Settings|Sprites)"/, f);
    assert.doesNotMatch(src, /class="screen-title"/, `${f}: no hand-built title`);
  }
  assert.match(
    asset("images.js"),
    /pageHead\("Images",[^)]*id="im-open">Create/,
    "Create sits in the row",
  );
});

test("the header rules: a 48px tinted band, a 20-22px title, a one-line subtitle", () => {
  const css = rules("sprite-studio-dark.css");
  const head = /\.screen-head\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(head, /display:flex/);
  assert.match(head, /min-height:48px/);
  assert.match(head, /background:var\(--[a-z-]+\)/, "a theme-token band, no literal colour");
  assert.match(head, /border-left:3px solid var\(--accent\)/);
  assert.doesNotMatch(head, /#[0-9a-f]{3,8}\b|rgb/i);
  const size = Number(/\.screen-title\{[^}]*font-size:(\d+)px/.exec(css)?.[1]);
  assert.ok(size >= 20 && size <= 22, `title ${size}px`);
  assert.match(
    css,
    /\.screen-head \.screen-sub\{[^}]*white-space:nowrap[^}]*text-overflow:ellipsis/,
  );
});
