// S5 (plan 2026-11-20 §6.5): "Open in Sprites" lands on the sprite a pick belongs to. The index is
// read from the bundles on disk (never from memory), so a sheet adopted and saved is found again
// after every in-memory state is gone; a sheet whose bytes changed since adoption says so.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { recordArt } from "./art-registry-record.mjs";
import { targetForRoot } from "./art-write-root.mjs";
import { CONFIG_TRES, sheetPng, TITLE_TSCN } from "./lib/sprite-adopt-testkit.mjs";
import { sampleSprite, sha } from "./lib/sprite-record-testkit.mjs";
import { makeRepo } from "./lib/sprite-studio-take-fixture.mjs";
import { adoptHints, adoptSheet } from "./sprite-record-adopt.mjs";
import { spriteFor } from "./sprite-record-index.mjs";
import { saveSprite } from "./sprite-record-io.mjs";
import { spritesModeFor, spritesOpen } from "./sprite-studio-open.mjs";

const SHEET = "Game/assets/art/ui/cafe/sparrow/sparrow_fly_sheet.png";
const OPTS = { now: Date.parse("2026-11-20T10:00:00Z") };

function rig() {
  const { repo, root } = makeRepo("w5s-index-");
  const put = (rel, bytes, record = true) => {
    mkdirSync(join(repo, rel, ".."), { recursive: true });
    writeFileSync(join(repo, rel), bytes);
    return record
      ? recordArt(repo, { files: [join(repo, rel)], origin: "hand-authored" }).artId
      : null;
  };
  put("Game/project.godot", "config_version=5\n", false);
  put(
    "Game/config/sparrow_sheet_config.tres",
    CONFIG_TRES.replace("res://assets/sparrow/", ""),
    false,
  );
  put(
    "Game/scenes/title.tscn",
    TITLE_TSCN.replace("res://assets/sparrow/", "res://assets/art/ui/cafe/sparrow/"),
    false,
  );
  return { repo, studio: { root, repoRoot: repo }, put };
}

test("the pick kinds map to the §6.5 table: record, named file, grid, video, frame set, still", () => {
  const r = rig();
  const { doc, frames } = sampleSprite();
  const exported = sheetPng(2, 1);
  doc.exports = [
    { engine: "godot", files: [{ path: "Game/art/sprites/cafe/fly.png", sha256: sha(exported) }] },
  ];
  saveSprite(targetForRoot(r.repo), doc, frames, new Map(), OPTS);
  const ids = {
    exported: r.put("Game/art/sprites/cafe/fly.png", exported),
    sheet: r.put(SHEET, sheetPng(3, 2)),
    clip: r.put("art/ui/wip/walk.mp4", Buffer.from("mp4")),
    still: r.put("art/plain.png", sheetPng(1, 1)),
    seq: r.put("art/run/run_01.png", sheetPng(1, 1, 2, 1)),
  };
  r.put("art/run/run_02.png", sheetPng(1, 1, 2, 2));
  const mode = (id) => spritesModeFor(r.studio, { id });
  assert.equal(mode("sprite:cafe-sparrow"), "sprite");
  assert.equal(mode(ids.exported), "sprite");
  assert.equal(mode(ids.sheet), "adopt");
  assert.equal(mode(ids.clip), "clip");
  assert.equal(mode(`seq:${ids.seq}`), "sheet");
  assert.equal(mode(ids.still), "start");
  const rec = spritesOpen(r.studio, { id: "sprite:cafe-sparrow" });
  assert.equal(rec.jsonRel, "art/sprites/cafe-sparrow/cafe-sparrow.sprite.json");
  assert.equal(rec.role, "record");
  assert.throws(() => spritesOpen(r.studio, { id: "sprite:nobody" }), { code: "NOT_FOUND" });
});

test("a PNG a record exported opens that sprite with the state it holds", () => {
  const r = rig();
  const { doc, frames } = sampleSprite();
  const idle = sheetPng(1, 1, 2, 7);
  doc.exports = [
    { engine: "godot", files: [{ path: "Game/art/sprites/cafe/idle.png", sha256: sha(idle) }] },
  ];
  saveSprite(targetForRoot(r.repo), doc, frames, new Map(), OPTS);
  const id = r.put("Game/art/sprites/cafe/idle.png", idle);
  const out = spritesOpen(r.studio, { id });
  assert.deepEqual(
    { mode: out.mode, role: out.role, state: out.state, changed: out.changed },
    { mode: "sprite", role: "export", state: "idle", changed: false },
  );
  assert.equal(out.jsonRel, "art/sprites/cafe-sparrow/cafe-sparrow.sprite.json");
});

test("example-game's sparrow sheet with only a config .tres opens the adopt form, never start", () => {
  const r = rig();
  const id = r.put(SHEET, sheetPng(3, 2));
  const out = spritesOpen(r.studio, { id });
  assert.equal(out.mode, "adopt");
  assert.equal(out.path, SHEET);
  assert.equal(out.untrusted.hints.source, "config");
  assert.equal(out.untrusted.hints.from, "Game/config/sparrow_sheet_config.tres");
  assert.equal(out.untrusted.hints.rects.length, 5);
  assert.equal(out.untrusted.hints.states[0].fps, 24);
});

test("a plain still with no grid source is a start frame", () => {
  const r = rig();
  const id = r.put("art/hero.png", sheetPng(2, 2));
  assert.deepEqual(spritesOpen(r.studio, { id }), { mode: "start" });
});

test("adopt + save, then a fresh lookup finds the sprite (role adopted); changed bytes say so", () => {
  const r = rig();
  const id = r.put(SHEET, sheetPng(3, 2));
  const hints = adoptHints(r.repo, SHEET);
  const { doc, frames } = adoptSheet(r.repo, SHEET, hints, { id: "cafe-sparrow" });
  saveSprite(targetForRoot(r.repo), doc, frames, new Map(), OPTS);
  // Nothing is kept in memory: a new studio object and a direct index call both read the disk.
  const fresh = { root: r.studio.root, repoRoot: r.repo };
  const out = spritesOpen(fresh, { id });
  assert.deepEqual(
    [out.mode, out.role, out.state, out.changed],
    ["sprite", "adopted", hints.states[0].name, false],
  );
  assert.equal(spriteFor(r.repo, { rel: SHEET }).role, "adopted");
  writeFileSync(join(r.repo, SHEET), sheetPng(3, 2, 2, 5));
  const again = spritesOpen(fresh, { id });
  assert.deepEqual([again.mode, again.role, again.changed], ["sprite", "adopted", true]);
  assert.equal(spriteFor(r.repo, { rel: "art/elsewhere.png", sha256: "0".repeat(64) }), null);
});

test("a pool frame and a source clip are named by the record too", () => {
  const r = rig();
  const { doc, frames } = sampleSprite();
  const clip = Buffer.from("clip-bytes");
  doc.sources.s1.path = "art/ui/wip/clip.mp4";
  doc.sources.s1.sha256 = sha(clip);
  saveSprite(targetForRoot(r.repo), doc, frames, new Map(), OPTS);
  const clipId = r.put("art/ui/wip/clip.mp4", clip);
  const src = spritesOpen(r.studio, { id: clipId });
  assert.deepEqual(
    [src.mode, src.role, src.state, src.changed],
    ["sprite", "source", "fly", false],
  );
  const [k] = [...frames.keys()];
  const hit = spriteFor(r.repo, { rel: `art/sprites/cafe-sparrow/frames/${k}.png` });
  assert.deepEqual([hit.role, hit.state], ["frame", "fly"]);
});
