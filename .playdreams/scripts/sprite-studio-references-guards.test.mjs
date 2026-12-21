// The binding module's REFUSALS and its degradation paths: what it will not accept, what it leaves
// behind when it refuses, and which distinct facts it keeps distinct when a read goes wrong. The
// binding's semantics live in sprite-studio-references.test.mjs; both share one fixture.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { NOW, bindingStore as store } from "./lib/sprite-studio-binding-fixture.mjs";
import { mutateImages } from "./sprite-studio-collection-core.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import {
  bindReference,
  listBindings,
  setPrimaryReference,
  unbindImage,
} from "./sprite-studio-references.mjs";
import { createCharacter, readCharacter, readLibrary } from "./sprite-studio-store-core.mjs";

test("a binding must name an image that EXISTS and is not on its way out", () => {
  const { root, ids } = store("ss-bind-missing-");
  assert.throws(
    () => bindReference(root, "goblin", { imageId: "i-999", now: NOW }),
    (e) => e.code === "NOT_FOUND",
  );
  bindReference(root, "goblin", { imageId: ids[0], now: NOW });
  assert.throws(
    () => bindReference(root, "goblin", { imageId: ids[0], now: NOW }),
    (e) => e.code === "ID_TAKEN",
  );
  assert.throws(
    () => setPrimaryReference(root, "goblin", { imageId: ids[1], now: NOW }),
    (e) => e.code === "NOT_FOUND",
  );
});

// ABSENT vs MALFORMED are two facts. A non-canonical id is a caller bug (BAD_ID); a canonical id
// with no record is a missing image (NOT_FOUND). Collapsing them sends a caller looking for a
// record that was never addressable in the first place.
test("a MALFORMED image id is BAD_ID, never NOT_FOUND", () => {
  const { root } = store("ss-bind-badid-");
  for (const bad of ["i-0012", "i-000", "r-001", "", null])
    assert.throws(
      () => bindReference(root, "goblin", { imageId: bad, now: NOW }),
      (e) => e.code === "BAD_ID",
      `${JSON.stringify(bad)} must be BAD_ID`,
    );
});

// A record mid-delete is DELIBERATELY reported as NOT_FOUND (assertBindable's documented merge):
// to a caller trying to attach to it, it is already gone. The merge is named, not accidental.
test("an image mid-delete cannot be bound", () => {
  const { root, ids } = store("ss-bind-deleting-");
  bindReference(root, "goblin", { imageId: ids[0], now: NOW });
  mutateImages(root, (draft) => {
    for (const r of draft.images) r.deleting = true;
  });
  assert.throws(
    () => bindReference(root, "goblin", { imageId: ids[1], now: NOW }),
    (e) => e.code === "NOT_FOUND",
  );
  // An ALREADY-bound image stays repointable: the cascade unbinds it, this does not have to.
  const out = setPrimaryReference(root, "goblin", { imageId: ids[0], now: NOW });
  assert.deepEqual(out.invalidated, []);
});

test("every mutation honours ifMatchRev", () => {
  const { root, ids } = store("ss-bind-rev-");
  const first = bindReference(root, "goblin", { imageId: ids[0], now: NOW });
  for (const call of [
    () => bindReference(root, "goblin", { imageId: ids[1], ifMatchRev: 1, now: NOW }),
    () => setPrimaryReference(root, "goblin", { imageId: ids[0], ifMatchRev: 1, now: NOW }),
    () => unbindImage(root, "goblin", { imageId: ids[0], ifMatchRev: 1, now: NOW }),
  ])
    assert.throws(call, (e) => e.code === "REVISION_CONFLICT");
  assert.equal(
    bindReference(root, "goblin", { imageId: ids[1], ifMatchRev: first.rev, now: NOW }).rev,
    first.rev + 1,
  );
});

// The store's own label cap, not only the wire's. An in-process caller that is not the HTTP
// boundary must not be able to write an unbounded — or non-string — value into a sprite set.
test("the label is capped and must be a string", () => {
  const { root, ids } = store("ss-bind-label-");
  for (const bad of ["x".repeat(121), 7, { toString: () => "x" }, null])
    assert.throws(
      () => bindReference(root, "goblin", { imageId: ids[0], label: bad, now: NOW }),
      (e) => e.code === "BAD_FIELD",
      `${JSON.stringify(bad)} must be BAD_FIELD`,
    );
  assert.equal(
    bindReference(root, "goblin", { imageId: ids[0], label: "x".repeat(120), now: NOW }).binding
      .label.length,
    120,
  );
});

test("a refused bind leaves NOTHING behind — no binding, no pointer move", () => {
  const { root } = store("ss-bind-clean-");
  const before = readCharacter(root, "goblin");
  assert.throws(() => bindReference(root, "goblin", { imageId: "i-999", now: NOW }));
  const after = readCharacter(root, "goblin");
  assert.equal(after.rev, before.rev);
  assert.deepEqual(after.identity.references, []);
  assert.equal(after.identity.referenceImageId, null);
});

test("listBindings JOINS to the collection and survives a record that is not there", () => {
  const { root, ids } = store("ss-bind-list-");
  bindReference(root, "goblin", { imageId: ids[0], label: "front", now: NOW });
  const out = listBindings(root, "goblin");
  assert.equal(out.referenceImageId, ids[0]);
  assert.equal(out.references[0].label, "front");
  assert.equal(out.references[0].boundAt, NOW());
  assert.equal(out.references[0].image.file, `images/${ids[0]}-goblin-scout.png`);
  const broken = listBindings(root, "goblin", {
    read: () => {
      throw new StoreError("NOT_FOUND", "gone");
    },
  });
  // BOUND-TO-A-MISSING-IMAGE, which is not UNBOUND: the binding is still listed and the pointer
  // still names it. Only the joined record is null.
  assert.equal(broken.references[0].image, null);
  assert.equal(broken.references[0].imageId, ids[0]);
  assert.equal(broken.referenceImageId, ids[0]);
});

// The collapse this join must NOT make: an UNREADABLE collection is not a collection of missing
// images. Swallowing it would paint every tile as "deleted" and hide a torn index behind a UI
// that looks merely empty — the exact fault Task 32 shipped three fixes for.
test("listBindings does NOT launder an unreadable collection into missing images", () => {
  const { root, ids } = store("ss-bind-unreadable-");
  bindReference(root, "goblin", { imageId: ids[0], now: NOW });
  assert.throws(
    () =>
      listBindings(root, "goblin", {
        read: () => {
          throw new StoreError("BAD_FIELD", "images.json is not parseable JSON");
        },
      }),
    (e) => e.code === "BAD_FIELD",
  );
  assert.throws(
    () =>
      listBindings(root, "goblin", {
        read: () => {
          throw Object.assign(new Error("permission denied"), { code: "EACCES" });
        },
      }),
    (e) => e.code === "EACCES",
  );
});

test("listBindings refuses an unknown character rather than returning an empty list", () => {
  const { root } = store("ss-bind-list-missing-");
  assert.throws(
    () => listBindings(root, "orc"),
    (e) => e.code === "NOT_FOUND",
  );
});

// The generation counter LEFT with the bytes. A binding is repeatable — bind, unbind, re-bind the
// same image on the same subject — so a counter incremented here would count UI clicks, not
// images. Nothing reads the field; this pins that nothing writes it either.
test("binding never inflates a generation counter, however many times it is repeated", () => {
  const { root, ids } = store("ss-bind-totals-");
  bindReference(root, "goblin", { imageId: ids[0], now: NOW });
  unbindImage(root, "goblin", { imageId: ids[0], now: NOW });
  bindReference(root, "goblin", { imageId: ids[0], now: NOW });
  bindReference(root, "goblin", { imageId: ids[1], now: NOW });
  assert.deepEqual(readCharacter(root, "goblin").totals, {
    generations: 0,
    imageGenerations: 0,
    chargedUsd: 0,
    reservedUsd: 0,
    unknownUsd: 0,
  });
});

// ONE unreadable subject is not an unusable STORE. readCharacter asserts the version and
// rebuildIndex runs over every subject inside every mutation, so without a degrading index a
// single bad document would block every binding on every OTHER subject.
test("an UNREADABLE subject does not make a healthy one unbindable", () => {
  const { root, ids } = store("ss-bind-sickneighbour-");
  createCharacter(root, { id: "orc", displayName: "Orc", kind: "character" }, { now: NOW });
  const file = paths(root).spriteSet("orc");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), version: 2 }));
  // The healthy subject keeps working, end to end.
  const out = bindReference(root, "goblin", { imageId: ids[0], now: NOW });
  assert.equal(out.referenceImageId, ids[0]);
  assert.equal(listBindings(root, "goblin").references.length, 1);
  // The sick one still reports its own fault, to whoever asks for IT.
  assert.throws(
    () => readCharacter(root, "orc"),
    (e) => e.code === "BAD_FIELD",
  );
});

// A CORRUPT subject is listed as unreadable, never as absent. readCharacter's JSON read turns an
// unparseable (or unopenable) file into "no document", so a naive index row would carry NOT_FOUND
// and "no character ... in this library" for a subject the library is listing on that very row.
test("a corrupt subject's library row says unreadable, not does-not-exist", () => {
  const { root, ids } = store("ss-bind-corrupt-");
  createCharacter(root, { id: "orc", displayName: "Orc", kind: "character" }, { now: NOW });
  writeFileSync(paths(root).spriteSet("orc"), "{ not json");
  bindReference(root, "goblin", { imageId: ids[0], now: NOW });
  const byId = Object.fromEntries(readLibrary(root).entries.map((e) => [e.id, e]));
  assert.equal(byId.goblin.unreadable, undefined);
  assert.equal(byId.orc.unreadable, true);
  assert.notEqual(byId.orc.reason, "NOT_FOUND");
  assert.equal(byId.orc.reason, "UNREADABLE_FILE");
  assert.doesNotMatch(byId.orc.message, /no character/);
  assert.match(byId.orc.message, /exists but could not be read/);
});

// "nothing changed" and "something changed" must stay distinct at the ONE value a concurrent
// client compares with ifMatchRev. A re-run delete cascade re-unbinds what it already finished.
test("a no-op unbind does not move the revision", () => {
  const { root, ids } = store("ss-bind-norev-");
  const bound = bindReference(root, "goblin", { imageId: ids[0], now: NOW });
  const gone = unbindImage(root, "goblin", { imageId: ids[0], now: NOW });
  assert.equal(gone.rev, bound.rev + 1, "a real unbind DOES move it");
  const again = unbindImage(root, "goblin", { imageId: ids[0], now: NOW });
  assert.equal(again.removed, false);
  assert.equal(again.rev, gone.rev, "the no-op must leave the revision alone");
  assert.equal(readCharacter(root, "goblin").rev, gone.rev);
  // And it stays honest about the pointer it did not move.
  assert.equal(again.referenceImageId, null);
});

test("makePrimary must be a boolean, not merely truthy", () => {
  const { root, ids } = store("ss-bind-makeprimary-type-");
  bindReference(root, "goblin", { imageId: ids[0], now: NOW });
  for (const bad of ["no", "false", 0, 1, null])
    assert.throws(
      () => bindReference(root, "goblin", { imageId: ids[1], makePrimary: bad, now: NOW }),
      (e) => e.code === "BAD_FIELD",
      `${JSON.stringify(bad)} must be BAD_FIELD`,
    );
  assert.equal(readCharacter(root, "goblin").identity.referenceImageId, ids[0]);
});
