// The candidate contact sheet (fixture render: dimensions and labels) and the per-item `intent`:
// kept by the batch schema and on the image record, shown in the studio, warned (never refused)
// when a paid batch item has none.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { EXIT, run } from "./art-gen.mjs";
import { COMPOSITE_KEYWORD } from "./jen-color-check.mjs";
import {
  BACKGROUNDS,
  buildContactSheet,
  contactSheetFiles,
  FULL_CAP,
  parseSizes,
} from "./jen-contact-sheet.mjs";
import { JEN, jobRig } from "./lib/art-gen-job-testkit.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";
import { readTextChunks } from "./png-text-chunk.mjs";
import { imageSummary } from "./sprite-studio-api-image-ops.mjs";
import { renderImageDetail } from "./sprite-studio-assets/images-view.js";
import { listImages } from "./sprite-studio-collection.mjs";

const solid = (w, h, rgba) => {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set(rgba, i * 4);
  return { width: w, height: h, data };
};
const px = (img, x, y) =>
  Array.from(img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4));

test("parseSizes: play sizes and full; logo mode adds the small sizes; junk is refused", () => {
  assert.deepEqual(parseSizes("32,64,full"), [32, 64, "full"]);
  assert.deepEqual(parseSizes("64", "logo"), [16, 24, 64]);
  assert.throws(() => parseSizes("32,big"), /--at sizes/);
  assert.throws(() => parseSizes("4"), /--at sizes/);
});

test("fixture render: known dimensions, one header per candidate and one size label per cell", () => {
  const a = { id: "hero-a", image: solid(100, 50, [200, 40, 40, 255]), intent: "reads at 32px" };
  const b = { id: "hero-b", image: solid(40, 40, [40, 200, 40, 128]) };
  const { sheet, labels } = buildContactSheet([a, b], { sizes: [32, 64, "full"] });
  // Block width = 60 (row label) + sum(box + 10) over the boxes [32, 64, full=100] = 266.
  // Block height = header 20 (+12 intent) + 2 backgrounds x (max box + 14 + 10).
  const blockA = { w: 60 + 42 + 74 + 110, h: 20 + 12 + 2 * (100 + 14 + 10) };
  const blockB = { w: 60 + 42 + 74 + 50, h: 20 + 2 * (64 + 14 + 10) };
  assert.equal(sheet.width, 24 + Math.max(blockA.w, blockB.w));
  assert.equal(sheet.height, 24 + blockA.h + blockB.h + 16);
  const heads = labels.filter((l) => /^HERO-/i.test(l));
  assert.deepEqual(heads, ["hero-a  100X50", "hero-b  40X40"]);
  assert.equal(labels.filter((l) => l.startsWith("INTENT:")).length, 1, "intent printed once");
  const cells = labels.filter((l) => /^\d+X\d+$/.test(l));
  assert.equal(cells.length, 2 * BACKGROUNDS.length * 3, "candidates x backgrounds x sizes");
  assert.ok(cells.includes("32X16"), "the 100x50 candidate in a 32px box keeps its aspect");
});

test("a capture background shows through a transparent candidate; full is capped", () => {
  const capture = solid(300, 200, [10, 120, 250, 255]);
  const clear = { id: "c", image: solid(20, 20, [0, 0, 0, 0]) };
  const { sheet, labels } = buildContactSheet([clear], { sizes: [32], capture });
  assert.ok(labels.includes("32X32"));
  // The CAPTURE row is the third: header 20, then 2 rows of (32 + 14 + 10), cell at x = 12 + 60.
  const y = 12 + 20 + 2 * (32 + 14 + 10) + 16;
  assert.deepEqual(px(sheet, 12 + 60 + 16, y), [10, 120, 250, 255]);
  const big = buildContactSheet([{ id: "b", image: solid(900, 300, [9, 9, 9, 255]) }], {
    sizes: ["full"],
  });
  assert.ok(big.labels.includes(`${FULL_CAP}X${Math.round((300 * FULL_CAP) / 900)}`));
});

test("the CLI-level entry writes a marked PNG and refuses absent input with its own status", () => {
  const dir = makeTempDir("contact-sheet-");
  const a = join(dir, "logo-a.png");
  writeFileSync(a, encodePng(solid(64, 64, [255, 255, 255, 255])));
  const m = join(dir, "m.json");
  writeFileSync(m, JSON.stringify([{ path: a, id: "alt", intent: "a white mark" }]));
  const out = join(dir, "sheet.png");
  const r = contactSheetFiles([a], { out, mode: "logo", manifest: m, intent: "shared" });
  assert.equal(r.status, "pass", r.reason);
  assert.equal(r.count, 2);
  assert.ok(r.labels.includes("16X16"), "logo mode adds the 16px cell");
  const png = readFileSync(out);
  assert.equal(decodePng(png).width, r.width);
  assert.ok(readTextChunks(png).some((c) => c.keyword === COMPOSITE_KEYWORD));
  assert.equal(contactSheetFiles([join(dir, "nope.png")], { out }).status, "absent");
  assert.equal(contactSheetFiles([a], { out, mode: "poster" }).status, "unverifiable");
});

test("intent: kept on the batch item and the image record, shown in the studio detail", async () => {
  const r = jobRig();
  r.file(
    "roster.json",
    JSON.stringify([
      {
        prompt: "a coin",
        out: "art/coin.png",
        label: "coin",
        model: "gpt-image-2.5-flare",
        quality: "low",
        intent: "reads as gold at 24px",
      },
    ]),
  );
  const out = await run(["generate", "--batch", "roster.json"], { env: JEN, ...r.deps() });
  assert.equal(out.code, EXIT.OK, JSON.stringify(out.out));
  assert.equal(out.out.warnings, undefined, "an item with intent is not warned about");
  const [img] = listImages(r.studio.root).images;
  assert.equal(img.generation.intent, "reads as gold at 24px");
  const summary = imageSummary(img);
  assert.equal(summary.intent, "reads as gold at 24px");
  assert.match(renderImageDetail(summary), /Intent.*reads as gold at 24px/s);
});

test("a paid batch item without intent is warned about, never refused", async () => {
  const r = jobRig();
  const roster = [
    { prompt: "a gem", label: "gem", model: "gpt-image-2.5-flare", quality: "low" },
    { prompt: "a key", label: "key", model: "gpt-image-2.5-flare", quality: "low", intent: "x" },
  ];
  r.file("roster.json", JSON.stringify(roster));
  const q = await run(["quote", "--batch", "roster.json"], { env: JEN, ...r.deps() });
  assert.equal(q.out.warnings.length, 1);
  assert.match(q.out.warnings[0], /no intent on 1 paid batch item\(s\) \(gem\)/);
  const out = await run(["generate", "--batch", "roster.json"], { env: JEN, ...r.deps() });
  assert.equal(out.code, EXIT.OK, JSON.stringify(out.out));
  assert.match(out.out.warnings[0], /gem/);
  assert.equal(r.seen.length, 2, "both generated");
  // A single-prompt job is not a batch: no warning.
  const one = await run(["quote", "--prompt", "p", "--model", "gpt-image-2.5-flare"], {
    env: JEN,
    ...r.deps(),
  });
  assert.equal(one.out.warnings, undefined);
});

test("the CLI refuses an --out outside every checkout of the project and writes nothing", () => {
  const dir = makeTempDir("contact-sheet-cli-");
  writeFileSync(join(dir, "a.png"), encodePng(solid(8, 8, [255, 255, 255, 255])));
  const cli = fileURLToPath(new URL("./jen-contact-sheet.mjs", import.meta.url));
  const r = spawnSync(process.execPath, [cli, "a.png", "--out", "sheet.png"], {
    cwd: dir,
    env: spawnEnvForTests(),
    encoding: "utf8",
    windowsHide: true,
  });
  assert.notEqual(r.status, 0, r.stderr);
  assert.match(r.stderr, /WORKDIR_(UNKNOWN|FOREIGN)/);
  assert.equal(existsSync(join(dir, "sheet.png")), false);
});
