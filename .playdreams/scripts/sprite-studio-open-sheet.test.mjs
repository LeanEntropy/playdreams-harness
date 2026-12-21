// The sheet editor's server half: frames from recorded metadata or an owner-given grid, and a save
// that writes a NEW sheet of only the kept frames, in the owner's order, with lineage; the source
// is never overwritten.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadIndex } from "./art-registry.mjs";
import { recordArt } from "./art-registry-record.mjs";
import { targetForRoot } from "./art-write-root.mjs";
import { callPicker, makeRepo, pickerCtx } from "./lib/sprite-studio-take-fixture.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";
import { frameBytes, inspectSheet, saveSheetEdit } from "./sprite-studio-open-sheet.mjs";

// A 4-cell strip, each 3x3 cell a solid colour whose red channel is its index * 40.
function strip(cells = 4) {
  const w = 3 * cells;
  const data = Buffer.alloc(w * 3 * 4);
  for (let y = 0; y < 3; y++)
    for (let x = 0; x < w; x++) data.set([Math.floor(x / 3) * 40, 0, 0, 255], (y * w + x) * 4);
  return encodePng({ width: w, height: 3, data });
}
const redOf = (img, cell) => img.data[cell * 3 * 4];

function repoWith(files) {
  const { repo, root } = makeRepo("ss-sheet-edit-");
  const ids = {};
  for (const [rel, bytes] of Object.entries(files)) {
    mkdirSync(join(repo, rel, ".."), { recursive: true });
    writeFileSync(join(repo, rel), bytes);
    if (rel.endsWith(".png"))
      ids[rel] = recordArt(repo, { files: [join(repo, rel)], origin: "hand-authored" }).artId;
  }
  return { repo, root, ctx: pickerCtx(root, repo), ids };
}

test("sheet edit -> a new sheet with only the kept frames, in order, with lineage", () => {
  const g = repoWith({
    "art/run.png": strip(4),
    "art/run.sheet.json": JSON.stringify({
      columns: 4,
      rows: 1,
      cellWidth: 3,
      cellHeight: 3,
      frameCount: 4,
      fps: 10,
    }),
  });
  const id = g.ids["art/run.png"];
  const before = readFileSync(join(g.repo, "art/run.png"));
  const view = inspectSheet(g.ctx, { id });
  assert.equal(view.frames.length, 4, "the grid comes from the recorded metadata");
  assert.equal(view.fps, 10);
  const out = saveSheetEdit(g.ctx, { id }, { keep: [3, 1] }, targetForRoot(g.ctx.repoRoot));
  assert.equal(out.path, "art/run-edit-1.png");
  assert.equal(out.frameCount, 2);
  const sheet = decodePng(readFileSync(join(g.repo, out.path)));
  assert.deepEqual([sheet.width, sheet.height], [6, 3], "two 3x3 cells");
  assert.deepEqual(
    [redOf(sheet, 0), redOf(sheet, 1)],
    [120, 40],
    "dropped frames gone, kept order honoured",
  );
  const meta = JSON.parse(readFileSync(join(g.repo, out.json), "utf8"));
  assert.deepEqual(meta.lineage.source, {
    artId: id,
    path: "art/run.png",
    sha256: view.source.sha256,
  });
  assert.deepEqual(meta.lineage.kept, [3, 1]);
  assert.equal(meta.frames.length, 2);
  assert.deepEqual(
    readFileSync(join(g.repo, "art/run.png")),
    before,
    "the original is never overwritten",
  );
  const rec = loadIndex(g.repo).records.get(out.artId);
  assert.equal(rec.origin, "derived");
  assert.deepEqual(rec.parents, [id], "registry lineage names the source");
  assert.equal(
    saveSheetEdit(g.ctx, { id }, { keep: [0] }, targetForRoot(g.ctx.repoRoot)).path,
    "art/run-edit-2.png",
    "a second save never reuses a name",
  );
});

test("a sheet with no recorded grid is guessed (marked), else asks; an owner grid cuts evenly", async () => {
  const odd = encodePng({ width: 10, height: 3, data: Buffer.alloc(120, 255) });
  const g = repoWith({ "art/bare.png": strip(4), "art/odd.png": odd });
  const id = g.ids["art/bare.png"];
  const view = inspectSheet(g.ctx, { id });
  assert.equal(view.needsGrid, false);
  assert.deepEqual(
    [view.detected.guessed, view.frames.length],
    [true, 4],
    "a strip of square cells",
  );
  const oddId = g.ids["art/odd.png"];
  assert.equal(inspectSheet(g.ctx, { id: oddId }).needsGrid, true, "manual entry when all fails");
  assert.throws(
    () => saveSheetEdit(g.ctx, { id: oddId }, { keep: [0] }, targetForRoot(g.ctx.repoRoot)),
    { code: "NEEDS_GRID" },
  );
  const cut = inspectSheet(g.ctx, { id }, { columns: 2, rows: 1 });
  assert.deepEqual(
    cut.frames.map((f) => [f.x, f.w]),
    [
      [0, 6],
      [6, 6],
    ],
  );
  const one = decodePng(frameBytes(g.ctx, { id }, { columns: 4, rows: 1 }, 2));
  assert.equal(redOf(one, 0), 80, "a frame tile is that cell's pixels");
  const r = await callPicker(g.ctx, "POST", "open/sheet/save", {
    id,
    keep: [0, 2],
    columns: 4,
    rows: 1,
  });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.frameCount, 2);
  const refused = await callPicker(g.ctx, "POST", "open/sheet/save", {
    id,
    keep: [9],
    columns: 4,
    rows: 1,
  });
  assert.equal(refused.status, 400);
});

test("a numbered frame set loads as a sheet and saves the kept frames", () => {
  const one = (v) => encodePng({ width: 2, height: 2, data: Buffer.alloc(16, v) });
  const g = repoWith({
    "art/fx/f_01.png": one(10),
    "art/fx/f_02.png": one(20),
    "art/fx/f_03.png": one(30),
  });
  const id = `seq:${g.ids["art/fx/f_01.png"]}`;
  const view = inspectSheet(g.ctx, { id });
  assert.deepEqual([view.kind, view.frames.length], ["sequence", 3]);
  const out = saveSheetEdit(g.ctx, { id }, { keep: [2, 0], fps: 8 }, targetForRoot(g.ctx.repoRoot));
  const sheet = decodePng(readFileSync(join(g.repo, out.path)));
  assert.deepEqual([sheet.data[0], sheet.data[8]], [30, 10]);
  assert.equal(JSON.parse(readFileSync(join(g.repo, out.json), "utf8")).fps, 8);
});
