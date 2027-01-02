import { strict as assert } from "node:assert";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  BADGE_RED,
  dropBorderTouching,
  dropSpeckle,
  KEEP_DIST,
  keyIcon,
  modalColour,
  normaliseToInk,
  parseArgs,
  parseRect,
  run,
  trimToInk,
} from "./art-icon-cut.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";

const DISC = [157, 97, 49]; //   the measured bottom-bar disc
const GOLD = [240, 208, 112]; // the glyph
const SHADOW = [80, 48, 16]; //  the glyph's dark edge, which must survive
const BADGE = [216, 56, 56]; //  the count badge that overlaps the corner

/**
 * A synthetic bottom-bar button: a disc with a radial gradient (the real one is not flat), a gold
 * glyph inset from every edge with a dark edge under it, a dark rim hugging the box border, and a
 * red badge in the top-right corner.
 */
function button(w = 48, h = 48, { badge = true, rim = true, bridge = true } = {}) {
  const data = new Uint8Array(w * h * 4);
  const put = (x, y, c) => data.set([...c, 255], (y * w + x) * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const dx = x / (w - 1) - 0.5,
        dy = y / (h - 1) - 0.5;
      const g = 1 - 0.12 * Math.sqrt(dx * dx + dy * dy) * 2; // the disc's own gradient
      put(
        x,
        y,
        DISC.map((v) => Math.round(v * g)),
      );
    }
  if (rim)
    for (let x = 0; x < w; x++) {
      put(x, h - 1, [60, 34, 14]);
      put(x, h - 2, [66, 38, 16]);
    }
  // THE BRIDGE the real disc's radial gradient makes: a column of pixels at partial key strength
  // running from the rim to the glyph. Without it a flood through "any alpha > 0" has nothing to
  // walk along and the test that pins the conduct threshold would be vacuous.
  if (bridge)
    for (let y = h - 3; y >= 14; y--)
      put(
        24,
        y,
        DISC.map((v, i) => Math.round(v + (SHADOW[i] - v) * 0.25)),
      );
  for (let y = 14; y < h - 14; y++) for (let x = 12; x < w - 12; x++) put(x, y, GOLD);
  for (let x = 12; x < w - 12; x++) put(x, h - 14, SHADOW);
  // Inset by 2 px so it does NOT touch the border: the hue rule has to be what removes it, not the
  // border flood. In the real frame both mechanisms happen to cover it.
  if (badge) for (let y = 2; y < 8; y++) for (let x = w - 10; x < w - 2; x++) put(x, y, BADGE);
  return { width: w, height: h, data };
}

const alphaAt = (p, x, y) => p.data[(y * p.width + x) * 4 + 3];

test("THE MODAL COLOUR IS THE DISC, not the glyph — the disc is most of the box", () => {
  const m = modalColour(button());
  const toDisc = Math.hypot(m.r - DISC[0], m.g - DISC[1], m.b - DISC[2]);
  const toGold = Math.hypot(m.r - GOLD[0], m.g - GOLD[1], m.b - GOLD[2]);
  assert.ok(
    toDisc < toGold / 4,
    `modal ${m.r.toFixed(0)},${m.g.toFixed(0)},${m.b.toFixed(0)} — disc ${toDisc.toFixed(0)} vs gold ${toGold.toFixed(0)}`,
  );
});

test("THE GLYPH SURVIVES AND THE DISC DOES NOT", () => {
  const k = keyIcon(button(), { x: 0, y: 0, w: 48, h: 48 });
  assert.equal(alphaAt(k, 24, 24), 255, "the middle of the glyph is fully kept");
  assert.equal(alphaAt(k, 4, 24), 0, "the disc beside the glyph is dropped");
});

test("THE GLYPH'S DARK EDGE IS KEPT — the three committed icons have theirs", () => {
  const k = keyIcon(button(), { x: 0, y: 0, w: 48, h: 48 });
  assert.ok(alphaAt(k, 24, 34) > 128, "the shadow row under the glyph must survive the key");
});

test("THE BADGE IS DROPPED BY HUE, because distance cannot tell it from the glyph's shadow", () => {
  // Both sit about the same distance from the disc — that is the whole reason for the hue rule.
  const dBadge = Math.hypot(BADGE[0] - DISC[0], BADGE[1] - DISC[1], BADGE[2] - DISC[2]);
  const dShadow = Math.hypot(SHADOW[0] - DISC[0], SHADOW[1] - DISC[1], SHADOW[2] - DISC[2]);
  assert.ok(
    Math.abs(dBadge - dShadow) < 25,
    `badge ${dBadge.toFixed(0)} vs shadow ${dShadow.toFixed(0)}`,
  );
  const k = keyIcon(button(), { x: 0, y: 0, w: 48, h: 48 });
  assert.equal(alphaAt(k, 42, 4), 0, "the badge corner must be gone");
  // With the hue rule switched off it survives, so the rule is doing the work.
  const loose = keyIcon(button(), { x: 0, y: 0, w: 48, h: 48 }, { badgeRed: 250 });
  assert.ok(
    alphaAt(loose, 42, 4) > 0,
    "without the hue rule the badge is kept — the test would be vacuous",
  );
});

test("THE DISC'S OWN RIM IS DROPPED because the border reaches it and never reaches the glyph", () => {
  const k = keyIcon(button(), { x: 0, y: 0, w: 48, h: 48 });
  assert.equal(alphaAt(k, 24, 47), 0, "the rim along the bottom border is gone");
  assert.equal(alphaAt(k, 24, 24), 255, "and the glyph is untouched by that flood");
});

test("THE BORDER FLOOD CONDUCTS ONLY THROUGH SOLID PIXELS", () => {
  // The shape that matters: a SOLID rim on the border, a SOLID glyph inset, and a FAINT bridge
  // between them — which is what the disc's radial gradient leaves after the distance key.
  // Flooding through "any alpha > 0" walks that bridge and takes the glyph with the rim; measured
  // on the real frame, the bulb came out completely empty.
  const w = 30,
    h = 30;
  const build = () => {
    const data = new Uint8Array(w * h * 4);
    const setA = (x, y, a) => {
      data[(y * w + x) * 4 + 3] = a;
    };
    for (let x = 0; x < w; x++) setA(x, h - 1, 255); //           the rim, on the border
    for (let y = 10; y < 20; y++) for (let x = 10; x < 20; x++) setA(x, y, 255); // the glyph
    for (let y = 20; y < h - 1; y++) setA(15, y, 100); //         the faint bridge
    return { width: w, height: h, data };
  };
  const count = (p) => {
    let n = 0;
    for (let i = 0; i < p.width * p.height; i++) if (p.data[i * 4 + 3] > 0) n += 1;
    return n;
  };

  const real = build();
  dropBorderTouching(real); // the shipped threshold
  assert.equal(alphaAt(real, 15, 15), 255, "the glyph survives the real flood");
  assert.equal(alphaAt(real, 5, h - 1), 0, "and the rim does not");

  const naive = build();
  dropBorderTouching(naive, { conduct: 1 });
  assert.equal(
    alphaAt(naive, 15, 15),
    0,
    "conducting through anything walks the bridge into the glyph",
  );
  assert.ok(
    count(naive) < count(real),
    "which is strictly more destructive — the threshold is load-bearing",
  );
});

test("SPECKLE IS DROPPED BY A FRACTION OF THE LARGEST PART, so a two-part glyph survives", () => {
  // The shuffle glyph is TWO arrows of ~50% each; an absolute floor tuned to one icon eats a part
  // of another.
  const w = 40,
    h = 40,
    data = new Uint8Array(w * h * 4);
  const set = (x, y) => {
    data[(y * w + x) * 4 + 3] = 255;
  };
  for (let y = 5; y < 15; y++) for (let x = 5; x < 15; x++) set(x, y); // part A, 100 px
  for (let y = 25; y < 35; y++) for (let x = 5; x < 15; x++) set(x, y); // part B, 100 px
  set(38, 38); // one speck
  const img = { width: w, height: h, data };
  const dropped = dropSpeckle(img);
  assert.equal(dropped, 1, "only the speck goes");
  assert.equal(alphaAt(img, 6, 6), 255, "part A stays");
  assert.equal(alphaAt(img, 6, 26), 255, "part B stays");
});

test("TRIMMING GIVES EACH ICON ITS OWN EXTENT rather than a shared box", () => {
  const k = keyIcon(button(), { x: 0, y: 0, w: 48, h: 48 });
  const t = trimToInk(k);
  assert.ok(t.width < 48 && t.height < 48, `expected a trim, got ${t.width}x${t.height}`);
  assert.equal(alphaAt(t, 0, 0) > 0 || alphaAt(t, t.width - 1, t.height - 1) > 0, true);
});

test("A BAND OFF THE FRAME IS REFUSED, and an all-disc band is refused rather than emitted empty", () => {
  const src = button(48, 48);
  assert.throws(() => keyIcon(src, { x: 40, y: 0, w: 20, h: 20 }), /does not fit/);
  const flat = { width: 20, height: 20, data: new Uint8Array(20 * 20 * 4) };
  for (let i = 0; i < 400; i++) flat.data.set([...DISC, 255], i * 4);
  assert.throws(() => keyIcon(flat, { x: 0, y: 0, w: 20, h: 20 }), /no glyph at all/);
});

test("parseRect AND THE CLI REFUSE ANYTHING THEY CANNOT ACT ON", () => {
  assert.deepEqual(parseRect("263,1176,48,48"), { x: 263, y: 1176, w: 48, h: 48 });
  assert.throws(() => parseRect("263,1176,48"), /wants x,y,w,h/);
  assert.throws(() => parseRect("0,0,0,10"), /zero area/);
  assert.throws(() => parseArgs(["--frame", "f"]), /--band is required/);
  assert.throws(() => parseArgs(["--nope", "x"]), /unknown flag/);
  assert.throws(() => parseArgs(["--frame"]), /needs a value/);
  assert.equal(parseArgs(["--frame", "f", "--band", "0,0,1,1", "--out", "o", "--trim"]).trim, true);
});

test("THE CLI WRITES A KEYED ICON with the defaults it documents", () => {
  const dir = makeTempDir("icon-cut-");
  const src = join(dir, "frame.png"),
    out = join(dir, "icon.png");
  writeFileSync(src, encodePng(button(48, 48)));
  const r = run(["--frame", src, "--band", "0,0,48,48", "--trim", "--out", out], () => {});
  const img = decodePng(readFileSync(out));
  assert.ok(r.inkPixels > 200);
  assert.ok(img.width < 48 && img.height < 48, "the trim applied");
  assert.equal(KEEP_DIST, 34);
  assert.equal(BADGE_RED, 60);
});

test("--trim-only NORMALISES AN ALREADY-KEYED FILE without re-keying it", () => {
  // A TextureRect centres the FILE, so asymmetric padding moves the glyph off its disc. Measured on
  // the icons this build shipped: the chevron's ink sat 4.6 px above its file's centre in a 46 px
  // file — 10% of the disc.
  const w = 30,
    h = 30,
    data = new Uint8Array(w * h * 4);
  for (let y = 4; y < 12; y++)
    for (let x = 6; x < 16; x++) data.set([240, 208, 112, 255], (y * w + x) * 4);
  const out = normaliseToInk({ width: w, height: h, data });
  assert.deepEqual([out.width, out.height], [10, 8]);
  assert.deepEqual(out.trimmedFrom, { x: 6, y: 4 });
  // The source is not mutated — the caller may still want it.
  assert.equal(data[(4 * w + 6) * 4 + 3], 255);

  const dir = makeTempDir("icon-trim-");
  const src = join(dir, "in.png"),
    dst = join(dir, "out.png");
  writeFileSync(src, encodePng({ width: w, height: h, data }));
  const r = run(["--frame", src, "--trim-only", "--out", dst], () => {});
  assert.deepEqual([r.width, r.height], [10, 8]);
  assert.throws(
    () => parseArgs(["--frame", "f", "--band", "0,0,1,1", "--trim-only", "--out", "o"]),
    /takes no --band/,
  );
});
