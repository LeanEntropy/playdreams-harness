// X0 (plan 2026-11-20 §6, owner test 25): the sprite tools run the Sprites page's own routes'
// code, land in the caller's workdir only, and each requires workdir. Adopt, open and save here
// run against a linked worktree (A); main stays as it was.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { snapshotTree } from "../lib/art-write-testkit.mjs";
import { CONFIG_TRES, sheetPng, TITLE_TSCN } from "../lib/sprite-adopt-testkit.mjs";
import { workspace } from "../lib/sprite-workspace-testkit.mjs";
import { invoke, toolsFor } from "./action-registry.mjs";

const SHEET = "Game/assets/sparrow/sparrow_fly_sheet.png";
const JSON_REL = "art/sprites/sparrow/sparrow.sprite.json";
const SPRITE_TOOLS = [
  "studio_sprite_open",
  "studio_sprite_adopt",
  "studio_sprite_save",
  "studio_sprite_add_state",
  "studio_sprite_resample",
  "studio_sprite_export",
];

function sparrow() {
  const w = workspace("x0-sprite-");
  for (const dir of [w.L.main, w.L.a]) {
    w.write(dir, "Game/project.godot", "config_version=5\n");
    w.write(dir, "Game/config/sparrow_sheet_config.tres", CONFIG_TRES);
    w.write(dir, "Game/scenes/title.tscn", TITLE_TSCN);
  }
  const sheetId = w.put(SHEET, sheetPng(3, 2));
  const deps = { studio: w.ctx, writeRootOpts: { runGit: w.L.runGit } };
  const call = (name, args) =>
    invoke(name, { workdir: w.L.a, ...args }, { via: "mcp" }, { deps }).catch((e) => ({
      ok: false,
      code: e.code,
      error: e.message,
    }));
  return { ...w, sheetId, call };
}

test("every sprite tool requires workdir", () => {
  const tools = toolsFor({ forward: async () => null });
  for (const n of SPRITE_TOOLS) {
    const t = tools.find((x) => x.name === n);
    assert.ok(t, n);
    assert.ok(t.inputSchema.required.includes("workdir"), n);
  }
});

test("adopt, open and save land in the workdir's checkout only", async () => {
  const s = sparrow();
  const before = snapshotTree(s.L.main, [".playdreams", ".claude"]);
  const adopted = await s.call("studio_sprite_adopt", {
    id: s.sheetId,
    sprite_id: "sparrow",
    fps: 12,
  });
  assert.equal(adopted.ok, true, adopted.error);
  assert.equal(adopted.path, JSON_REL);
  assert.ok(existsSync(join(s.L.a, JSON_REL)));
  const doc = JSON.parse(readFileSync(join(s.L.a, JSON_REL), "utf8"));
  assert.equal(doc.states[0].fps, 12, "the form's playback fps");
  const opened = await s.call("studio_sprite_open", { path: JSON_REL, show: false });
  assert.equal(opened.characterId, "sparrow", opened.error);
  assert.equal(opened.doc.states.length, 1);
  const saved = await s.call("studio_sprite_save", {
    character_id: "sparrow",
    rev: opened.doc.rev,
  });
  assert.equal(saved.ok, true, saved.error);
  assert.equal(saved.changed, false, "a save with no edit changes no file");
  assert.deepEqual(snapshotTree(s.L.main, [".playdreams", ".claude"]), before, "main is unchanged");
});

test("export is destructive: no confirm, no files", async () => {
  const s = sparrow();
  await s.call("studio_sprite_adopt", { id: s.sheetId, sprite_id: "sparrow" });
  const before = snapshotTree(s.L.a, [".playdreams", ".claude"]);
  const r = await s.call("studio_sprite_export", { character_id: "sparrow", engine: "godot" });
  assert.equal(r.code, "APPROVAL_UNAVAILABLE");
  assert.deepEqual(snapshotTree(s.L.a, [".playdreams", ".claude"]), before);
});

test("add_state and resample refuse bad input before touching anything", async () => {
  const s = sparrow();
  assert.equal((await s.call("studio_sprite_add_state", {})).code, "BAD_ARGS");
  assert.equal((await s.call("studio_sprite_add_state", { finish: true })).code, "BAD_ARGS");
  const missing = await s.call("studio_sprite_resample", {
    character_id: "nobody",
    action_id: "fly",
    fps: 12,
    rev: 1,
  });
  assert.equal(missing.ok, false);
});
