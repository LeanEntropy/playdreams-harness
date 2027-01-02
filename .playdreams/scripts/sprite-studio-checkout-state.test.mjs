// stateFor / viewFor / mutateFor / checkoutOf (plan 2026-11-18 §9.6, Task 13), on a bare store.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { importFixtureTake, makeRepo, NOW } from "./lib/sprite-studio-take-fixture.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  checkoutOf,
  isLinked,
  mutateFor,
  revFor,
  sheetFiles,
  stateFile,
  stateFor,
  viewFor,
} from "./sprite-studio-checkout-state.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";

const A = "w-aaaaaaaaaaaa";

function store() {
  const { repo, root } = makeRepo("co-state-");
  importFixtureTake(root, { count: 4, size: 32 });
  return { repo, root, doc: readCharacter(root, "hero") };
}

test("checkout ids: main and none are today's state; anything malformed is refused", () => {
  assert.equal(isLinked(undefined), false);
  assert.equal(isLinked(null), false);
  assert.equal(isLinked("w-main"), false);
  assert.equal(isLinked(A), true);
  for (const bad of ["w-A", "main", "w-aaaaaaaaaaa", "../x", 7])
    assert.throws(
      () => isLinked(bad),
      (e) => e.code === "BAD_ID",
    );
});

test("checkoutOf: a store inside the target's own checkout keeps today's fields", () => {
  const { repo, root } = store();
  assert.equal(checkoutOf(root, null), null);
  assert.equal(checkoutOf(root, { checkoutId: "w-main", root: repo }), null);
  assert.equal(checkoutOf(root, { checkoutId: A, root: repo }), null, "its own store");
  assert.equal(checkoutOf(root, { checkoutId: A, root: makeTempDir("co-elsewhere-") }), A);
});

test("stateFor main is the action's fields, selection.json and the document's rev", () => {
  const { root, doc } = store();
  const st = stateFor(doc, "walk", null, root);
  assert.equal(st.selectedTake, "t-001");
  assert.deepEqual(st.artifacts, doc.actions[0].artifacts);
  assert.equal(st.selection, null);
  assert.equal(st.ifMatch, doc.rev);
  assert.equal(viewFor(root, doc, "w-main"), doc, "main is never copied");
  assert.deepEqual(stateFor(doc, "walk", A, root), st, "no state file reads main's");
});

test("a linked state file is read as that checkout's state; a corrupt one is refused", () => {
  const { root, doc } = store();
  const file = stateFile(root, "hero", "walk", A);
  mkdirSync(join(file, ".."), { recursive: true });
  const sel = { version: 1, takeId: "t-001" };
  writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      rev: 41,
      selectedTake: null,
      artifacts: { x: 1 },
      selection: sel,
    }),
  );
  assert.deepEqual(stateFor(doc, "walk", A, root), {
    selectedTake: null,
    artifacts: { x: 1 },
    selection: sel,
    ifMatch: 41,
  });
  const view = viewFor(root, doc, A);
  assert.deepEqual(view.actions[0].artifacts, { x: 1 });
  assert.equal(revFor(view, "walk"), 41);
  assert.equal(revFor(doc, "walk"), doc.rev);
  assert.deepEqual(stateFor(view, "walk", A, root).selection, sel);
  writeFileSync(file, "{not json");
  assert.throws(
    () => stateFor(doc, "walk", A, root),
    (e) => e.code === "BAD_STATE",
  );
  writeFileSync(file, JSON.stringify({ version: 2, rev: 1, artifacts: {} }));
  assert.throws(
    () => viewFor(root, doc, A),
    (e) => e.code === "BAD_STATE",
  );
});

test("mutateFor on a linked checkout writes its state file and never the document", () => {
  const { root, doc } = store();
  const before = readFileSync(paths(root).spriteSet("hero"), "utf8");
  const out = mutateFor(
    root,
    "hero",
    "walk",
    A,
    (d) => {
      d.actions[0].selectedTake = null;
      return "done";
    },
    { ifMatchRev: doc.rev, now: NOW },
  );
  assert.equal(out.result, "done");
  assert.equal(out.rev, doc.rev + 1);
  assert.equal(readFileSync(paths(root).spriteSet("hero"), "utf8"), before);
  const file = JSON.parse(readFileSync(stateFile(root, "hero", "walk", A), "utf8"));
  assert.deepEqual([file.checkoutId, file.rev, file.selectedTake], [A, doc.rev + 1, null]);
  assert.ok(existsSync(join(paths(root).characterDir("hero"), "checkouts", `${A}.json`)));
  assert.throws(
    () => mutateFor(root, "hero", "walk", A, () => null, { ifMatchRev: doc.rev, now: NOW }),
    (e) => e.code === "REVISION_CONFLICT" && e.currentRev === doc.rev + 1,
  );
  assert.equal(stateFor(readCharacter(root, "hero"), "walk", null, root).selectedTake, "t-001");
});

test("sheet files: main's are today's paths, a linked checkout's are its own", () => {
  const { root } = store();
  const p = paths(root);
  assert.deepEqual(sheetFiles(root, "hero", "walk", null), {
    image: p.sheetImage("hero", "walk"),
    meta: p.sheetMeta("hero", "walk"),
  });
  const mine = sheetFiles(root, "hero", "walk", A);
  assert.ok(mine.image.endsWith(join("walk", "checkouts", A, "walk.png")));
  assert.ok(mine.meta.endsWith(join("walk", "checkouts", A, "walk.neutral.json")));
});
