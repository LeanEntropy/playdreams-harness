import assert from "node:assert/strict";
import { test } from "node:test";
import { remoteUrls, renderOverlay, textLayerHtml } from "./overlay-render.mjs";
import { encodePng } from "./png-codec.mjs";

const data = {
  text_template: "x",
  font_family: "Inter",
  font_weight: 400,
  font_style: "normal",
  size: 40,
  color: "#FFFFFF",
  align: "center",
  bbox: [{ x: 0, y: 0, w: 8, h: 4 }],
  line_height: 1.2,
  letter_spacing: 0,
  overflow: "shrink",
  canvas_width: 8,
  canvas_height: 4,
};

function fakes({ fit = 12, ink = true } = {}) {
  const calls = [];
  const px = Buffer.alloc(8 * 4 * 4);
  if (ink) px[3] = 255;
  const png = encodePng({ width: 8, height: 4, data: px });
  const page = {
    calls,
    send: async (method, params) => calls.push({ method, params }),
    evaluate: async (expr) => (expr.includes("overlay-text") ? fit : true),
    close: () => calls.push({ method: "close" }),
  };
  const deps = {
    discoverBrowser: () => ({ path: "chrome", kind: "chrome" }),
    launchPage: async () => ({ ok: true, page }),
    screenshot: async () => png,
  };
  return { page, deps };
}

test("no browser is unverifiable, with the install hint", async () => {
  const deps = { discoverBrowser: () => null };
  const r = await renderOverlay({ kind: "text", data, text: "x", deps });
  assert.equal(r.ok, false);
  assert.equal(r.unverifiable, true);
  assert.match(r.reason, /HARNESS_CHROME_BIN/);
});

test("the page gets a transparent background and is closed", async () => {
  const { page, deps } = fakes();
  const r = await renderOverlay({ kind: "text", data, text: "x", deps });
  assert.equal(r.ok, true);
  const bg = page.calls.find((c) => c.method === "Emulation.setDefaultBackgroundColorOverride");
  assert.equal(bg.params.color.a, 0);
  assert.equal(page.calls.at(-1).method, "close");
});

test("text that cannot fit even at the minimum size fails", async () => {
  const { deps } = fakes({ fit: -1 });
  const r = await renderOverlay({ kind: "text", data, text: "x", deps });
  assert.equal(r.ok, false);
  assert.match(r.reason, /cannot fit/);
});

test("a fully transparent render fails instead of shipping a blank card", async () => {
  const { deps } = fakes({ ink: false });
  const r = await renderOverlay({ kind: "text", data, text: "x", deps });
  assert.equal(r.ok, false);
  assert.match(r.reason, /fully transparent/);
});

test("text is HTML-escaped exactly once in a text layer", () => {
  const html = textLayerHtml(data, "A & <b>", { family: "Inter", head: "", css: "" });
  assert.ok(html.includes("A &amp; &lt;b&gt;"));
  assert.ok(!html.includes("&amp;amp;"));
});

test("remote URLs outside Google Fonts and the allow-list are reported", () => {
  const html =
    '<img src="https://cdn.example.com/a.png"><link href="https://fonts.googleapis.com/css2?x">';
  assert.deepEqual(remoteUrls(html), ["https://cdn.example.com/a.png"]);
  assert.deepEqual(remoteUrls(html, ["https://cdn.example.com/"]), []);
});
