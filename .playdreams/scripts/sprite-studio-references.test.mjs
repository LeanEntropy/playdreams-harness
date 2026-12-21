// A subject's reference is a BINDING on an image id. THIS suite owns the binding's semantics:
// what the pointer does, and what moving it invalidates. The guards, the validation and the
// degradation paths live in sprite-studio-references-guards.test.mjs — the two suites split at
// "what it does" vs "what it refuses", and share one fixture.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ALL, NOW, bindingStore as store } from "./lib/sprite-studio-binding-fixture.mjs";
import { bindReference, setPrimaryReference, unbindImage } from "./sprite-studio-references.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";

test("the FIRST binding becomes the primary and invalidates NOTHING", () => {
  const { root, ids } = store("ss-bind-first-");
  const out = bindReference(root, "goblin", { imageId: ids[0], now: NOW });
  assert.equal(out.referenceImageId, ids[0]);
  assert.deepEqual(out.invalidated, []);
  assert.deepEqual(out.binding, { imageId: ids[0], boundAt: NOW(), label: "" });
  const doc = readCharacter(root, "goblin");
  assert.equal(doc.identity.referenceImageId, ids[0]);
  assert.equal(doc.render.palette.refImageId, ids[0]);
  assert.equal(doc.registration.anchorRefImageId, ids[0]);
});

test("a NON-primary binding leaves the pointer alone and invalidates nothing", () => {
  const { root, ids } = store("ss-bind-second-");
  bindReference(root, "goblin", { imageId: ids[0], now: NOW });
  const out = bindReference(root, "goblin", { imageId: ids[1], now: NOW });
  assert.equal(out.referenceImageId, ids[0]);
  assert.deepEqual(out.invalidated, []);
  assert.equal(readCharacter(root, "goblin").identity.references.length, 2);
});

test("makePrimary on a second binding repoints and invalidates the chain", () => {
  const { root, ids } = store("ss-bind-makeprimary-");
  bindReference(root, "goblin", { imageId: ids[0], now: NOW });
  const out = bindReference(root, "goblin", { imageId: ids[1], makePrimary: true, now: NOW });
  assert.equal(out.referenceImageId, ids[1]);
  assert.deepEqual(out.invalidated, ALL);
});

test("repointing the primary invalidates the whole downstream chain", () => {
  const { root, ids } = store("ss-bind-repoint-");
  bindReference(root, "goblin", { imageId: ids[0], now: NOW });
  bindReference(root, "goblin", { imageId: ids[1], now: NOW });
  const out = setPrimaryReference(root, "goblin", { imageId: ids[1], now: NOW });
  assert.deepEqual(out.invalidated, ALL);
  assert.equal(readCharacter(root, "goblin").registration.anchorRefImageId, ids[1]);
  // Repointing at the pointer's CURRENT value changes nothing, so it invalidates nothing.
  assert.deepEqual(
    setPrimaryReference(root, "goblin", { imageId: ids[1], now: NOW }).invalidated,
    [],
  );
});

test("unbinding the PRIMARY nulls the three pointers and invalidates everything", () => {
  const { root, ids } = store("ss-bind-unbind-");
  bindReference(root, "goblin", { imageId: ids[0], now: NOW });
  bindReference(root, "goblin", { imageId: ids[1], now: NOW });
  const out = unbindImage(root, "goblin", { imageId: ids[0], now: NOW });
  assert.equal(out.removed, true);
  assert.deepEqual(out.invalidated, ALL);
  const doc = readCharacter(root, "goblin");
  // Valid-but-unbound, NOT broken: the same state newSpriteSet starts in.
  assert.equal(doc.identity.referenceImageId, null);
  assert.equal(doc.render.palette.refImageId, null);
  assert.equal(doc.registration.anchorRefImageId, null);
  assert.deepEqual(
    doc.identity.references.map((b) => b.imageId),
    [ids[1]],
  );
});

test("unbinding a NON-primary drops the binding and invalidates nothing", () => {
  const { root, ids } = store("ss-bind-unbind2-");
  bindReference(root, "goblin", { imageId: ids[0], now: NOW });
  bindReference(root, "goblin", { imageId: ids[1], now: NOW });
  const out = unbindImage(root, "goblin", { imageId: ids[1], now: NOW });
  assert.deepEqual(out.invalidated, []);
  assert.equal(readCharacter(root, "goblin").identity.referenceImageId, ids[0]);
});

test("unbind is IDEMPOTENT, which is what makes a re-issued delete resumable", () => {
  const { root, ids } = store("ss-bind-idem-");
  bindReference(root, "goblin", { imageId: ids[0], now: NOW });
  unbindImage(root, "goblin", { imageId: ids[0], now: NOW });
  const again = unbindImage(root, "goblin", { imageId: ids[0], now: NOW });
  assert.equal(again.removed, false);
  assert.deepEqual(again.invalidated, []);
});

test("R21 restated: re-binding a subject the cascade emptied invalidates nothing", () => {
  const { root, ids } = store("ss-bind-rebind-");
  bindReference(root, "goblin", { imageId: ids[0], now: NOW });
  unbindImage(root, "goblin", { imageId: ids[0], now: NOW });
  assert.equal(readCharacter(root, "goblin").identity.references.length, 0);
  const out = bindReference(root, "goblin", { imageId: ids[1], now: NOW });
  assert.deepEqual(out.invalidated, []);
  assert.equal(out.referenceImageId, ids[1]);
});
