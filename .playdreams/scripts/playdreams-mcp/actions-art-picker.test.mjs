// X0 (plan 2026-11-20 §2 rule 14): the take workspace's Save, Approve clean and Build sprite sheet
// as tools, over the same functions their routes call, each a workdir write with If-Match rev.
import assert from "node:assert/strict";
import { test } from "node:test";
import { importFixtureTake, makeRepo, NOW } from "../lib/sprite-studio-take-fixture.mjs";
import { readCharacter } from "../sprite-studio-store-core.mjs";
import { invoke, toolsFor } from "./action-registry.mjs";

function scene() {
  const { repo, root } = makeRepo("x0-picker-");
  const take = importFixtureTake(root);
  const deps = { studio: { root, repoRoot: repo, now: NOW } };
  const rev = () => readCharacter(root, "hero").rev;
  const call = (name, args) =>
    invoke(name, { workdir: repo, ...args }, { via: "mcp" }, { deps }).catch((e) => ({
      ok: false,
      code: e.code,
      error: e.message,
    }));
  return { take, rev, call };
}

test("save the selection, approve the clean frames and build the sheet from the chat", async () => {
  const s = scene();
  const ids = { characterId: "hero", actionId: "walk", takeId: s.take.takeId };
  const sel = await s.call("art_save_selection", {
    ...ids,
    rev: s.rev(),
    frames: [1, 2, 2, 3],
    fps: 8,
  });
  assert.equal(sel.ok, true, sel.error);
  assert.deepEqual(sel.selection.frames, [1, 2, 2, 3]);
  const clean = await s.call("art_approve_clean", { ...ids, rev: s.rev() });
  assert.equal(clean.ok, true, clean.error);
  const sheet = await s.call("art_build_sheet", {
    characterId: "hero",
    actionId: "walk",
    rev: s.rev(),
  });
  assert.equal(sheet.ok, true, sheet.error);
});

test("a stale rev is refused, and every picker tool requires workdir", async () => {
  const s = scene();
  const ids = { characterId: "hero", actionId: "walk", takeId: s.take.takeId };
  const stale = await s.call("art_save_selection", {
    ...ids,
    rev: s.rev() + 5,
    frames: [1],
    fps: 8,
  });
  assert.equal(stale.ok, false);
  assert.equal(stale.code, "REVISION_CONFLICT");
  const tools = toolsFor({ forward: async () => null });
  for (const n of ["art_save_selection", "art_approve_clean", "art_build_sheet"])
    assert.ok(tools.find((t) => t.name === n).inputSchema.required.includes("workdir"), n);
});
