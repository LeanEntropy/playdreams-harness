// S6 (plan 2026-11-20 §6.5, §10): the sprite workspace routes. Adopt writes the bundle into the
// tab's edit target only and leaves the sheet untouched; GET loads the record into the store and
// names its media; save writes the store back into the header's checkout only, refuses without one,
// and a save with no edit changes no file.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { snapshotTree } from "./lib/art-write-testkit.mjs";
import { CONFIG_TRES, sheetPng, TITLE_TSCN } from "./lib/sprite-adopt-testkit.mjs";
import { request, res } from "./lib/sprite-studio-api-testkit.mjs";
import { HDR, workspace } from "./lib/sprite-workspace-testkit.mjs";
import { handlePickerApi } from "./sprite-studio-api-picker.mjs";

async function rawGet(ctx, url) {
  const r = res();
  await handlePickerApi(request("GET", url), r, ctx);
  return r;
}

const SHEET = "Game/assets/sparrow/sparrow_fly_sheet.png";
const JSON_REL = "art/sprites/sparrow/sparrow.sprite.json";

function sparrow() {
  const w = workspace();
  for (const dir of [w.L.main, w.L.a]) {
    w.write(dir, "Game/project.godot", "config_version=5\n");
    w.write(dir, "Game/config/sparrow_sheet_config.tres", CONFIG_TRES);
    w.write(dir, "Game/scenes/title.tscn", TITLE_TSCN);
  }
  const sheetBytes = sheetPng(3, 2);
  const sheetId = w.put(SHEET, sheetBytes);
  const clip = Buffer.from("fake-mp4-bytes");
  const clipId = w.put("art/ui/wip/fly/clip.mp4", clip);
  w.write(
    w.L.main,
    "art/ui/wip/fly/run.json",
    JSON.stringify({
      model: "wan-ai/wan-2-2/image-to-video",
      prompt: "a sparrow flaps",
      seed: 7,
      costUsd: 0.13,
    }),
  );
  return { ...w, sheetId, sheetBytes, clipId };
}

test("adopt writes the bundle into the header's checkout only; the sheet is untouched", async () => {
  const s = sparrow();
  const body = {
    id: s.sheetId,
    spriteId: "sparrow",
    sourceClip: { id: s.clipId, inSec: 1.733, outSec: 2.7, sampledFps: 30 },
  };
  const none = await s.api("POST", "sprite/adopt", body);
  assert.equal(none.status, 409);
  assert.equal(none.json.code, "EDIT_TARGET_REQUIRED");
  const before = snapshotTree(s.L.main, [".playdreams", ".claude"]);
  const ok = await s.api("POST", "sprite/adopt", body, { [HDR]: s.idA });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.deepEqual([ok.json.path, ok.json.rev], [JSON_REL, 1]);
  assert.ok(existsSync(join(s.L.a, JSON_REL)));
  assert.deepEqual(snapshotTree(s.L.main, [".playdreams", ".claude"]), before, "main is unchanged");
  assert.deepEqual(readFileSync(join(s.L.a, SHEET)), s.sheetBytes, "the sheet is never written");
  const doc = JSON.parse(readFileSync(join(s.L.a, JSON_REL), "utf8"));
  assert.equal(doc.adoptedFrom[0].via, "config");
  assert.equal(doc.states[0].frames.length, 5);
  assert.deepEqual([doc.states[0].source.inSec, doc.states[0].source.outSec], [1.733, 2.7]);
  assert.equal(doc.sources.s1.generation.model, "wan-ai/wan-2-2/image-to-video");
  assert.equal(doc.sources.s1.generation.basis, "sidecar");
});

test("GET sprite loads the record into the store and names its media; by art id too", async () => {
  const s = sparrow();
  await s.api("POST", "sprite/adopt", { id: s.sheetId, spriteId: "sparrow" }, { [HDR]: s.idA });
  const r = await s.api("GET", `sprite?path=${encodeURIComponent(JSON_REL)}&checkout=${s.idA}`);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.characterId, "sparrow");
  assert.deepEqual(r.json.missing, []);
  assert.equal(r.json.storeDiffers, false);
  const st = r.json.media.states[0];
  assert.ok(st.actionId && st.takeId && Number.isInteger(st.rev), JSON.stringify(st));
  const fid = r.json.doc.states[0].frames[0].frame;
  assert.match(
    r.json.media.frames[fid],
    /^\/api\/art-studio\/sprite\/file\?path=.*&frame=f-.*&checkout=/,
  );
  const frame = await rawGet(s.ctx, r.json.media.frames[fid]);
  assert.equal(frame.statusCode, 200);
  assert.equal(frame.headers["Content-Type"], "image/png");
  const byId = await s.api("GET", `sprite?id=${s.sheetId}`, undefined, { [HDR]: s.idA });
  assert.deepEqual([byId.json.role, byId.json.jsonRel], ["adopted", JSON_REL]);
  const again = await s.api("GET", `sprite?path=${encodeURIComponent(JSON_REL)}&checkout=${s.idA}`);
  assert.equal(again.json.storeDiffers, false, "a second open keeps the store as it is");
  const bad = await s.api("GET", "sprite?path=../../etc/passwd");
  assert.equal(bad.status, 400);
});

test("save writes to the header's checkout only, refuses without one; no edit changes no file", async () => {
  const s = sparrow();
  await s.api("POST", "sprite/adopt", { id: s.sheetId, spriteId: "sparrow" }, { [HDR]: s.idA });
  await s.api("GET", `sprite?path=${encodeURIComponent(JSON_REL)}&checkout=${s.idA}`);
  const none = await s.api("POST", "sprite/save", { characterId: "sparrow" });
  assert.equal(none.status, 409);
  assert.equal(none.json.code, "EDIT_TARGET_REQUIRED");
  const bytes = readFileSync(join(s.L.a, JSON_REL));
  const same = await s.api(
    "POST",
    "sprite/save",
    { characterId: "sparrow" },
    { [HDR]: s.idA, "if-match": "1" },
  );
  assert.equal(same.status, 200, JSON.stringify(same.json));
  assert.deepEqual([same.json.changed, same.json.rev], [false, 1]);
  assert.deepEqual(readFileSync(join(s.L.a, JSON_REL)), bytes, "byte-identical");
  assert.equal(existsSync(join(s.L.main, JSON_REL)), false, "nothing lands in main");
  const stale = await s.api(
    "POST",
    "sprite/save",
    { characterId: "sparrow" },
    { [HDR]: s.idA, "if-match": "5" },
  );
  assert.equal(stale.status, 409);
});

test("re-opening a sheet whose bytes changed says so; the sprite list names the record", async () => {
  const s = sparrow();
  await s.api("POST", "sprite/adopt", { id: s.sheetId, spriteId: "sparrow" }, { [HDR]: s.idA });
  writeFileSync(join(s.L.a, SHEET), sheetPng(3, 2, 2, 9));
  const r = await s.api("GET", `sprite?id=${s.sheetId}`, undefined, { [HDR]: s.idA });
  assert.deepEqual([r.json.role, r.json.changed], ["adopted", true]);
  const list = await s.api("GET", `sprite/list?checkout=${s.idA}`);
  assert.deepEqual(
    list.json.sprites.map((x) => x.id),
    ["sparrow"],
  );
});
