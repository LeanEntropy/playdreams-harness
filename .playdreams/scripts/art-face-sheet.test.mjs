import { strict as assert } from "node:assert";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { citation, parseArgs, run, tallies } from "./art-face-sheet.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";

function fixture() {
  const dir = makeTempDir("face-sheet-");
  const assets = join(dir, "assets"),
    crops = join(dir, "crops");
  mkdirSync(assets);
  mkdirSync(crops);
  const px = new Uint8Array(4 * 4 * 4).fill(120);
  for (const n of ["00", "01"])
    writeFileSync(
      join(assets, `tile-face-symbol_${n}.png`),
      encodePng({ width: 4, height: 4, data: px }),
    );
  writeFileSync(join(crops, "face_07.png"), encodePng({ width: 4, height: 4, data: px }));
  const manifest = {
    family: "tile-face-symbol",
    faces: [
      {
        index: 0,
        suit: "WIND",
        value: 3,
        glyph: "西",
        rung: "extract",
        identity: "observed",
        rep: 7,
        board: {
          clip: "clip2",
          frame: 2799,
          rect: { x: 5, y: 6, w: 7, h: 8 },
          cluster: 7,
          instances: 705,
          reads: "西",
        },
        tray: { cell: "r2c6", reads: "西" },
      },
      {
        index: 1,
        suit: "DOTS",
        value: 2,
        glyph: "dots-2",
        rung: "procedural",
        identity: "unknown-unfilmed",
      },
    ],
  };
  const idp = join(dir, "identity.json");
  writeFileSync(idp, JSON.stringify(manifest));
  return { dir, assets, crops, idp };
}

test("THE CITATION PREFERS THE BOARD, falls back to the tray, and says so when there is neither", () => {
  assert.match(
    citation({ board: { clip: "clip1", frame: 12, rect: { x: 1, y: 2, w: 3, h: 4 }, cluster: 9 } }),
    /clip1 frame 12 @ 1,2 3x4 · cluster 9/,
  );
  assert.match(citation({ tray: { cell: "r5c4" } }), /tray census cell r5c4/);
  assert.equal(citation({}), "never filmed");
});

test("THE TALLIES SEPARATE RUNG FROM IDENTITY — a drawn face can still be an observed glyph", () => {
  const t = tallies([
    { rung: "extract", identity: "observed", board: {}, tray: {} },
    { rung: "procedural", identity: "observed", tray: {} },
    { rung: "procedural", identity: "unknown-unfilmed" },
  ]);
  assert.deepEqual(t, { slots: 3, extracted: 1, drawn: 2, unfilmed: 1, crossChecked: 1 });
});

test("THE SHEET IS SELF-CONTAINED and shows the claim beside its evidence", () => {
  const { dir, assets, crops, idp } = fixture();
  const out = join(dir, "sheet.html");
  const r = run(["--identity", idp, "--assets", assets, "--crops", crops, "--out", out], () => {});
  const html = readFileSync(out, "utf8");
  assert.equal(html.includes("http://"), false, "no external host may be referenced");
  assert.equal(html.includes("https://"), false);
  assert.ok(html.includes("data:image/png;base64,"), "images must be inlined");
  assert.ok(html.includes("西") && html.includes("dots-2"), "every claimed identity is shown");
  assert.ok(html.includes("clip2 frame 2799"), "the citation is shown beside the claim");
  assert.ok(html.includes("unknown-unfilmed"), "an unfilmed slot is labelled, not hidden");
  assert.ok(html.includes(r.sha256), "the manifest hash the stamp must match is printed");
  assert.equal(r.extracted, 1);
  assert.equal(r.drawn, 1);
});

test("A SLOT WITH NO CROP RENDERS AS 'no crop' rather than a broken image", () => {
  const { dir, assets, idp } = fixture();
  const out = join(dir, "sheet.html");
  run(["--identity", idp, "--assets", assets, "--out", out], () => {});
  const html = readFileSync(out, "utf8");
  assert.equal(
    (html.match(/no crop/g) ?? []).length,
    2,
    "both rows lose their crop without --crops",
  );
});

test("HTML SPECIALS IN A MANIFEST ARE ESCAPED, never injected into the sheet", () => {
  const { dir, assets, idp } = fixture();
  const m = JSON.parse(readFileSync(idp, "utf8"));
  m.faces[1].glyph = "<script>x</script>";
  writeFileSync(idp, JSON.stringify(m));
  const out = join(dir, "sheet.html");
  run(["--identity", idp, "--assets", assets, "--out", out], () => {});
  const html = readFileSync(out, "utf8");
  assert.equal(html.includes("<script>x</script>"), false);
  assert.ok(html.includes("&lt;script&gt;"));
});

test("THE CLI REFUSES A MISSING ARGUMENT RATHER THAN GUESSING", () => {
  assert.throws(() => parseArgs(["--identity", "a"]), /--assets is required/);
  assert.throws(() => parseArgs(["--wat", "a"]), /unknown flag/);
  assert.throws(() => parseArgs(["--identity"]), /needs a value/);
});
