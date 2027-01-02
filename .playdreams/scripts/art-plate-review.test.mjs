import { strict as assert } from "node:assert";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { markBand, panel, parseArgs, parseBand, run } from "./art-plate-review.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";

function solid(w, h, c = [40, 70, 45]) {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set([...c, 255], i * 4);
  return { width: w, height: h, data };
}

function fixture() {
  const dir = makeTempDir("plate-review-");
  const asset = join(dir, "backdrop-image.png");
  const frozen = join(dir, "frozen.png");
  const source = join(dir, "source.png");
  writeFileSync(asset, encodePng(solid(240, 260)));
  writeFileSync(frozen, encodePng(solid(240, 260, [30, 60, 38])));
  writeFileSync(source, encodePng(solid(300, 400)));
  return { dir, asset, frozen, source };
}

test("THE BAND MARK IS DRAWN ON A COPY and only on the rectangle's border", () => {
  const src = solid(50, 50);
  const marked = markBand(src, { x: 10, y: 10, w: 20, h: 20 }, [255, 0, 255], 2);
  const at = (p, x, y) =>
    Array.from(p.data.slice((y * p.width + x) * 4, (y * p.width + x) * 4 + 3));
  assert.deepEqual(at(marked, 10, 10), [255, 0, 255], "the border is marked");
  assert.deepEqual(at(marked, 20, 20), [40, 70, 45], "the interior is untouched");
  assert.deepEqual(at(src, 10, 10), [40, 70, 45], "the source image is not mutated");
});

test("A BAND OUTSIDE THE IMAGE IS CLIPPED rather than corrupting memory", () => {
  const marked = markBand(solid(20, 20), { x: 15, y: 15, w: 40, h: 40 });
  assert.equal(marked.width, 20);
  assert.equal(decodePng(encodePng(marked)).height, 20);
});

test("parseBand REFUSES ANYTHING THAT IS NOT x,y,w,h", () => {
  assert.deepEqual(parseBand("0,262,576,676"), { x: 0, y: 262, w: 576, h: 676 });
  assert.throws(() => parseBand("0,262,576"), /wants x,y,w,h/);
  assert.throws(() => parseBand("a,b,c,d"), /wants x,y,w,h/);
  assert.throws(() => parseBand(undefined), /wants x,y,w,h/);
});

test("A PANEL CARRIES ITS OWN HASH, and only measures when asked", () => {
  const buf = encodePng(solid(240, 260));
  assert.equal(panel("x", "y", buf).verdict, null, "a capture is not a plate and is not graded");
  const measured = panel("x", "y", buf, { measure: true });
  assert.equal(measured.verdict.ok, false, "a solid colour is flat by construction");
  assert.match(measured.sha256, /^[0-9a-f]{64}$/);
});

test("THE SHEET IS SELF-CONTAINED, shows both plates, and prints the hash the stamp must match", () => {
  const { dir, asset, frozen, source } = fixture();
  const out = join(dir, "sheet.html");
  const r = run(
    [
      "--asset",
      asset,
      "--frozen",
      frozen,
      "--source",
      source,
      "--band",
      "10,20,100,120",
      "--out",
      out,
    ],
    () => {},
  );
  const html = readFileSync(out, "utf8");
  assert.equal(html.includes("http://"), false, "no external host may be referenced");
  assert.equal(html.includes("https://"), false);
  assert.equal(
    (html.match(/data:image\/png;base64,/g) ?? []).length,
    3,
    "asset, frozen and source are inlined",
  );
  assert.ok(html.includes(r.assetSha256), "the approval hash is printed");
  assert.ok(html.includes("backdrop-approval.json"), "the sheet says how to approve");
  assert.ok(html.includes("UI-shaped remnant"), "the sheet states the question being asked");
  assert.equal(r.panels, 3);
});

test("A MISSING BEFORE/AFTER CAPTURE IS OMITTED, never rendered as a broken image", () => {
  const { dir, asset, frozen } = fixture();
  const out = join(dir, "sheet.html");
  const r = run(
    ["--asset", asset, "--frozen", frozen, "--before", join(dir, "nope.png"), "--out", out],
    () => {},
  );
  assert.equal(r.panels, 2);
});

test("THE CLI REFUSES A MISSING OR DANGLING ARGUMENT", () => {
  assert.throws(() => parseArgs(["--asset", "a"]), /--frozen is required/);
  assert.throws(
    () => parseArgs(["--asset", "a", "--frozen", "b", "--out", "c", "--band", "0,0,1,1"]),
    /--band needs --source/,
  );
  assert.throws(() => parseArgs(["--nope", "x"]), /unknown flag/);
  assert.throws(() => parseArgs(["--asset"]), /needs a value/);
});

test("THE CORNER BAND PANELS AND THE CAPTION OVERRIDES APPEAR when they are passed", () => {
  const { dir, asset, frozen } = fixture();
  const overlay = join(dir, "edge-new.png"),
    overlayOld = join(dir, "edge-old.png");
  writeFileSync(overlay, encodePng(solid(84, 160, [44, 74, 48])));
  writeFileSync(overlayOld, encodePng(solid(96, 200, [50, 80, 52])));
  const before = join(dir, "before.png"),
    after = join(dir, "after.png");
  writeFileSync(before, encodePng(solid(60, 60)));
  writeFileSync(after, encodePng(solid(60, 60, [41, 71, 46])));
  const out = join(dir, "sheet.html");
  const r = run(
    [
      "--asset",
      asset,
      "--frozen",
      frozen,
      "--overlay",
      overlay,
      "--overlay-frozen",
      overlayOld,
      "--before",
      before,
      "--after",
      after,
      "--before-note",
      "the corners the director rejected",
      "--after-note",
      "the corners now",
      "--out",
      out,
    ],
    () => {},
  );
  const html = readFileSync(out, "utf8");
  assert.equal(r.panels, 6, "plate, frozen plate, both bands, before and after");
  assert.ok(html.includes("New corner band"));
  assert.ok(html.includes("the corners the director rejected"));
  assert.ok(html.includes("the corners now"));
});
