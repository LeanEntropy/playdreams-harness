// The two transports of a write (plan 2026-11-18 §9.3, §10), on the hand-built worktree layout:
//   - ui-transport: every write entry with a page button, posted with today's body, runs (store
//     class) or answers 409 EDIT_TARGET_REQUIRED without the X-PD-Edit-Target header (checkout
//     class) and runs in that checkout with it; over MCP the same entries need `workdir`.
//   - sheet-save-target: the browser's POST open/sheet/save and MCP studio_sprites_open with keep,
//     from B while the host runs from the primary tree, write the PNG, its .sheet.json and the
//     record in B only, reading a source that exists only in the primary tree.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadIndex } from "./art-registry.mjs";
import { recordArt } from "./art-registry-record.mjs";
import { EDIT_TARGET_HEADER } from "./art-write-root.mjs";
import { checkoutIdFor } from "./lib/art-project.mjs";
import { snapshotTree, worktreeLayout } from "./lib/art-write-testkit.mjs";
import { callPicker, pickerCtx, STORE_DEPS } from "./lib/sprite-studio-take-fixture.mjs";
import { ACTIONS, invoke } from "./playdreams-mcp/action-registry.mjs";
import { encodePng } from "./png-codec.mjs";
import { STORE_REL } from "./sprite-studio-paths.mjs";
import { initStore } from "./sprite-studio-store-core.mjs";

const A_ID = checkoutIdFor("agent-a1");
const B_ID = checkoutIdFor("agent-b2");
const T = { characterId: "goblin", actionId: "walk", takeId: "t-001" };
// Today's page bodies, one per write entry with a button. A new one fails until it is listed.
const BODIES = {
  studio_work_on: { image_id: "i-001" },
  "studio_sprites_open(store)": { mode: "start", id: "i-001" },
  "studio_sprites_open(checkout)": { mode: "sheet", id: "a-1", keep: [0] },
  art_generate_take: { characterId: "goblin", actionId: "walk", prompt: "walks", durationSec: 5 },
  art_cancel: T,
  art_approve_take: { ...T, rev: 1 },
  art_reclean: { ...T, rev: 1, r: 255, g: 0, b: 255, tolerance: 10 },
  art_export: { characterId: "goblin", actionId: "walk", engine: "godot", rev: 1 },
  art_save_selection: { ...T, rev: 1, frames: [1], fps: 12 },
  art_approve_clean: { ...T, rev: 1 },
  art_build_sheet: { characterId: "goblin", actionId: "walk", rev: 1 },
  studio_sprite_open: { path: "art/goblin.sprite.json" },
  studio_sprite_adopt: { id: "a-1" },
  studio_sprite_save: { character_id: "goblin" },
  studio_sprite_add_state: { clip_id: "a-1" },
  studio_sprite_resample: { character_id: "goblin", action_id: "walk", fps: 12, rev: 1 },
  studio_sprite_export: { character_id: "goblin", engine: "godot" },
};
const approvals = {
  check: async () => ({ status: "approved", requestId: "apr_t" }),
  confirm: async () => ({ status: "approved", requestId: "apr_t" }),
};

/** Each write entry with a button, its handler a spy (validate/resolve dropped: transport only). */
function spies() {
  const seen = [];
  const actions = ACTIONS.filter((e) => e.scope === "write" && e.button !== false).map((e) => {
    const { validate: _v, resolve: _r, ...rest } = e;
    return {
      ...rest,
      handler: (_args, _deps, meta) => {
        seen.push({ name: e.name, meta });
        return { ok: 1 };
      },
    };
  });
  return { actions, seen };
}

test("ui-transport: store class runs, checkout class needs the tab's edit target; MCP needs workdir", async () => {
  const L = worktreeLayout();
  const { actions, seen } = spies();
  const deps = {
    studio: { root: join(L.main, STORE_REL), repoRoot: L.main },
    writeRootOpts: { runGit: L.runGit },
  };
  const names = [...new Set(Object.keys(BODIES).map((k) => k.replace(/\(.*\)$/, "")))].sort();
  assert.deepEqual(actions.map((a) => a.name).sort(), names, "every write button has a body here");
  const call = (key, meta) =>
    invoke(key.replace(/\(.*\)$/, ""), BODIES[key], meta, { actions, deps, approvals });
  for (const key of Object.keys(BODIES)) {
    const entry = actions.find((a) => a.name === key.replace(/\(.*\)$/, ""));
    const cls = typeof entry.target === "function" ? entry.target(BODIES[key]) : entry.target;
    seen.length = 0;
    if (cls === "checkout")
      await assert.rejects(
        call(key, { via: "ui" }),
        (e) => e.status === 409 && e.code === "EDIT_TARGET_REQUIRED",
        key,
      );
    else {
      await call(key, { via: "ui" });
      assert.equal(seen.at(-1).meta.target, undefined, `${key} runs with no target`);
    }
    await call(key, { via: "ui", editTarget: B_ID });
    assert.equal(seen.at(-1).meta.target.root, L.b, `${key} with the header targets B`);
    await assert.rejects(call(key, { via: "mcp" }), (e) => e.code === "WORKDIR_REQUIRED", key);
    await invoke(
      key.replace(/\(.*\)$/, ""),
      { ...BODIES[key], workdir: L.a },
      { via: "mcp" },
      { actions, deps, approvals },
    );
    assert.equal(seen.at(-1).meta.target.checkoutId, A_ID, `${key} over MCP targets its workdir`);
  }
  // "Work on this" posts only image_id, exactly as today, and runs.
  await invoke(
    "studio_work_on",
    { image_id: "i-001" },
    { via: "ui" },
    { actions, deps, approvals },
  );
  // A forged meta.target never reaches a handler: only the header or workdir select a target.
  await invoke(
    "studio_work_on",
    BODIES.studio_work_on,
    { via: "ui", target: { root: L.foreign, checkoutId: "w-main" } },
    { actions, deps, approvals },
  );
  assert.equal(seen.at(-1).meta.target, undefined);
});

function sheetIn(L) {
  const store = join(L.main, STORE_REL);
  mkdirSync(store, { recursive: true });
  initStore(store, STORE_DEPS);
  const w = 12;
  const data = Buffer.alloc(w * 3 * 4);
  for (let y = 0; y < 3; y++)
    for (let x = 0; x < w; x++) data.set([Math.floor(x / 3) * 40, 0, 0, 255], (y * w + x) * 4);
  mkdirSync(join(L.main, "art"), { recursive: true });
  writeFileSync(join(L.main, "art", "run.png"), encodePng({ width: w, height: 3, data }));
  const meta = { columns: 4, rows: 1, cellWidth: 3, cellHeight: 3, frameCount: 4, fps: 10 };
  writeFileSync(join(L.main, "art", "run.sheet.json"), JSON.stringify(meta));
  const id = recordArt(L.main, {
    files: [join(L.main, "art", "run.png")],
    origin: "hand-authored",
  }).artId;
  const ctx = { ...pickerCtx(store, L.main), writeRootOpts: { runGit: L.runGit } };
  return { id, ctx };
}

test("sheet-save-target: page and MCP saves from B land in B, reading a source only main has", async () => {
  const L = worktreeLayout();
  const { id, ctx } = sheetIn(L);
  const mainBefore = snapshotTree(L.main, [".claude", ".playdreams"]);
  const none = await callPicker(ctx, "POST", "open/sheet/save", { id, keep: [3, 1] });
  assert.equal(none.status, 409, JSON.stringify(none.json));
  assert.equal(none.json.code, "EDIT_TARGET_REQUIRED");
  const page = await callPicker(
    ctx,
    "POST",
    "open/sheet/save",
    { id, keep: [3, 1] },
    { [EDIT_TARGET_HEADER]: B_ID },
  );
  assert.equal(page.status, 200, JSON.stringify(page.json));
  assert.equal(page.json.path, "art/run-edit-1.png");
  for (const f of ["run-edit-1.png", "run-edit-1.sheet.json"])
    assert.ok(existsSync(join(L.b, "art", f)), f);
  const inB = [...loadIndex(L.b).records.values()].map((r) => r.file.path);
  assert.ok(inB.includes("art/run-edit-1.png"), "the record is in B's registry");
  const mcp = await invoke(
    "studio_sprites_open",
    { mode: "sheet", id, keep: [0], workdir: L.b, show: false },
    { via: "mcp" },
    { deps: { studio: ctx, writeRootOpts: { runGit: L.runGit } } },
  );
  assert.equal(mcp.saved.path, "art/run-edit-2.png");
  assert.ok(existsSync(join(L.b, "art", "run-edit-2.sheet.json")));
  assert.deepEqual(
    snapshotTree(L.main, [".claude", ".playdreams"]),
    mainBefore,
    "main art untouched",
  );
  assert.equal(existsSync(join(L.a, "art")), false, "A untouched");
  assert.equal(
    JSON.parse(readFileSync(join(L.b, "art", "run-edit-1.sheet.json"), "utf8")).lineage.op,
    "sheet-edit",
  );
});
