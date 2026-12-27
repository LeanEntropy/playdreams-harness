import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildPreviewHtml, emitWebUi } from "./emit-web.mjs";
import { activeEngineMap, resolveScreen } from "./ui-resolve.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FX = join(HERE, "__fixtures__", "emit-web");
const SPEC = JSON.parse(readFileSync(join(FX, "title.spec.json"), "utf8"));

function baseSpec(elements, extra = {}) {
  return {
    screen: "s",
    viewport: { width: 100, height: 100 },
    palette: {},
    typography: {},
    styles: {},
    elements,
    ...extra,
  };
}

test("emit-web golden: a resolved title spec emits the expected fragment + css", () => {
  const { html, css } = emitWebUi(SPEC);
  assert.equal(
    html,
    readFileSync(join(FX, "title.html"), "utf8"),
    "html drifted from golden — re-review then regenerate the fixture",
  );
  assert.equal(
    css,
    readFileSync(join(FX, "title.css"), "utf8"),
    "css drifted from golden — re-review then regenerate the fixture",
  );
});

test("emit-web is deterministic (same spec -> byte-identical output)", () => {
  const a = emitWebUi(SPEC);
  const b = emitWebUi(SPEC);
  assert.equal(a.html, b.html);
  assert.equal(a.css, b.css);
});

test("one root container per screen; element ids are screen-scoped with data-id carrying the semantic id", () => {
  const { html } = emitWebUi(SPEC);
  assert.match(
    html,
    /^<section id="title-screen" class="pd-screen pd-screen--menu" data-screen="title"/,
  );
  assert.match(html, /<button type="button" id="title-play" data-id="play"/);
  assert.match(html, /<span id="title-version" data-id="version"/);
});

test("anchor + min_size -> absolute placement; a named style becomes a shared reusable class", () => {
  const { html } = emitWebUi(SPEC);
  assert.match(
    html,
    /id="title-play"[^>]*style="position: absolute; left: 210px; top: 1086px; width: 300px; height: 92px; font-size: 64px; font-family: var\(--font-button\)"/,
  );
  assert.match(html, /class="pd-el pd-button pd-style--pill_primary"/);
});

test("box-shadow + border + corner-radius compile onto the shared style class", () => {
  const { css } = emitWebUi(SPEC);
  assert.match(
    css,
    /\.pd-style--pill_primary \{[\s\S]*box-shadow: 0px 4px 6px #00000066;[\s\S]*\}/,
  );
  assert.match(css, /border: 3px solid #ffdf7a;/);
  assert.match(css, /border-radius: 46px;/);
});

test("an unconfigured font role falls back to sans-serif (no @font-face); a configured one registers exactly one", () => {
  const { css } = emitWebUi(SPEC);
  assert.match(css, /--font-link: sans-serif;/);
  assert.match(css, /--font-button: "Baloo2", sans-serif;/);
  const faceCount = (css.match(/@font-face/g) ?? []).length;
  assert.equal(faceCount, 1, "exactly one @font-face for the one configured font path");
});

test("tokens become CSS custom properties on :root", () => {
  const { css } = emitWebUi(SPEC);
  assert.match(css, /--palette-bronze: #9d6232;/);
  assert.match(css, /--palette-ink: #1c1b19;/);
});

test("the safe-area box is a positioned ancestor inset by env(); the screen root itself is edge-to-edge", () => {
  const { css } = emitWebUi(SPEC);
  assert.match(
    css,
    /\.pd-safe \{\s*position: absolute;\s*inset: env\(safe-area-inset-top, 0px\) env\(safe-area-inset-right, 0px\) env\(safe-area-inset-bottom, 0px\) env\(safe-area-inset-left, 0px\);\s*\}/,
  );
  const root = css.split(".pd-screen {")[1].split("}")[0];
  assert.ok(!root.includes("padding"), "root padding moves flow content only — never the fix");
});

// REGRESSION: root padding left every `position: absolute` element under the notch. Each anchor mode
// must resolve against the `.pd-safe` box, never the screen root.
const anchored = (preset, offset_x, offset_y, min_size = [100, 50]) => ({
  id: preset,
  node_type: "button",
  sem_node: "button",
  text: preset,
  anchor: { preset, offset_x, offset_y },
  min_size,
});
const placement = (html, id) => html.split(`id="s-${id}"`)[1].split('style="')[1].split('"')[0];

test("every anchor mode (corners, edges, centre, stretch) is placed inside the .pd-safe box", () => {
  const cases = {
    top_left: "left: 10px; top: 20px; width: 100px; height: 50px",
    top_right: "left: calc(100% - 110px); top: 20px; width: 100px; height: 50px",
    bottom_left: "left: 10px; top: calc(100% - 70px); width: 100px; height: 50px",
    bottom_right: "left: calc(100% - 110px); top: calc(100% - 70px); width: 100px; height: 50px",
    center_top: "left: calc(50% - 50px); top: 20px; width: 100px; height: 50px",
    center_bottom: "left: calc(50% - 50px); top: calc(100% - 70px); width: 100px; height: 50px",
    center_left: "left: 10px; top: calc(50% - 25px); width: 100px; height: 50px",
    center_right: "left: calc(100% - 110px); top: calc(50% - 25px); width: 100px; height: 50px",
    center: "left: calc(50% - 50px); top: calc(50% - 25px); width: 100px; height: 50px",
    top_wide: "left: 0; right: 0; top: 20px; height: 50px",
    bottom_wide: "left: 0; right: 0; top: calc(100% - 70px); height: 50px",
    left_wide: "left: 10px; top: 0; bottom: 0; width: 100px",
    right_wide: "left: calc(100% - 110px); top: 0; bottom: 0; width: 100px",
    full_rect: "left: 0; right: 0; top: 0; bottom: 0",
  };
  const off = (p) => ({
    x: /right/.test(p) ? -110 : /^center(_top|_bottom)?$/.test(p) ? -50 : 10,
    y: /bottom/.test(p) ? -70 : /^center(_left|_right)?$/.test(p) ? -25 : 20,
  });
  const els = Object.keys(cases).map((p) => anchored(p, off(p).x, off(p).y));
  const { html } = emitWebUi(baseSpec(els));
  const body = html.replace(/^<section[^>]*>/, "").replace(/<\/section>\n$/, "");
  assert.ok(body.startsWith('<div class="pd-safe">') && body.endsWith("</div>"));
  assert.equal((body.match(/class="pd-safe"/g) ?? []).length, 1, "one run, one safe box");
  for (const [preset, want] of Object.entries(cases))
    assert.equal(placement(html, preset), `position: absolute; ${want}`, preset);
});

test("numeric Godot anchor presets resolve like their names", () => {
  const { html } = emitWebUi(baseSpec([anchored(3, -110, -70)]));
  assert.match(html, /left: calc\(100% - 110px\); top: calc\(100% - 70px\)/);
});

test("full-bleed art stays edge-to-edge in the root; text/controls never bleed, even full_rect", () => {
  const spec = baseSpec([
    { id: "bg", node_type: "img", sem_node: "image", asset: "/bg.png", anchor_preset: "full_rect" },
    { id: "hud", node_type: "span", sem_node: "text", text: "x", anchor_preset: "full_rect" },
    anchored("top_left", 0, 0),
    {
      id: "scrim",
      node_type: "div",
      sem_node: "panel",
      anchor_preset: "full_rect",
      children: [anchored("center", -50, -25)],
    },
  ]);
  const { html } = emitWebUi(spec);
  const body = html.replace(/^<section[^>]*>/, "");
  assert.ok(body.startsWith('<img id="s-bg"'), "bleed art is a direct child of the screen root");
  assert.match(
    body,
    /\/><div class="pd-safe"><span id="s-hud"[\s\S]*?<\/button><\/div><div id="s-scrim"/,
  );
  assert.match(
    html,
    /<div id="s-scrim" data-id="scrim" class="pd-el pd-panel" style="[^"]*"><div class="pd-safe"><button type="button" id="s-center"/,
    "a bleed element's children get their own safe box; paint order is kept (scrim over the run)",
  );
});

test("the preview page owns its viewport meta, so it sets viewport-fit=cover (env() insets are 0 without it)", () => {
  const out = buildPreviewHtml([{ screen: "a", html: "<section>A</section>\n" }]);
  assert.match(out, /<meta name="viewport" content="[^"]*viewport-fit=cover[^"]*" \/>/);
});

test("a text node's color_key is the text color, not a background (no spurious background-color)", () => {
  const { html } = emitWebUi(SPEC);
  const versionEl = html.split('id="title-version"')[1].split("</span>")[0];
  assert.match(versionEl, /color: var\(--palette-ink\)/);
  assert.ok(
    !versionEl.includes("background-color"),
    "a text element's color_key must not become a background",
  );
});

test("toggle/checkbox: a native checkbox has no label text, so it gets a synthetic wrapping <label>", () => {
  const { html } = emitWebUi(SPEC);
  assert.match(
    html,
    /<label class="pd-el-wrap pd-toggle-wrap"><input type="checkbox" id="title-sound" data-id="sound" class="pd-el pd-toggle" \/><span class="pd-toggle-text">Sound<\/span><\/label>/,
  );
});

test("gap fallback: vslider (no native vertical range) gets the pd-vslider CSS rotation class", () => {
  const spec = baseSpec([{ id: "vol", node_type: "input", sem_node: "vslider" }]);
  const { html, css } = emitWebUi(spec);
  assert.match(html, /<input type="range" id="s-vol" data-id="vol" class="pd-el pd-vslider" \/>/);
  assert.match(css, /\.pd-vslider \{ writing-mode: vertical-lr; \}/);
});

test("gap fallback: dropdown has no per-option data, so it emits an empty <select> with an aria-label", () => {
  const spec = baseSpec([
    { id: "opts", node_type: "select", sem_node: "dropdown", text: "Difficulty" },
  ]);
  const { html } = emitWebUi(spec);
  assert.match(
    html,
    /<select id="s-opts" data-id="opts" class="pd-el pd-dropdown" aria-label="Difficulty"><\/select>/,
  );
});

test("progress/slider are emitted bare (no value/min/max) — matches the Godot/Unity emitters", () => {
  const spec = baseSpec([{ id: "hp", node_type: "progress", sem_node: "progress" }]);
  const { html } = emitWebUi(spec);
  assert.equal(html.includes('value="'), false);
  assert.match(html, /<progress id="s-hp" data-id="hp" class="pd-el pd-progress"><\/progress>/);
});

test("grid columns + separation compile to grid-template-columns + gap", () => {
  const spec = baseSpec([
    { id: "g", node_type: "div", sem_node: "grid", columns: 3, separation: 8, children: [] },
  ]);
  const { html } = emitWebUi(spec);
  assert.match(
    html,
    /class="pd-el pd-grid" style="grid-template-columns: repeat\(3, 1fr\); gap: 8px"/,
  );
});

test("style states compile to CSS pseudo-classes (:hover/:active/:disabled)", () => {
  const spec = baseSpec(
    [{ id: "b", node_type: "button", sem_node: "button", text: "Go", style: "btn" }],
    {
      styles: {
        btn: {
          type: "CSSRule",
          bg_color: "#111",
          hover: { bg_color: "#222" },
          pressed: { bg_color: "#333" },
          disabled: { bg_color: "#444" },
        },
      },
    },
  );
  const { css } = emitWebUi(spec);
  assert.match(css, /\.pd-style--btn:hover \{\s*background-color: #222;\s*\}/);
  assert.match(css, /\.pd-style--btn:active \{\s*background-color: #333;\s*\}/);
  assert.match(css, /\.pd-style--btn:disabled \{\s*background-color: #444;\s*\}/);
});

// REGRESSION, the web half of the pair in emit-godot.test.mjs: an `Array.isArray` guard here
// silently dropped every SCALAR content_margin, so the HTML mockup under-represented real panel
// padding while the Godot theme lost it outright. One shared normaliser, one answer.
test("content_margin: a SCALAR becomes padding, and the array keeps CSS's t r b l order", () => {
  const scalar = emitWebUi(
    baseSpec([{ id: "p", node_type: "panel", sem_node: "panel", style: "card" }], {
      styles: { card: { type: "CSSRule", bg_color: "#111", content_margin: 12 } },
    }),
  ).css;
  assert.match(scalar, /padding: 12px 12px 12px 12px;/);
  const arr = emitWebUi(
    baseSpec([{ id: "p", node_type: "panel", sem_node: "panel", style: "card" }], {
      styles: { card: { type: "CSSRule", bg_color: "#111", content_margin: [1, 2, 3, 4] } },
    }),
  ).css;
  assert.match(arr, /padding: 2px 3px 4px 1px;/, "spec order is [l,t,r,b]; CSS order is t r b l");
});

test("buildPreviewHtml inlines every screen fragment, sorted, behind a screen-switcher (the only JS)", () => {
  const out = buildPreviewHtml([
    { screen: "b", html: "<section>B</section>\n" },
    { screen: "a", html: "<section>A</section>\n" },
  ]);
  assert.match(out, /<link rel="stylesheet" href="\.\/ui\.css" \/>/);
  const aIdx = out.indexOf('data-preview-screen="a"');
  const bIdx = out.indexOf('data-preview-screen="b"');
  assert.ok(aIdx > 0 && bIdx > aIdx, "screens are sorted alphabetically regardless of input order");
  assert.match(out, /<section>A<\/section>/);
  assert.match(out, /<section>B<\/section>/);
  assert.equal(
    (out.match(/<script>/g) ?? []).length,
    1,
    "no JS beyond the one screen-switcher script",
  );
});

test("buildPreviewHtml is deterministic regardless of input order", () => {
  const a = buildPreviewHtml([
    { screen: "b", html: "<p>B</p>" },
    { screen: "a", html: "<p>A</p>" },
  ]);
  const b = buildPreviewHtml([
    { screen: "a", html: "<p>A</p>" },
    { screen: "b", html: "<p>B</p>" },
  ]);
  assert.equal(a, b);
});

test("the example in the web-ui-generation skill builds a screen with every element in its place", () => {
  const skill = readFileSync(
    join(HERE, "..", "engines", "web", "skills", "web-ui-generation", "SKILL.md"),
    "utf8",
  );
  const [tokens, template, instance] = [...skill.matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) =>
    JSON.parse(m[1]),
  );
  const engineMap = activeEngineMap("web");
  const { uiSpec } = resolveScreen({ tokens, template, instance, engineMap });
  const { html } = emitWebUi(uiSpec);
  assert.match(html, />Paused</);
  for (const { id } of template.elements) {
    const style = html.match(new RegExp(`data-id="${id}"[^>]*style="([^"]*)"`))?.[1] ?? "";
    assert.match(style, /left: [1-9]\d*px; top: [1-9]\d*px; width: \d+px; height: \d+px/, id);
  }
});
