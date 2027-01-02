// Per-checkout selection state (plan 2026-11-18 §9.6, Task 13): main and single-directory mode
// keep today's fields and files byte for byte.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { resolveWriteTarget } from "./art-write-root.mjs";
import { A_ID, checkout, setup, steps } from "./lib/checkout-selection-fixture.mjs";
import { NOW } from "./lib/sprite-studio-take-fixture.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { exportGodot } from "./sprite-studio-export-godot.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";

const storeFiles = (root) => {
  const out = {};
  const walk = (dir, rel) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (["tmp", "ledger", "takes"].includes(e.name)) continue;
      if (e.isDirectory()) walk(join(dir, e.name), r);
      else if (!e.name.endsWith(".lock"))
        out[r] = readFileSync(join(dir, e.name)).toString("base64");
    }
  };
  walk(root, "");
  return out;
};

test("main and single-directory mode read and write today's fields and files byte for byte", () => {
  const run = (target) => {
    const { root } = setup("co-sel-bytes-");
    const g = checkout(A_ID).root; // a game dir to export into
    for (const s of steps(root, target, "walk", "t-001", [1, 2, 3])) s();
    exportGodot(root, {
      characterId: "hero",
      actionId: "walk",
      gameRoot: join(g, "game"),
      ifMatchRev: readCharacter(root, "hero").rev,
      now: NOW,
      ...(target ? { writeTarget: { ...target, root: g } } : {}),
    });
    return {
      files: storeFiles(root),
      sheet: readFileSync(join(g, "game", "art", "sprites", "hero", "walk.png")),
    };
  };
  const legacy = run(undefined);
  const single = resolveWriteTarget(makeTempDir("co-sel-single-"), {});
  assert.equal(single.checkoutId, "w-main");
  for (const target of [{ checkoutId: "w-main", root: makeTempDir("co-sel-main-") }, single]) {
    const got = run(target);
    assert.deepEqual(Object.keys(got.files).sort(), Object.keys(legacy.files).sort());
    assert.deepEqual(got.files, legacy.files);
    assert.deepEqual(got.sheet, legacy.sheet);
  }
  assert.equal(
    Object.keys(legacy.files).some((k) => k.includes("checkouts")),
    false,
  );
});
