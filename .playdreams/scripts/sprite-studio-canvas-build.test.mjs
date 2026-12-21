import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { importFixtureTake, makeRepo, NOW, STORE_DEPS } from "./lib/sprite-studio-take-fixture.mjs";
import { approveClean } from "./sprite-studio-matte.mjs";
import { parseSheetMeta, sheetVersionOf } from "./sprite-studio-neutral.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { saveSelection } from "./sprite-studio-selection.mjs";
import { buildSheet, readSheet } from "./sprite-studio-sheet.mjs";
import { runStoreCli } from "./sprite-studio-store.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";

const rev = (root, id = "hero") => readCharacter(root, id).rev;

// Import a take for one action, select a small window, approve the matte, pack the sheet.
function packAction(root, { characterId = "hero", actionId, size, frames }) {
  importFixtureTake(root, { characterId, actionId, count: 8, size });
  const ids = { characterId, actionId };
  saveSelection(root, {
    ...ids,
    takeId: "t-001",
    frames,
    fps: 8,
    pingpong: false,
    ifMatchRev: rev(root, characterId),
    now: NOW,
  });
  approveClean(root, { ...ids, takeId: "t-001", ifMatchRev: rev(root, characterId), now: NOW });
  return buildSheet(root, { ...ids, ifMatchRev: rev(root, characterId), now: NOW });
}

test("§5.9 end to end: two actions share ONE canvas and pivot; the anchor stays byte-identical", () => {
  const { root } = makeRepo("ss-canvas-e2e-");
  // The anchor built ALONE on a solo character — the baseline for the byte-identity claim.
  packAction(root, { characterId: "solo", actionId: "idle", size: 96, frames: [1, 2, 3] });
  const solo = readSheet(root, { characterId: "solo", actionId: "idle" });

  // A character with idle (anchor, 96px framing) AND walk (a differently-framed 64px clip). idle is
  // built first, so it defines the character's canonical canvas; walk normalizes onto it.
  packAction(root, { characterId: "hero", actionId: "idle", size: 96, frames: [1, 2, 3] });
  packAction(root, { characterId: "hero", actionId: "walk", size: 64, frames: [1, 2, 3] });
  const idle = readSheet(root, { characterId: "hero", actionId: "idle" });
  const walk = readSheet(root, { characterId: "hero", actionId: "walk" });

  // §5.9: canvas and pivot are IDENTICAL across the two actions, and walk registers against idle.
  assert.deepEqual(walk.meta.canvas, idle.meta.canvas, "one shared canvas across actions");
  assert.deepEqual(walk.meta.pivot, idle.meta.pivot, "one shared pivot across actions");
  assert.equal(walk.meta.registration.anchorAction, "idle");
  assert.equal(idle.meta.registration.anchorAction, "idle");
  // walk was a smaller clip: it is scaled+composited onto the shared canvas, so every walk cell is now
  // exactly the shared canvas size (it was 64x64 before normalization).
  assert.deepEqual(
    [walk.meta.cellWidth, walk.meta.cellHeight],
    [idle.meta.canvas.width, idle.meta.canvas.height],
  );
  assert.equal(walk.meta.frames[0].w, idle.meta.canvas.width);

  // NON-NORMALIZED byte-identity: the anchor of a multi-action character is packed IDENTICALLY to the
  // same action built alone — same PNG bytes, same fingerprint, same canvas. Only owning ids differ.
  assert.equal(idle.meta.page.sha256, solo.meta.page.sha256, "identical sheet PNG bytes");
  assert.equal(idle.meta.fingerprint, solo.meta.fingerprint, "identical recipe fingerprint");
  assert.deepEqual(idle.meta.canvas, solo.meta.canvas);
  assert.deepEqual(
    readFileSync(paths(root).sheetImage("hero", "idle")),
    readFileSync(paths(root).sheetImage("solo", "idle")),
    "the anchor sheet PNG file is byte-for-byte identical",
  );

  // The character's canonical canvas + anchor are persisted on the doc once the anchor is packed.
  const doc = readCharacter(root, "hero");
  assert.equal(doc.registration.anchorAction, "idle");
  assert.equal(doc.canvas.width, idle.meta.canvas.width);
  assert.ok(doc.canvas.width > 0 && doc.canvas.bodyHeightPx > 0);
});

test("the upgrade-sheet verb writes a version-2 .sheet.json beside the format-1 file, leaving it intact", () => {
  const { repo, root } = makeRepo("ss-canvas-upgrade-");
  packAction(root, { characterId: "hero", actionId: "idle", size: 96, frames: [1, 2, 3] });
  const p = paths(root);
  const before = readFileSync(p.sheetMeta("hero", "idle"), "utf8");

  const out = runStoreCli(["upgrade-sheet", "--id", "hero"], { repoRoot: repo, store: STORE_DEPS });
  assert.equal(out.ok, true);
  assert.deepEqual(
    out.upgraded.map((u) => u.actionId),
    ["idle"],
  );

  // The original format-1 file is untouched; a new version-2 file sits beside it.
  assert.equal(readFileSync(p.sheetMeta("hero", "idle"), "utf8"), before, "format-1 left intact");
  const v2 = parseSheetMeta(readFileSync(p.sheetV2Meta("hero", "idle"), "utf8"));
  assert.equal(sheetVersionOf(v2), "version-2");
  // Same body, only the discriminator changed.
  const f1 = JSON.parse(before);
  assert.equal(v2.version, 2);
  assert.equal(v2.format, undefined);
  assert.deepEqual(v2.frames, f1.frames);
  assert.deepEqual(v2.canvas, f1.canvas);
  // readSheet still reads the format-1 file exactly as before — nothing auto-upgraded on read.
  assert.equal(readSheet(root, { characterId: "hero", actionId: "idle" }).stale, false);
});

test("registrationOverride/registrationFrame are editable and re-stale only that action's sheet", () => {
  const { repo, root } = makeRepo("ss-canvas-reg-");
  packAction(root, { characterId: "hero", actionId: "idle", size: 96, frames: [1, 2, 3] });
  assert.equal(readSheet(root, { characterId: "hero", actionId: "idle" }).stale, false);

  const out = runStoreCli(
    [
      "set-registration",
      "--id",
      "hero",
      "--action",
      "idle",
      "--frame",
      "2",
      "--if-match",
      String(rev(root)),
    ],
    { repoRoot: repo, store: STORE_DEPS },
  );
  assert.equal(out.ok, true);
  assert.equal(out.registrationFrame, 2);
  // Editing the registration moved the normalized recipe, so the built sheet is now stale (rebuild).
  assert.equal(readSheet(root, { characterId: "hero", actionId: "idle" }).stale, true);
  assert.equal(readCharacter(root, "hero").actions[0].registrationFrame, 2);

  // A bad override is refused at the store boundary.
  const bad = runStoreCli(
    ["set-registration", "--id", "hero", "--action", "idle", "--override-x", "5"],
    { repoRoot: repo, store: STORE_DEPS },
  );
  assert.equal(bad.ok, false, "override needs both x and y");
});

test("I1: re-packing the anchor onto a changed canvas re-stales every dependent action (readSheet)", () => {
  const { root } = makeRepo("ss-canvas-restale-");
  // idle is the anchor (96px canvas); walk normalizes onto it.
  packAction(root, { characterId: "hero", actionId: "idle", size: 96, frames: [1, 2, 3] });
  packAction(root, { characterId: "hero", actionId: "walk", size: 64, frames: [1, 2, 3] });
  assert.equal(
    readSheet(root, { characterId: "hero", actionId: "walk" }).stale,
    false,
    "walk fresh before",
  );

  // Re-pack the ANCHOR onto a DIFFERENT canvas: a new idle take at a different framing (64px) -> a 64px
  // shared canvas. Nothing touches walk's own files, but its shared-canvas input has moved.
  importFixtureTake(root, { characterId: "hero", actionId: "idle", count: 8, size: 64 });
  saveSelection(root, {
    characterId: "hero",
    actionId: "idle",
    takeId: "t-002",
    frames: [1, 2, 3],
    fps: 8,
    pingpong: false,
    ifMatchRev: rev(root),
    now: NOW,
  });
  approveClean(root, {
    characterId: "hero",
    actionId: "idle",
    takeId: "t-002",
    ifMatchRev: rev(root),
    now: NOW,
  });
  buildSheet(root, { characterId: "hero", actionId: "idle", ifMatchRev: rev(root), now: NOW });
  assert.notEqual(
    readCharacter(root, "hero").canvas.width,
    96,
    "the anchor's canvas actually moved",
  );

  // The dependent action now reads STALE (its baked canvas no longer matches the character's canvas).
  assert.equal(
    readSheet(root, { characterId: "hero", actionId: "walk" }).stale,
    true,
    "walk stale after re-pack",
  );
  // The re-packed anchor itself is fresh (rebuilt against the current canvas).
  assert.equal(readSheet(root, { characterId: "hero", actionId: "idle" }).stale, false);
});

test("I2: set-anchor is the overflow recovery — it re-anchors, re-stales, and the new anchor packs", () => {
  const { repo, root } = makeRepo("ss-canvas-setanchor-");
  packAction(root, { characterId: "hero", actionId: "idle", size: 96, frames: [1, 2, 3] });
  packAction(root, { characterId: "hero", actionId: "walk", size: 96, frames: [1, 2, 3] });
  assert.equal(readCharacter(root, "hero").registration.anchorAction, "idle");

  // Re-anchor to walk: the canonical canvas is cleared and every existing sheet reads stale.
  const out = runStoreCli(
    ["set-anchor", "--id", "hero", "--action", "walk", "--if-match", String(rev(root))],
    { repoRoot: repo, store: STORE_DEPS },
  );
  assert.equal(out.ok, true);
  assert.equal(out.anchorAction, "walk");
  const doc = readCharacter(root, "hero");
  assert.equal(doc.registration.anchorAction, "walk");
  assert.equal(doc.canvas.width, null, "the canonical canvas is cleared for re-derivation");
  assert.equal(
    readSheet(root, { characterId: "hero", actionId: "idle" }).stale,
    true,
    "idle stale after re-anchor",
  );
  assert.equal(
    readSheet(root, { characterId: "hero", actionId: "walk" }).stale,
    true,
    "walk stale after re-anchor",
  );

  // Rebuild the NEW anchor first (re-derives the canvas), then the other action packs onto it.
  buildSheet(root, { characterId: "hero", actionId: "walk", ifMatchRev: rev(root), now: NOW });
  buildSheet(root, { characterId: "hero", actionId: "idle", ifMatchRev: rev(root), now: NOW });
  const walk = readSheet(root, { characterId: "hero", actionId: "walk" });
  const idle = readSheet(root, { characterId: "hero", actionId: "idle" });
  assert.equal(walk.stale, false);
  assert.equal(idle.stale, false);
  assert.equal(walk.meta.registration.anchorAction, "walk");
  assert.equal(idle.meta.registration.anchorAction, "walk");
  assert.deepEqual(idle.meta.canvas, walk.meta.canvas, "both on the new anchor's shared canvas");
});
