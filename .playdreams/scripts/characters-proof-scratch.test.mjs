// The engine proofs' publish helper mints a synthetic approval id, so it must never write into a
// real game (Sol review 2026-12-20 S1): it refuses any destination outside the project tmp root
// (where the proofs make their scratch), before it reads or writes anything.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { publishForProof } from "./characters-godot-proof-publish.mjs";
import { HARNESS_ROOT } from "./paths.mjs";

const refused = /scratch/;

test("a destination inside a game dir is refused and nothing is created", async () => {
  // A fake game dir beside the checkout: never created, so the test writes nothing either way.
  const game = join(HARNESS_ROOT, `fake-game-${randomBytes(6).toString("hex")}`);
  const exportRoot = join(game, "characters");
  await assert.rejects(
    publishForProof({ repoRoot: HARNESS_ROOT, characterId: "fox", projectRoot: game, exportRoot }),
    refused,
  );
  assert.equal(existsSync(game), false);
});

test("the checkout itself is not scratch", async () => {
  const exportRoot = join(HARNESS_ROOT, `proof-out-${randomBytes(6).toString("hex")}`);
  await assert.rejects(
    publishForProof({
      repoRoot: HARNESS_ROOT,
      characterId: "fox",
      projectRoot: HARNESS_ROOT,
      exportRoot,
    }),
    refused,
  );
  assert.equal(existsSync(exportRoot), false);
});
