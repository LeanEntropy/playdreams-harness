import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { rawRequest, res } from "./lib/sprite-studio-api-testkit.mjs";
import {
  callPicker,
  importFixtureTake,
  makeRepo,
  NOW,
  pickerCtx,
} from "./lib/sprite-studio-take-fixture.mjs";
import { decodePng } from "./png-codec.mjs";
import { parseExportArgs } from "./sprite-studio-export.mjs";
import { approveClean } from "./sprite-studio-matte.mjs";
import { handleMedia } from "./sprite-studio-media.mjs";
import { assertCompleteSheet } from "./sprite-studio-neutral.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { stageOf } from "./sprite-studio-recipes.mjs";
import { saveSelection } from "./sprite-studio-selection.mjs";
import { buildSheet, REQUIRED_FIELDS, readSheet } from "./sprite-studio-sheet.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";

const IDS = { characterId: "hero", actionId: "walk" };
const rev = (root) => readCharacter(root, "hero").rev;
const px = (img, x, y) => [
  ...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4),
];

function ready(prefix, over = {}) {
  const { repo, root } = makeRepo(prefix);
  importFixtureTake(root, { count: 8, size: 96 });
  saveSelection(root, {
    ...IDS,
    takeId: "t-001",
    frames: [5, 2, 2, 7],
    fps: 8,
    pingpong: false,
    ifMatchRev: rev(root),
    now: NOW,
    ...over,
  });
  return { repo, root };
}
const approve = (root) =>
  approveClean(root, { ...IDS, takeId: "t-001", ifMatchRev: rev(root), now: NOW });
const build = (root, options) =>
  buildSheet(root, { ...IDS, options, ifMatchRev: rev(root), now: NOW });

test("no sheet before the clean frames are approved; approval is bound to the current clean recipe", () => {
  const { root } = ready("ss-sheet-matte-");
  assert.throws(
    () => build(root),
    (e) => e.code === "MATTE_UNREVIEWED",
  );
  assert.throws(
    () => approveClean(root, { ...IDS, takeId: "t-001", now: NOW }),
    (e) => e.code === "BAD_FIELD",
    "If-Match required",
  );
  approve(root);
  importFixtureTake(root, { count: 8, size: 96 });
  assert.throws(
    () => approveClean(root, { ...IDS, takeId: "t-001", ifMatchRev: rev(root), now: NOW }),
    (e) => e.code === "STALE_DEPENDENCY",
  );
});

test("the sheet is a complete sprite-studio-neutral format-1 file: unique cells, a play order with holds, pivot, padding and provenance", () => {
  const { root } = ready("ss-sheet-build-", { pingpong: true });
  approve(root);
  const { sheet, imageUrl } = build(root);
  for (const f of REQUIRED_FIELDS) assert.ok(Object.hasOwn(sheet, f), f);
  assert.deepEqual(
    [
      sheet.format,
      sheet.formatVersion,
      sheet.version,
      sheet.name,
      sheet.frameCount,
      sheet.frames.map((f) => f.sourceFrame),
    ],
    ["sprite-studio-neutral", 1, undefined, "walk", 3, [5, 2, 7]],
  );
  assert.deepEqual(
    sheet.order,
    [0, 1, 1, 2, 1, 1],
    "holds are repeated indices; ping-pong is baked",
  );
  assert.deepEqual(sheet.texture, { filter: "nearest", mipmaps: false, padding: 2, extrude: 1 });
  assert.deepEqual(
    [
      sheet.pivot.y,
      sheet.canvas.anchorY,
      sheet.provenance.matteVerdict,
      sheet.pingpong,
      sheet.stride,
    ],
    [0.875, 84, "keyed-accepted", true, 1],
  );
  const p = paths(root);
  const png = decodePng(readFileSync(p.sheetImage("hero", "walk")));
  const clean = decodePng(
    readFileSync(`${p.frameSetDir("hero", "walk", "t-001", "clean")}/f_002.png`),
  );
  assert.deepEqual(px(png, sheet.frames[1].x + 40, sheet.frames[1].y + 40), px(clean, 40, 40));
  assert.deepEqual(JSON.parse(readFileSync(p.sheetMeta("hero", "walk"), "utf8")), sheet);
  assert.equal(JSON.stringify(sheet).includes(root), false);
  assert.match(imageUrl, /\/hero\/sheet\/walk\.png\?v=[0-9a-f]{12}$/);
  assert.equal(stageOf(readCharacter(root, "hero").actions[0]), "exportable");
});

test("the sheet goes stale when the selection, its fps or the approval moves, and a stale tab gets 409", () => {
  const { root } = ready("ss-sheet-stale-");
  approve(root);
  const tab = rev(root);
  build(root);
  assert.throws(
    () => buildSheet(root, { ...IDS, ifMatchRev: tab, now: NOW }),
    (e) => e.code === "REVISION_CONFLICT",
  );
  saveSelection(root, {
    ...IDS,
    takeId: "t-001",
    frames: [5, 2, 2, 7],
    fps: 10,
    pingpong: false,
    ifMatchRev: rev(root),
    now: NOW,
  });
  assert.equal(readSheet(root, IDS).stale, true, "fps");
  build(root);
  saveSelection(root, {
    ...IDS,
    takeId: "t-001",
    frames: [1, 2],
    fps: 10,
    pingpong: false,
    ifMatchRev: rev(root),
    now: NOW,
  });
  assert.equal(readSheet(root, IDS).stale, true, "frames");
  build(root);
  // A fingerprint that no longer matches the pointer is a valid neutral file built for a DIFFERENT
  // recipe — a real stale state to show as "rebuild", not corruption and not "gone".
  const meta = JSON.parse(readFileSync(paths(root).sheetMeta("hero", "walk"), "utf8"));
  writeFileSync(
    paths(root).sheetMeta("hero", "walk"),
    JSON.stringify({ ...meta, fingerprint: "forged" }),
  );
  assert.equal(readSheet(root, IDS).stale, true, "forged fingerprint is stale, not null");
});

test("readSheet keeps absent, stale and corrupt apart: null vs {stale} vs throw", () => {
  const { root } = ready("ss-sheet-read3-");
  const p = paths(root);
  // Absent: pointer never built -> null (not throw).
  assert.equal(readSheet(root, IDS), null);
  approve(root);
  build(root);
  assert.equal(readSheet(root, IDS).stale, false);
  // Corrupt: unreadable JSON -> throw BAD_SHEET, never a silent null or stale.
  const good = readFileSync(p.sheetMeta("hero", "walk"), "utf8");
  writeFileSync(p.sheetMeta("hero", "walk"), "{ not json");
  assert.throws(
    () => readSheet(root, IDS),
    (e) => e.code === "BAD_SHEET",
    "bad JSON",
  );
  // Unknown version -> fails closed with UNSUPPORTED_SHEET_VERSION (distinct from corruption).
  writeFileSync(
    p.sheetMeta("hero", "walk"),
    JSON.stringify({ ...JSON.parse(good), formatVersion: 999 }),
  );
  assert.throws(
    () => readSheet(root, IDS),
    (e) => e.code === "UNSUPPORTED_SHEET_VERSION",
    "wrong version",
  );
  // Corrupt: structurally invalid (order points off the end) -> throw.
  const meta = JSON.parse(good);
  writeFileSync(
    p.sheetMeta("hero", "walk"),
    JSON.stringify({ ...meta, order: [meta.frames.length] }),
  );
  assert.throws(
    () => readSheet(root, IDS),
    (e) => e.code === "BAD_SHEET",
    "bad order",
  );
  // Restore the meta; now break only the PNG. Unreadable image (a directory in its place) -> throw.
  writeFileSync(p.sheetMeta("hero", "walk"), good);
  rmSync(p.sheetImage("hero", "walk"));
  assert.equal(readSheet(root, IDS), null, "absent PNG -> null");
  mkdirSync(p.sheetImage("hero", "walk"));
  assert.throws(
    () => readSheet(root, IDS),
    (e) => e.code === "BAD_SHEET",
    "unreadable PNG (a directory in its place) -> throw",
  );
});

test("assertCompleteSheet rejects a partial or structurally-invalid neutral object", () => {
  const { root } = ready("ss-sheet-assert-");
  approve(root);
  const good = build(root).sheet;
  assert.equal(assertCompleteSheet(good), good);
  const broke = (over, why) =>
    assert.throws(
      () => assertCompleteSheet({ ...good, ...over }),
      (e) => e.code === "BAD_FIELD",
      why,
    );
  broke({ page: {} }, "empty page");
  broke({ page: { ...good.page, sha256: undefined } }, "page missing its content hash");
  broke({ canvas: {} }, "empty canvas");
  broke({ texture: { filter: "nearest", mipmaps: false, padding: -1, extrude: 1 } }, "bad texture");
  broke({ frames: [{ index: 0 }] }, "frames count mismatch");
  broke({ frames: good.frames.map((f, i) => (i === 1 ? { ...f, w: 0 } : f)) }, "zero-size cell");
  broke({ order: [good.frames.length] }, "order off the end");
  broke({ order: [] }, "empty order");
  broke({ page: { ...good.page, image: "../../../project.godot" } }, "page.image traverses out");
  broke({ page: { ...good.page, image: "sub/walk.png" } }, "page.image carries a separator");
  broke({ page: { ...good.page, image: "other.png" } }, "page.image is not this action's file");
  broke({ name: "not-walk" }, "name disagrees with actionId");
  broke(
    { page: { ...good.page, width: good.page.width + 1 } },
    "page width disagrees with the sheet",
  );
  broke(
    { frames: good.frames.map((f, i) => (i === 0 ? { ...f, x: good.sheetWidth } : f)) },
    "a frame rect runs off the page",
  );
  broke({ sourceFps: 0 }, "non-positive sourceFps");
  broke({ pivot: { x: 0.5 } }, "missing pivot.y");
  const partial = { ...good };
  delete partial.stride;
  assert.throws(
    () => assertCompleteSheet(partial),
    (e) => e.code === "BAD_FIELD",
    "missing top-level field",
  );
});

test("buildSheet fails closed when the take has no measured source frame rate", () => {
  const { root } = ready("ss-sheet-fps-");
  approve(root);
  const recPath = paths(root).takeRecord("hero", "walk", "t-001");
  const rec = JSON.parse(readFileSync(recPath, "utf8"));
  delete rec.sourceFps;
  writeFileSync(recPath, JSON.stringify(rec));
  assert.throws(
    () => build(root),
    (e) => e.code === "STALE_DEPENDENCY" && /source frame rate/.test(e.message),
  );
});

test("the routes approve, build and restore; the media route serves the PNG; the CLI knows the engine", async () => {
  const { repo, root } = ready("ss-sheet-api-");
  const ctx = pickerCtx(root, repo);
  const ifm = () => ({ "if-match": String(rev(root)) });
  assert.equal(
    (await callPicker(ctx, "POST", "sheet/hero/walk", {}, ifm())).json.code,
    "MATTE_UNREVIEWED",
  );
  assert.equal((await callPicker(ctx, "POST", "frames/hero/walk/t-001/approve", {})).status, 400);
  assert.equal(
    (await callPicker(ctx, "POST", "frames/hero/walk/t-001/approve", {}, ifm())).status,
    200,
  );
  const built = await callPicker(ctx, "POST", "sheet/hero/walk", { padding: 4, extrude: 0 }, ifm());
  assert.equal(built.status, 200);
  assert.equal(built.json.sheet.texture.padding, 4);
  const got = await callPicker(ctx, "GET", "frames/hero/walk/t-001");
  assert.deepEqual(
    [got.json.matte.verdict, got.json.sheet.stale, got.json.sheet.meta.fingerprint],
    ["keyed-accepted", false, built.json.sheet.fingerprint],
  );
  const media = res();
  await handleMedia(rawRequest("GET", built.json.imageUrl, null), media, ctx);
  assert.deepEqual(media.body, readFileSync(paths(root).sheetImage("hero", "walk")));
  assert.equal(
    (await callPicker(ctx, "POST", "sheet/hero/walk", { padding: 99 }, ifm())).status,
    400,
  );
  assert.deepEqual(
    parseExportArgs([
      "--character",
      "hero",
      "--action",
      "walk",
      "--engine",
      "sheet",
      "--padding",
      "4",
    ]),
    { characterId: "hero", actionId: "walk", engine: "sheet", options: { padding: 4 } },
  );
  // M4 made unity a valid engine, so parseExportArgs now ACCEPTS it (no --dest → no options).
  assert.deepEqual(
    parseExportArgs(["--character", "hero", "--action", "walk", "--engine", "unity"]),
    { characterId: "hero", actionId: "walk", engine: "unity" },
  );
});
