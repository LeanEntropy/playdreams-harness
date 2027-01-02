// Fixtures for the per-checkout selection suites (plan 2026-11-18 §9.6, Task 13): a store with one
// character, working copies with a Godot game each, and the approve → matte → select → sheet chain
// run in a checkout. A plain module, NOT a *.test.mjs.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { stateFor } from "../sprite-studio-checkout-state.mjs";
import { exportGodot } from "../sprite-studio-export-godot.mjs";
import { approveClean } from "../sprite-studio-matte.mjs";
import { paths } from "../sprite-studio-paths.mjs";
import { recleanTake } from "../sprite-studio-reclean.mjs";
import { saveSelection } from "../sprite-studio-selection.mjs";
import { buildSheet } from "../sprite-studio-sheet.mjs";
import { readCharacter } from "../sprite-studio-store-core.mjs";
import { approveTake } from "../sprite-studio-takes.mjs";
import { importFixtureTake, makeRepo, NOW } from "./sprite-studio-take-fixture.mjs";
import { makeTempDir } from "./test-tmp.mjs";

export const A_ID = "w-aaaaaaaaaaaa";
export const B_ID = "w-bbbbbbbbbbbb";

/** A linked checkout outside the store, holding a Godot game. */
export function checkout(id) {
  const root = makeTempDir(`co-sel-${id.slice(2, 5)}-`);
  mkdirSync(join(root, "game"), { recursive: true });
  writeFileSync(join(root, "game", "project.godot"), "config_version=5\n");
  return { checkoutId: id, root, label: id };
}

/** A store whose actions each hold two takes with different pixels (main selects t-002). */
export function setup(prefix, actions = ["walk"]) {
  const { repo, root } = makeRepo(prefix);
  for (const actionId of actions) {
    importFixtureTake(root, { actionId, count: 7, size: 32 });
    importFixtureTake(root, { actionId, count: 7, size: 24 });
  }
  return { repo, root };
}

export const ifMatch = (root, actionId, target) =>
  stateFor(readCharacter(root, "hero"), actionId, target?.checkoutId, root).ifMatch;

/** approve → matte → selection → sheet in `target`; each step reads its own If-Match. */
export function steps(root, target, actionId, takeId, frames) {
  const ids = { characterId: "hero", actionId, takeId };
  const at = () => ({ ifMatchRev: ifMatch(root, actionId, target), now: NOW, target });
  return [
    () => approveTake(root, "hero", actionId, takeId, at()),
    () => approveClean(root, { ...ids, ...at() }),
    () => saveSelection(root, { ...ids, frames, fps: 8, pingpong: false, ...at() }),
    () => buildSheet(root, { characterId: "hero", actionId, ...at() }),
  ];
}

export const exportInto = (root, target, actionId = "walk") =>
  exportGodot(root, {
    characterId: "hero",
    actionId,
    gameRoot: join(target.root, "game"),
    ifMatchRev: ifMatch(root, actionId, target),
    now: NOW,
    writeTarget: target,
  });

export const exported = (target, leaf) => join(target.root, "game", "art", "sprites", "hero", leaf);

export const mainBytes = (root) => [
  readFileSync(paths(root).spriteSet("hero"), "utf8"),
  existsSync(paths(root).selectionFile("hero", "walk")),
];

/** Every file under `dir` (locks skipped) as relative path -> base64 bytes. */
export const tree = (dir) => {
  const out = {};
  const walk = (d) => {
    if (!existsSync(d)) return;
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (!e.name.endsWith(".lock"))
        out[relative(dir, p)] = readFileSync(p).toString("base64");
    }
  };
  walk(dir);
  return out;
};
export const storeTree = (root) => {
  const all = tree(root);
  for (const k of Object.keys(all)) if (k.startsWith("tmp")) delete all[k];
  return all;
};
export const ids = { characterId: "hero", actionId: "walk" };
export const reclean = (root, target, extra = {}) =>
  recleanTake(root, {
    ...ids,
    takeId: "t-001",
    key: { r: 255, g: 0, b: 255, tolerance: 30 },
    maxdim: 16,
    ifMatchRev: ifMatch(root, "walk", target),
    now: NOW,
    target,
    ...extra,
  });
