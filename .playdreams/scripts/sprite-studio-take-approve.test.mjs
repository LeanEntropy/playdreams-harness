// M3 Task 11 — take approval at the STORE layer, and its heart: the staleness chain. Approving a
// different take must restale the selection, the matte verdict and the sheet (by clean hash) and the
// shared export gate must then REFUSE; re-approving the ORIGINAL take must restore all of them to
// CURRENT and the export must pass — because staleness is by hash, not a one-way flag. It reuses the
// existing selection -> matte -> sheet -> export chain rather than inventing one.
import assert from "node:assert/strict";
import { test } from "node:test";
import { importFixtureTake, makeRepo, NOW } from "./lib/sprite-studio-take-fixture.mjs";
import { currentSheets } from "./sprite-studio-export-shared.mjs";
import { approveClean, matteReviewOf } from "./sprite-studio-matte.mjs";
import { readSelection, saveSelection } from "./sprite-studio-selection.mjs";
import { buildSheet, readSheet } from "./sprite-studio-sheet.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";
import { approveTake, findAction } from "./sprite-studio-takes.mjs";

const IDS = { characterId: "hero", actionId: "walk" };
const rev = (root) => readCharacter(root, "hero").rev;
const doc = (root) => readCharacter(root, "hero");
const action = (root) => findAction(doc(root), "walk");

// Two takes of the SAME action with DIFFERENT frame counts -> different clean hashes. import auto-selects
// the latest, so t-002 ends selected; a test that wants t-001 approves it first.
function twoTakes(prefix) {
  const { root } = makeRepo(prefix);
  importFixtureTake(root, { characterId: "hero", actionId: "walk", count: 8, size: 96 }); // t-001
  importFixtureTake(root, { characterId: "hero", actionId: "walk", count: 6, size: 96 }); // t-002 (selected)
  return root;
}

// Build the whole downstream chain on `takeId`: select it, save a selection, approve the matte, build
// the sheet. After this the export gate passes for that take.
function buildChainOn(root, takeId, frames = [5, 2, 2, 7]) {
  approveTake(root, IDS.characterId, IDS.actionId, takeId, { ifMatchRev: rev(root), now: NOW });
  saveSelection(root, {
    ...IDS,
    takeId,
    frames,
    fps: 8,
    pingpong: false,
    ifMatchRev: rev(root),
    now: NOW,
  });
  approveClean(root, { ...IDS, takeId, ifMatchRev: rev(root), now: NOW });
  buildSheet(root, { ...IDS, options: {}, ifMatchRev: rev(root), now: NOW });
}

const exportOk = (root) => currentSheets(root, "hero", "walk", doc(root));

test("approveTake selects the take from its OWN persisted clean hash, and needs If-Match", () => {
  const root = twoTakes("ss-approve-select-");
  // t-002 is selected after import; approve t-001 back.
  const before = action(root).artifacts.clean.recipeHash; // t-002's hash
  const out = approveTake(root, "hero", "walk", "t-001", { ifMatchRev: rev(root), now: NOW });
  assert.equal(action(root).selectedTake, "t-001");
  assert.equal(out.clean.takeId, "t-001");
  // The clean hash it wrote is t-001's own, NOT t-002's — approval read the take record, it did not guess.
  assert.notEqual(out.clean.recipeHash, before);
  assert.equal(out.clean.frameCount, 8);
});

test("approveTake refuses a missing If-Match, a stale rev, an unknown take and a bad take id", () => {
  const root = twoTakes("ss-approve-refuse-");
  assert.throws(
    () => approveTake(root, "hero", "walk", "t-001", { now: NOW }),
    (e) => e.code === "BAD_FIELD",
  );
  assert.throws(
    () => approveTake(root, "hero", "walk", "t-001", { ifMatchRev: rev(root) - 1, now: NOW }),
    (e) => e.code === "REVISION_CONFLICT",
  );
  assert.throws(
    () => approveTake(root, "hero", "walk", "t-009", { ifMatchRev: rev(root), now: NOW }),
    (e) => e.code === "NOT_FOUND",
  );
  assert.throws(
    () => approveTake(root, "hero", "walk", "t-1", { ifMatchRev: rev(root), now: NOW }),
    (e) => e.code === "BAD_ID",
  );
});

test("approving a DIFFERENT take restales selection + matte + sheet and the export REFUSES", () => {
  const root = twoTakes("ss-approve-stale-");
  buildChainOn(root, "t-001");
  // Baseline: everything current for t-001, the export gate passes.
  assert.equal(readSelection(root, { ...IDS }).stale, false);
  assert.ok(matteReviewOf(action(root)));
  assert.equal(readSheet(root, { ...IDS }).stale, false);
  assert.equal(exportOk(root).length, 1);

  // Approve the OTHER take. Its clean hash differs, so every downstream dependency goes stale by hash.
  approveTake(root, "hero", "walk", "t-002", { ifMatchRev: rev(root), now: NOW });
  assert.equal(action(root).selectedTake, "t-002");
  assert.equal(readSelection(root, { ...IDS }).stale, true, "selection stale");
  assert.equal(matteReviewOf(action(root)), null, "matte verdict void");
  assert.equal(readSheet(root, { ...IDS }).stale, true, "sheet stale");
  assert.throws(exportOk.bind(null, root), (e) => e.code === "STALE_DEPENDENCY", "export refuses");
});

test("re-approving the ORIGINAL take restores selection + matte + sheet to CURRENT and the export PASSES", () => {
  const root = twoTakes("ss-approve-restore-");
  buildChainOn(root, "t-001");
  approveTake(root, "hero", "walk", "t-002", { ifMatchRev: rev(root), now: NOW }); // stale everything
  assert.throws(exportOk.bind(null, root), (e) => e.code === "STALE_DEPENDENCY");

  // Re-approve t-001: the clean hash returns to the exact value the chain was built against, so the
  // by-hash staleness clears — no rebuild of the selection, matte or sheet is needed.
  approveTake(root, "hero", "walk", "t-001", { ifMatchRev: rev(root), now: NOW });
  assert.equal(action(root).selectedTake, "t-001");
  assert.equal(readSelection(root, { ...IDS }).stale, false, "selection current again");
  assert.ok(matteReviewOf(action(root)), "matte verdict valid again");
  assert.equal(readSheet(root, { ...IDS }).stale, false, "sheet current again");
  assert.equal(exportOk(root).length, 1, "export passes again");
});
