// A worktree can vanish at any moment, with no fallback to main (owner rule, plan 2026-11-18 §9.1;
// Task 15 with SHARED_STUDIO on). REAL git worktrees (main, A outside it, B nested in it); A is
// deleted by hand (git still lists it, prunable). Every write that names A — each MCP write tool,
// each page write by edit target, the sheet-save route, the CLIs from a deleted cwd, a generation
// whose worktree goes mid-run, a host whose launching worktree goes — is refused cleanly: nothing
// written anywhere, A never recreated, main and B untouched. Readers: worktree-vanish-readers.test.mjs.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { run as artGen } from "./art-gen.mjs";
import { loadIndex } from "./art-registry.mjs";
import { main as artStudio } from "./art-studio.mjs";
import { cliWritePath, EDIT_TARGET_HEADER, resolveWriteTarget } from "./art-write-root.mjs";
import { JEN, mockCli, scenePng } from "./lib/art-gen-job-testkit.mjs";
import { gitWorktrees, snapshotTree } from "./lib/art-write-testkit.mjs";
import { CFG } from "./lib/sprite-studio-api-image-testkit.mjs";
import { callPicker, pickerCtx } from "./lib/sprite-studio-take-fixture.mjs";
import { ACTIONS, invoke } from "./playdreams-mcp/action-registry.mjs";
import { localDeps } from "./playdreams-mcp/local-actions.mjs";
import { storeRoot } from "./sprite-studio-paths.mjs";

const GEN = { subject: "hero", prompt: "a hero", model: "gpt-image-2.5-flare", quality: "low" };
const T = { characterId: "goblin", actionId: "walk", takeId: "t-001" };
const SHA = "a".repeat(64);
// One valid body per write tool (validation runs before the target is resolved).
const BODIES = {
  studio_work_on: { image_id: "i-001" },
  studio_sprites_open: { mode: "sheet", id: "a-1", keep: [0] },
  art_generate_image: { ...GEN, out: "art/x.png" },
  art_extract: { mode: "depth", source: "art/x.png", out: "art/x-depth.png" },
  art_generate_take: { characterId: "goblin", actionId: "walk", prompt: "walks", durationSec: 5 },
  art_retake: T,
  art_cancel: T,
  art_approve_take: { ...T, rev: 1 },
  art_reclean: { ...T, rev: 1, r: 255, g: 0, b: 255, tolerance: 10 },
  art_register: { path: "art/keep.txt" },
  art_export: { characterId: "goblin", actionId: "walk", engine: "godot", rev: 1 },
  art_import_version: { path: "art/keep.txt", sha256: SHA, rev: SHA },
  art_delete: { path: "art/keep.txt", sha256: SHA },
  art_trash_empty: {},
  art_trash_restore: { trash_id: "t-abc123-abcdef" },
  art_save_selection: { ...T, rev: 1, frames: [1], fps: 12 },
  art_approve_clean: { ...T, rev: 1 },
  art_build_sheet: { characterId: "goblin", actionId: "walk", rev: 1 },
  studio_sprite_open: { path: "art/goblin.sprite.json" },
  studio_sprite_adopt: { id: "a-1" },
  studio_sprite_save: { character_id: "goblin" },
  studio_sprite_add_state: { clip_id: "a-1" },
  studio_sprite_resample: { character_id: "goblin", action_id: "walk", fps: 12, rev: 1 },
  studio_sprite_export: { character_id: "goblin", engine: "godot" },
  // 3D Character Studio writes (checkout-fenced, linked session only).
  char_draft: {
    id: "fox",
    kind: "outfit",
    payload: {
      rev: "r0-legacy",
      model: SHA,
      uvHash: SHA,
      mask: SHA,
      jumper: "#ffffff",
      previous: "",
    },
  },
  char_job: {
    id: "fox",
    action: "bake_tint",
    params: { rev: "r0-legacy", model: SHA, mask: SHA, uvHash: SHA, outfitRev: SHA },
  },
  char_job_cancel: { id: `j-${"a".repeat(32)}` },
  char_job_review: { id: `j-${"a".repeat(32)}` },
  char_publish: { job: `j-${"a".repeat(32)}`, revision: `r1-${"a".repeat(64)}` },
  char_extension_preview: { id: "fox", extension: "local-coat" },
  char_face_pose: { id: "fox", rev: "r0-legacy", sha: SHA, op: "list" },
  char_face_clip: { id: "fox", rev: "r0-legacy", sha: SHA, op: "list" },
  char_select: {
    id: "fox",
    rev: "r0-legacy",
    sha: SHA,
    topoHash: `sha256:${SHA}`,
    labelsSha: `sha256:${SHA}`,
    mode: "click",
    visibleOnly: true,
    view: { camera: [0, 1, 3], target: [0, 1, 0], fov: 45, clip: "", time: 0, restPose: true },
    faces: [0],
    png: "",
  },
  char_request: {
    id: "fox",
    rev: "r0-legacy",
    sha: SHA,
    selection: `sel-${"a".repeat(36)}`,
    type: "other",
    note: "n",
  },
  char_sketchfab_import: { uid: "a".repeat(32), use: "item" },
};
const approvals = {
  check: async () => ({ status: "approved", requestId: "apr_t" }),
  confirm: async () => ({ status: "approved", requestId: "apr_t" }),
};
const gone = (e) => e?.code === "WORKDIR_UNKNOWN" || e?.code === "PATH_ESCAPE";
const records = (root) => [...loadIndex(root).records.values()].map((r) => r.file?.path);

/** Real git worktrees with the studio mounted from main (the home), A's id taken, then A deleted. */
function vanished(prefix) {
  const L = gitWorktrees(prefix);
  const aId = resolveWriteTarget(L.main, { workdir: L.a }).checkoutId;
  const d = localDeps(L.main);
  const studio = { ...d.studio, cfg: CFG, runCli: mockCli(d.studio.root).runCli };
  rmSync(L.a, { recursive: true, force: true });
  const snap = () => [snapshotTree(L.main, [".claude"]), snapshotTree(L.b)];
  return { L, aId, studio, snap };
}

test("every write tool, over MCP and as a page button, refuses a deleted worktree; nothing written", async () => {
  const { L, aId, studio, snap } = vanished("t15-vanish-mcp-");
  assert.deepEqual(
    Object.keys(BODIES).sort(),
    ACTIONS.filter((e) => e.scope === "write")
      .map((e) => e.name)
      .sort(),
    "every write tool has a body here",
  );
  const before = snap();
  for (const [name, body] of Object.entries(BODIES)) {
    await assert.rejects(
      invoke(name, { ...body, workdir: L.a }, { via: "mcp" }, { deps: { studio }, approvals }),
      gone,
      `${name} over MCP`,
    );
    const entry = ACTIONS.find((e) => e.name === name);
    if (entry.button !== false)
      await assert.rejects(
        invoke(name, body, { via: "ui", editTarget: aId }, { deps: { studio }, approvals }),
        gone,
        `${name} as a page button`,
      );
    assert.equal(existsSync(L.a), false, `${name} recreated A`);
  }
  // The Sprites sheet-save route with the tab's header naming A.
  const ctx = pickerCtx(studio.root, L.main);
  const save = await callPicker(
    ctx,
    "POST",
    "open/sheet/save",
    { id: "a-1", keep: [0] },
    { [EDIT_TARGET_HEADER]: aId },
  );
  assert.equal(save.json?.code, "WORKDIR_UNKNOWN", JSON.stringify(save.json));
  assert.deepEqual(snap(), before, "main (store included) and B are byte-identical");
  assert.equal(existsSync(L.a), false);
});

test("CLIs from a deleted cwd (or a deleted session root) are refused and recreate nothing", async () => {
  const { L, studio, snap } = vanished("t15-vanish-cli-");
  const before = snap();
  const argv = ["generate", "--prompt", "a hero", "--model", GEN.model, "--quality", "low"];
  const io = { env: JEN, connect: async () => null, localDeps: () => ({ studio }) };
  for (const root of [L.main, L.a]) {
    const r = await artGen([...argv, "--out", "art/c.png"], { ...io, root, cwd: L.a });
    assert.equal(r.out.code, "WORKDIR_UNKNOWN", JSON.stringify(r.out));
  }
  let err = "";
  const code = artStudio(["register", "--file", "art/keep.txt", "--origin", "hand-authored"], {
    cwd: L.a,
    home: L.main,
    env: {},
    stdout: () => {},
    stderr: (s) => {
      err += s;
    },
  });
  assert.notEqual(code, 0, err);
  assert.match(err, /cwd does not exist/);
  assert.throws(() => cliWritePath("art/x.png", { cwd: L.a, home: L.main }), gone);
  // A session whose root is the deleted worktree mounts no store (it would recreate the folder).
  assert.throws(
    () => localDeps(L.a),
    (e) => e.code === "ROOT_GONE",
  );
  assert.deepEqual(snap(), before);
  assert.equal(existsSync(L.a), false);
});

test("a worktree deleted mid-generation: the paid output is kept in the store, never delivered", async () => {
  const L = gitWorktrees("t15-vanish-mid-");
  const d = localDeps(L.main);
  const cli = mockCli(d.studio.root);
  const runCli = async (x) => {
    rmSync(L.a, { recursive: true, force: true }); // A goes while the provider works
    return cli.runCli(x);
  };
  const studio = { ...d.studio, cfg: CFG, runCli };
  const mainArt = snapshotTree(join(L.main, "art"));
  const bBefore = snapshotTree(L.b);
  const r = await invoke(
    "art_generate_image",
    { ...GEN, out: "art/mid.png", workdir: L.a },
    { via: "mcp" },
    { deps: { studio }, approvals },
  );
  assert.equal(r.out ?? null, null, JSON.stringify(r));
  assert.match(String(r.error ?? r.results?.[0]?.error ?? JSON.stringify(r)), /could not write/);
  assert.equal(existsSync(L.a), false, "A was not recreated by the delivery");
  assert.deepEqual(snapshotTree(join(L.main, "art")), mainArt, "nothing fell back to main");
  assert.deepEqual(snapshotTree(L.b), bBefore);
  assert.equal(records(L.main).includes("art/mid.png"), false);
});

test("a host launched from a worktree that is then deleted keeps serving from the home", async () => {
  const L = gitWorktrees("t15-vanish-host-");
  const { spriteStudioContext } = await import("./sprite-studio-mount.mjs");
  const ss = spriteStudioContext({ root: L.a });
  assert.equal(ss.repoRoot, L.main, "a mount from A serves the home");
  assert.equal(ss.root, storeRoot(L.main));
  rmSync(L.a, { recursive: true, force: true });
  // B still writes through the same studio; nothing reappears at A.
  mkdirSync(join(L.b, "art"), { recursive: true });
  writeFileSync(join(L.b, "art", "after.png"), scenePng(4, 4));
  const r = await invoke(
    "art_register",
    { path: "art/after.png", workdir: L.b },
    { via: "mcp" },
    { deps: { studio: ss }, approvals },
  );
  assert.ok(r.artId, JSON.stringify(r));
  assert.ok(records(L.b).includes("art/after.png"));
  assert.equal(existsSync(L.a), false);
  assert.throws(
    () => spriteStudioContext({ root: L.a }),
    (e) => e.code === "ROOT_GONE",
  );
  assert.equal(existsSync(L.a), false, "a late mount from A does not recreate it");
});
