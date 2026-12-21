import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bandCapFor,
  captionLines,
  captionText,
  checkBandCap,
  computeBandHeight,
  DEFAULT_BAND_CAP_PCT,
  parseBandHeight,
  parseStroke,
} from "./marketing-band.mjs";
import { parseArgs } from "./marketing-shots.mjs";
import { buildBandHtml } from "./store-image-baker.mjs";
import { loadSpec } from "./store-spec.mjs";

// I102: `bake` band options — explicit height, text stroke, multi-line captions, and a cap warning.

test("parseBandHeight reads a fraction, a percent, or pixels; rejects junk", () => {
  assert.deepEqual(parseBandHeight("0.15"), { heightPct: 0.15 });
  assert.deepEqual(parseBandHeight("18%"), { heightPct: 0.18 });
  assert.deepEqual(parseBandHeight("320px"), { heightPx: 320 });
  assert.deepEqual(parseBandHeight("320"), { heightPx: 320 });
  for (const bad of ["", "abc", "0", "-5", "150%", "1.5"])
    assert.throws(() => parseBandHeight(bad), /--band-height/, bad);
});

test("the default computed band height is at or below the Play 20% cap", () => {
  const cap = bandCapFor(loadSpec("play"));
  assert.equal(cap, 0.2);
  for (const h of [1920, 2160, 2560]) {
    const px = computeBandHeight(h, {});
    assert.ok(px / h <= cap + 1e-9, `${px}/${h} over cap`);
    assert.equal(checkBandCap(h, {}, cap).ok, true);
  }
});

test("a band over the cap is flagged with a warning; px heights are measured per image", () => {
  const over = checkBandCap(1920, { heightPct: 0.3 }, 0.2);
  assert.equal(over.ok, false);
  assert.equal(over.heightPx, 576);
  assert.match(over.warning, /30\.0% .* 20% cap/);
  assert.equal(checkBandCap(1920, { heightPx: 384 }, 0.2).ok, true);
  assert.equal(checkBandCap(1920, { heightPx: 400 }, 0.2).ok, false);
  assert.equal(bandCapFor({ assets: [] }), DEFAULT_BAND_CAP_PCT);
});

test("parseStroke accepts width+colour, colour only, or width only", () => {
  assert.deepEqual(parseStroke("4px #000000"), { strokeWidth: 4, stroke: "#000000" });
  assert.deepEqual(parseStroke("#1a1a1a"), { strokeWidth: null, stroke: "#1a1a1a" });
  assert.deepEqual(parseStroke("6"), { strokeWidth: 6, stroke: "#000000" });
  assert.throws(() => parseStroke("thick"), /--stroke/);
});

test("multi-line --text: literal \\n and real newlines both split into lines", () => {
  assert.equal(captionText("MATCH\\nAND WIN"), "MATCH\nAND WIN");
  assert.deepEqual(captionLines("MATCH\nAND WIN"), ["MATCH", "AND WIN"]);
  assert.deepEqual(captionLines("ONE"), ["ONE"]);
});

test("parseArgs wires --band-height, --stroke and multi-line --text into the band", () => {
  const a = parseArgs(
    [
      "bake",
      "--store",
      "play",
      "--band-height",
      "15%",
      "--stroke",
      "3px #222222",
      "--text",
      "A\\nB",
    ],
    "/tmp",
  );
  assert.equal(a.band.heightPct, 0.15);
  assert.equal(a.band.stroke, "#222222");
  assert.equal(a.band.strokeWidth, 3);
  assert.equal(a.text, "A\nB");
});

test("buildBandHtml renders explicit band height, stroke, and one line per caption line", () => {
  const html = buildBandHtml({
    imageDataUri: "data:image/png;base64,",
    width: 1080,
    height: 1920,
    text: "MATCH <3\nAND WIN",
    band: { heightPx: 300, stroke: "#111111", strokeWidth: 5 },
  });
  assert.match(html, /\.band\{[^}]*height:300px/);
  assert.match(html, /-webkit-text-stroke:5px #111111/);
  assert.match(html, /MATCH &lt;3<br>AND WIN/);
  const plain = buildBandHtml({ imageDataUri: "x", width: 1080, height: 1920, text: "ONE" });
  assert.doesNotMatch(plain, /-webkit-text-stroke/);
  assert.match(plain, /\.band\{[^}]*height:384px/);
});
