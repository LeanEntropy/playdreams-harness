import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  addAction,
  listActions,
  PRESETS,
  setActionRegistration,
  setAnchorAction,
} from "./sprite-studio-actions.mjs";
import { paths, STORE_REL } from "./sprite-studio-paths.mjs";
import {
  createCharacter,
  initStore,
  mutateCharacter,
  readCharacter,
} from "./sprite-studio-store-core.mjs";

const NOW = () => "2026-09-09T10:00:00.000Z";

function store(prefix, kind = "character") {
  const repo = makeTempDir(prefix);
  const root = join(repo, STORE_REL);
  mkdirSync(root, { recursive: true });
  initStore(root, { exec: () => ({ status: 0 }) });
  createCharacter(root, { id: "goblin", displayName: "Goblin", kind }, { now: NOW });
  return root;
}

test("preset lists differ by kind, as the UI renders them", () => {
  assert.deepEqual(PRESETS.character, ["idle", "walk", "run", "attack", "jump", "hurt", "death"]);
  assert.deepEqual(PRESETS.effect, ["loop", "burst", "impact", "trail"]);
  assert.deepEqual(PRESETS.prop, ["idle", "hit", "break"]);
});

test("addAction appends an empty action and creates its takes directory", () => {
  const root = store("ss-act-add-");
  const { rev, action } = addAction(root, "goblin", {
    actionId: "idle",
    label: "Idle",
    preset: "idle",
    kind: "loop",
    now: NOW,
  });
  assert.equal(rev, 2);
  assert.deepEqual(action.takes, []);
  assert.equal(action.selectedTake, null);
  assert.deepEqual(action.artifacts, {});
  assert.equal(action.costUsd, 0);
  assert.equal(action.registrationOverride, null);
  assert.equal(action.registrationFrame, null);
  assert.ok(existsSync(join(paths(root).actionDir("goblin", "idle"), "takes")));
  assert.equal(readCharacter(root, "goblin").actions.length, 1);
});

test("a duplicate or malformed action id is refused", () => {
  const root = store("ss-act-dup-");
  addAction(root, "goblin", {
    actionId: "idle",
    label: "Idle",
    preset: "idle",
    kind: "loop",
    now: NOW,
  });
  assert.throws(
    () =>
      addAction(root, "goblin", {
        actionId: "idle",
        label: "Idle",
        preset: "idle",
        kind: "loop",
        now: NOW,
      }),
    (e) => e.code === "ID_TAKEN",
  );
  assert.throws(
    () =>
      addAction(root, "goblin", {
        actionId: "Idle",
        label: "x",
        preset: "idle",
        kind: "loop",
        now: NOW,
      }),
    (e) => e.code === "BAD_ID",
  );
  assert.throws(
    () =>
      addAction(root, "goblin", {
        actionId: "spin",
        label: "x",
        preset: "idle",
        kind: "cycle",
        now: NOW,
      }),
    (e) => e.code === "BAD_FIELD",
  );
});

test("listActions reports the computed stage, never a stored status", () => {
  const root = store("ss-act-list-");
  addAction(root, "goblin", {
    actionId: "idle",
    label: "Idle",
    preset: "idle",
    kind: "loop",
    now: NOW,
  });
  const rows = listActions(root, "goblin");
  assert.deepEqual(rows, [
    {
      id: "idle",
      label: "Idle",
      preset: "idle",
      kind: "loop",
      takeCount: 0,
      stage: "draft",
      costUsd: 0,
    },
  ]);
  assert.equal(
    "status" in readCharacter(root, "goblin").actions[0],
    false,
    "no status field exists",
  );
});

test("a non-string preset is rejected", () => {
  const root = store("ss-act-preset-type-");
  assert.throws(
    () =>
      addAction(root, "goblin", {
        actionId: "idle",
        label: "Idle",
        preset: 42,
        kind: "loop",
        now: NOW,
      }),
    (e) => e.code === "BAD_FIELD",
  );
});

test("a preset absent from PRESETS[kind] is rejected", () => {
  const root = store("ss-act-preset-enum-");
  assert.throws(
    () =>
      addAction(root, "goblin", {
        actionId: "spin",
        label: "Spin",
        preset: "nonsense",
        kind: "loop",
        now: NOW,
      }),
    (e) => e.code === "BAD_FIELD",
  );
});

test("a valid preset for the character's kind is accepted", () => {
  const root = store("ss-act-preset-valid-");
  const { action } = addAction(root, "goblin", {
    actionId: "walk-cycle",
    label: "Walk",
    preset: "walk",
    kind: "loop",
    now: NOW,
  });
  assert.equal(action.preset, "walk");
});

test("an omitted preset falls back to actionId, bypassing PRESETS membership", () => {
  // "fireball" is deliberately absent from PRESETS.character: the fallback lets a caller
  // author a custom, non-preset action. Forcing the fallback through the same membership
  // check would make it impossible to ever add an action outside the canned preset list.
  const root = store("ss-act-preset-fallback-");
  const { action } = addAction(root, "goblin", {
    actionId: "fireball",
    label: "Fireball",
    kind: "one-shot",
    now: NOW,
  });
  assert.equal(action.preset, "fireball");
});

test("set-registration and set-anchor require If-Match, and honour it like every other mutator", () => {
  const root = store("ss-act-ifmatch-");
  const { rev } = addAction(root, "goblin", {
    actionId: "idle",
    label: "Idle",
    kind: "loop",
    now: NOW,
  });
  const reg = (ifMatchRev) =>
    setActionRegistration(root, "goblin", {
      actionId: "idle",
      registrationFrame: 3,
      ifMatchRev,
      now: NOW,
    });
  const anchor = (ifMatchRev) =>
    setAnchorAction(root, "goblin", { anchorAction: "idle", ifMatchRev, now: NOW });

  // No ifMatchRev -> BAD_FIELD (the shared guard); a stale rev -> REVISION_CONFLICT; correct rev bumps.
  assert.throws(
    () => reg(undefined),
    (e) => e.code === "BAD_FIELD",
    "set-registration with no If-Match",
  );
  assert.throws(
    () => anchor(undefined),
    (e) => e.code === "BAD_FIELD",
    "set-anchor with no If-Match",
  );
  assert.throws(
    () => reg(rev - 1),
    (e) => e.code === "REVISION_CONFLICT",
    "set-registration with a stale If-Match",
  );
  const r1 = reg(rev);
  assert.equal(r1.rev, rev + 1);
  assert.equal(r1.registrationFrame, 3);
  const r2 = anchor(r1.rev);
  assert.equal(r2.rev, r1.rev + 1);
  assert.equal(r2.anchorAction, "idle");
});

test("the seam: takes/selectedTake/artifacts progress through stageOf, and a broken link caps the stage", () => {
  const root = store("ss-act-seam-");
  addAction(root, "goblin", {
    actionId: "idle",
    label: "Idle",
    preset: "idle",
    kind: "loop",
    now: NOW,
  });
  const stageNow = () => listActions(root, "goblin")[0].stage;

  mutateCharacter(
    root,
    "goblin",
    (draft) => {
      draft.actions
        .find((a) => a.id === "idle")
        .takes.push({ takeId: "t1", clipSha: "clip-sha-1" });
    },
    { now: NOW },
  );
  assert.equal(stageNow(), "takes");
  assert.equal(listActions(root, "goblin")[0].takeCount, 1);

  mutateCharacter(
    root,
    "goblin",
    (draft) => {
      draft.actions.find((a) => a.id === "idle").selectedTake = "t1";
    },
    { now: NOW },
  );
  assert.equal(
    stageNow(),
    "takes",
    "selecting a take with no matching clean artifact must not advance the stage",
  );

  mutateCharacter(
    root,
    "goblin",
    (draft) => {
      // Wrong takeId: a clean artifact exists but does not link to the selected take.
      draft.actions.find((a) => a.id === "idle").artifacts.clean = {
        takeId: "wrong-take",
        recipeHash: "deadbeef",
      };
    },
    { now: NOW },
  );
  assert.equal(
    stageNow(),
    "takes",
    "a clean artifact for a different take must not advance the stage",
  );

  mutateCharacter(
    root,
    "goblin",
    (draft) => {
      draft.actions.find((a) => a.id === "idle").artifacts.clean = {
        takeId: "t1",
        recipeHash: "deadbeef",
      };
    },
    { now: NOW },
  );
  assert.equal(
    stageNow(),
    "extracted",
    "a clean artifact linked to the selected take advances the stage",
  );
});
