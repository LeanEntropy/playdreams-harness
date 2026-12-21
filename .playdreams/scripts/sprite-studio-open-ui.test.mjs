// The "Open from gallery" page pieces, pure: the picker's filters and load form, the sheet editor's
// keep/drop and drag-reorder state, the "Open in Sprites" buttons, and the shell serving the files.
import assert from "node:assert/strict";
import { test } from "node:test";
import { spritesButton } from "./sprite-studio-assets/gallery-view.js";
import { renderUploadForm } from "./sprite-studio-assets/list-view.js";
import {
  changedValues,
  renderLoadForm,
  renderPicker,
  renderTile,
  renderTiles,
  showsFor,
} from "./sprite-studio-assets/open-picker.js";
import {
  keptOrder,
  moveFrame,
  newEdit,
  renderFrames,
  toggleKeep,
} from "./sprite-studio-assets/sheet-edit.js";
import { assetFile, STYLES } from "./sprite-studio-shell-assets.mjs";

test("the Sprites list offers Open from gallery next to Upload", () => {
  assert.match(
    renderUploadForm(),
    /Upload<\/button><button class="btn" type="button" id="open-gallery"/,
  );
});

test("the picker filters by what the action accepts and asks the right load questions", () => {
  assert.deepEqual(showsFor("image"), ["image"]);
  assert.ok(showsFor("motion").includes("sequence"));
  const html = renderPicker({ accept: "motion" });
  assert.match(html, /id="op-show"/);
  // Where: the Gallery's four categories, nothing else.
  const where = /id="op-where">([\s\S]*?)<\/select>/.exec(html)[1];
  assert.deepEqual(
    [...where.matchAll(/value="([^"]*)">([^<]*)</g)].map((m) => [m[1], m[2]]),
    [
      ["", "All"],
      ["game", "In Game"],
      ["marketing", "Marketing"],
      ["progress", "In Progress"],
    ],
  );
  assert.match(html, /id="op-rescan"/);
  assert.doesNotMatch(html, /value="image"/, "Sprites does not offer stills");
  const sheet = renderLoadForm({ id: "a-1", kind: "sheet", name: "run" });
  for (const f of ["columns", "rows", "frames"]) assert.match(sheet, new RegExp(`name="${f}"`));
  assert.match(sheet, /name="fps"[^>]*value="12"/, "playback fps defaults to 12");
  const clip = renderLoadForm({ id: "a-2", kind: "clip", name: "walk" });
  assert.match(clip, /name="inSec"/, "an over-long clip asks for in/out (plan 2026-11-20 S8)");
  assert.match(clip, /name="outSec"/);
  assert.doesNotMatch(clip, /name="columns"/);
  assert.match(
    renderTile({ id: "x", kind: "clip", name: "<b>", folder: "art" }),
    /&lt;b&gt;/,
    "escaped",
  );
});

test("sheet editor state: toggle keeps or drops, drag reorders, the save keeps only kept frames in order", () => {
  let s = newEdit(4);
  s = toggleKeep(s, 1);
  s = moveFrame(s, 3, 0);
  assert.deepEqual(keptOrder(s), [3, 0, 2]);
  assert.equal(toggleKeep(s, 9), s, "an out-of-range position is a no-op");
  assert.equal(moveFrame(s, 0, 0), s);
  const html = renderFrames("a-1", s, { columns: 4, rows: 1 });
  assert.equal((html.match(/se-frame dropped/g) ?? []).length, 1);
  assert.match(html, /draggable="true"/);
  assert.match(html, /open\/frame\?id=a-1&amp;index=3&amp;columns=4&amp;rows=1/);
});

test("Open in Sprites shows for clips, frame sets and PNGs, not for other media", () => {
  const b = (path, kind = "image") => spritesButton({ artId: "a-1", file: { path, kind } }, {});
  assert.match(b("art/walk.mp4", "video"), /href="\/art-studio\?open=a-1"/);
  assert.match(b("art/fx", "set"), /Open in Sprites/);
  assert.match(b("art/hero.png"), /Open in Sprites/);
  assert.equal(b("art/hero.svg"), "");
  assert.equal(
    spritesButton({ artId: "a", file: { path: "a.png", kind: "image" } }, { missing: true }),
    "",
  );
});

test("the shell serves the new page files and loads the stylesheet", () => {
  for (const f of [
    "open-picker.js",
    "sheet-edit.js",
    "generate-frames.js",
    "sprite-studio-open.css",
  ])
    assert.ok(assetFile(f), f);
  assert.ok(STYLES.includes("sprite-studio-open.css"));
});

test("the load form opens pre-filled with the detected grid, its source, a guess marker and dissent", () => {
  const det = {
    columns: 4,
    rows: 1,
    frames: 4,
    fps: 24,
    label: "4x1 · 4 frames · from victory_celebration.tscn (particles)",
    others: ["2x2 · 4 frames · from fx.tres (config)"],
    guessed: false,
  };
  const html = renderLoadForm({ id: "a-1", kind: "sheet", name: "fx" }, det);
  assert.match(html, /name="columns"[^>]*value="4"/);
  assert.match(html, /name="fps"[^>]*value="24"/);
  assert.match(html, /from victory_celebration\.tscn \(particles\)/);
  assert.match(html, /Other sources disagree: 2x2/);
  assert.doesNotMatch(html, /guessed/);
  const guessed = renderLoadForm({ id: "a", kind: "sheet", name: "x" }, { ...det, guessed: true });
  assert.match(guessed, /guessed: check it/);
  const card = renderTiles([{ id: "a", kind: "sheet", name: "x", grid: { label: det.label } }]);
  assert.match(card, /from victory/, "the card shows the grid and its source");
  const flat = renderTiles([{ id: "a", kind: "sheet", name: "x", folder: "f" }]);
  assert.doesNotMatch(flat, /<details/, "no folder grouping");
  const same = changedValues({ columns: 4, rows: 1, frames: 4, fps: 24 }, det);
  assert.deepEqual(same, { fps: 24 }, "an unchanged grid is re-detected server-side");
  const edited = changedValues({ columns: 2, rows: 1, frames: 4 }, det);
  assert.deepEqual(edited, { columns: 2, rows: 1, frames: 4 });
});
