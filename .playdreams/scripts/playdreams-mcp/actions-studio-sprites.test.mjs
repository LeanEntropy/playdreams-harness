// studio_sprites_open: the schema validates, each mode runs the page's own server code, and a
// session's call lands the focused tab on the Sprites page in that mode.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { recordArt } from "../art-registry-record.mjs";
import { targetForRoot } from "../art-write-root.mjs";
import { sampleSprite } from "../lib/sprite-record-testkit.mjs";
import { makeRepo } from "../lib/sprite-studio-take-fixture.mjs";
import { encodePng } from "../png-codec.mjs";
import { saveSprite } from "../sprite-record-io.mjs";
import { invoke } from "./action-registry.mjs";
import { schemaProblems } from "./action-schema.mjs";
import { STUDIO_SPRITES_ACTIONS } from "./actions-studio-sprites.mjs";

const RUN_SHEET = {
  version: 1,
  name: "run",
  sheet: "run.png",
  frameCount: 2,
  columns: 2,
  rows: 1,
  cellWidth: 4,
  cellHeight: 4,
  sheetWidth: 8,
  sheetHeight: 4,
  fps: 12,
  loop: true,
};
const png = (w, h) => encodePng({ width: w, height: h, data: Buffer.alloc(w * h * 4, 50) });

function rig() {
  const { repo, root } = makeRepo("pd-sprites-open-");
  const put = (rel, bytes) => {
    mkdirSync(join(repo, rel, ".."), { recursive: true });
    writeFileSync(join(repo, rel), bytes);
    return recordArt(repo, { files: [join(repo, rel)], origin: "hand-authored" }).artId;
  };
  const sent = [];
  const hub = {
    focusedTab: () => "tab_1",
    hasTab: (t) => t === "tab_1",
    sendTo: (t, kind, ev) => sent.push([t, kind, ev]),
  };
  return {
    sent,
    ids: { sheet: put("art/run.png", png(8, 4)), clip: put("art/walk.mp4", Buffer.from("mp4")) },
    deps: { studio: { root, repoRoot: repo }, hub },
  };
}
const call = (r, args) => invoke("studio_sprites_open", args, { via: "mcp" }, { deps: r.deps });

test("the schema is a valid closed object and refuses incomplete calls", async () => {
  const [entry] = STUDIO_SPRITES_ACTIONS;
  assert.deepEqual(schemaProblems(entry.schema), []);
  const r = rig();
  await assert.rejects(call(r, { mode: "clip", id: r.ids.clip }), (e) => e.status === 400);
  await assert.rejects(call(r, { mode: "sheet" }), (e) => e.status === 400);
  await assert.rejects(
    call(r, { mode: "sheet", id: r.ids.sheet, path: "art/run.png" }),
    (e) => e.status === 400,
  );
  await assert.rejects(
    call(r, { mode: "start", id: r.ids.sheet, keep: [0] }),
    (e) => e.status === 400,
  );
});

test("sheet mode returns frames, and with keep saves a new sheet; the tab lands in the editor", async () => {
  const r = rig();
  const view = await call(r, { mode: "sheet", id: r.ids.sheet, columns: 2, rows: 1 });
  assert.equal(view.frames.length, 2);
  assert.equal(view.shownIn, "tab_1");
  assert.equal(r.sent[0][2].args.query, `?sheet=${r.ids.sheet}`);
  const saved = await call(r, {
    mode: "sheet",
    id: r.ids.sheet,
    columns: 2,
    rows: 1,
    keep: [1],
    show: false,
  });
  assert.equal(saved.saved.path, "art/run-edit-1.png");
  assert.equal(r.sent.length, 1, "show:false sends nothing");
});

test("start mode resolves an image for art_generate_take; a missing id is a 404", async () => {
  const r = rig();
  const out = await call(r, { mode: "start", id: r.ids.sheet, show: false });
  assert.deepEqual([out.slot, out.artId, out.path], ["start", r.ids.sheet, "art/run.png"]);
  await assert.rejects(call(r, { mode: "end", id: "nope-1" }), (e) => e.status === 404);
});

test("sprite and adopt modes: a record opens as a sprite, a recorded-grid sheet as adopt (S5)", async () => {
  const r = rig();
  const repo = r.deps.studio.repoRoot;
  writeFileSync(join(repo, "art/run.sheet.json"), JSON.stringify(RUN_SHEET));
  const adopt = await call(r, { mode: "adopt", id: r.ids.sheet, show: false });
  assert.equal(adopt.mode, "adopt");
  assert.equal(adopt.untrusted.hints.source, "sheet-json");
  const { doc, frames } = sampleSprite("hero");
  saveSprite(targetForRoot(repo), doc, frames, new Map(), { now: 0 });
  const sprite = await call(r, { mode: "sprite", id: "sprite:hero" });
  assert.equal(sprite.jsonRel, "art/sprites/hero/hero.sprite.json");
  assert.equal(r.sent.at(-1)[2].args.query, `?sprite=${encodeURIComponent(sprite.jsonRel)}`);
  await assert.rejects(call(r, { mode: "sprite", id: r.ids.clip }), (e) => e.code === "WRONG_MODE");
});
