// One image, with or without a subject: what the plan reads, and what the commit stores and binds.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { cutout, NOW, OPTS } from "./lib/sprite-studio-image-fixtures.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";
import { allocateImageIds, putImage, readImage } from "./sprite-studio-collection.mjs";
import { mutateImages } from "./sprite-studio-collection-core.mjs";
import { commitImage } from "./sprite-studio-image-commit.mjs";
import { planFor } from "./sprite-studio-image-plan.mjs";
import { STORE_REL } from "./sprite-studio-paths.mjs";
import { createCharacter, initStore, readCharacter } from "./sprite-studio-store-core.mjs";

const IGNORED = { exec: () => ({ status: 0 }) };

function store(prefix, withCharacter = true) {
  const root = join(makeTempDir(prefix), STORE_REL);
  mkdirSync(root, { recursive: true });
  initStore(root, IGNORED);
  if (withCharacter)
    createCharacter(root, { id: "goblin", displayName: "Goblin", kind: "character" }, { now: NOW });
  return root;
}

test("planFor needs NO sprite set — the composition inputs arrive in opts", () => {
  const root = store("ss-plan-nosubject-", false);
  const plan = planFor(
    root,
    { ...OPTS, descriptor: "squat", styleNotes: "flat", kind: "prop" },
    "i-001",
  );
  assert.equal(plan.descriptor, "squat");
  assert.equal(plan.styleNotes, "flat");
  assert.equal(plan.assetType, "item");
  assert.equal(plan.label, "image:i-001");
  assert.deepEqual(plan.refs, []);
});

test("a chain source resolves through the COLLECTION, id plus stored slug", () => {
  const root = store("ss-plan-chain-");
  allocateImageIds(root, 1, { now: NOW });
  putImage(root, {
    imageId: "i-001",
    pngBytes: cutout(),
    slug: "goblin-scout",
    displayName: "Goblin Scout",
    source: "generated",
    billing: { status: "charged", usd: 0.04, basis: "measured" },
    w: 32,
    h: 32,
    now: NOW,
  });
  const plan = planFor(root, { ...OPTS, fromImageId: "i-001" }, "i-002");
  assert.equal(basename(plan.refs[0].path), "i-001-goblin-scout.png");
  assert.equal(plan.refs[0].role, "character");
});

test("a chain source that is missing or on its way out is refused BEFORE anything is spent", () => {
  const root = store("ss-plan-badchain-");
  assert.throws(
    () => planFor(root, { ...OPTS, fromImageId: "i-404" }, "i-002"),
    (e) => e.code === "NOT_FOUND",
  );
  const { imageIds } = allocateImageIds(root, 1, { now: NOW });
  putImage(root, {
    imageId: imageIds[0],
    pngBytes: cutout(),
    slug: "",
    source: "uploaded",
    billing: { status: "not-charged", usd: 0, basis: "none" },
    w: 32,
    h: 32,
    now: NOW,
  });
  mutateImages(root, (draft) => {
    for (const r of draft.images) r.deleting = true;
  });
  assert.throws(
    () => planFor(root, { ...OPTS, fromImageId: imageIds[0] }, "i-002"),
    (e) => e.code === "NOT_FOUND" && /being deleted/.test(e.message),
  );
});

test("commitImage stores the image FIRST and binds SECOND, and reports both", () => {
  const root = store("ss-commit-bind-");
  allocateImageIds(root, 1, { now: NOW });
  const plan = planFor(root, OPTS, "i-001");
  const item = { ok: true, outPath: join(root, "tmp", "out.png"), estCostUsd: 0.04 };
  writeFileSync(item.outPath, cutout());
  const out = commitImage(
    root,
    { ...OPTS, characterId: "goblin", label: "Goblin Scout, side view" },
    plan,
    "i-001",
    item,
    "composed prompt",
    { billing: { status: "charged", usd: 0.04, basis: "measured" }, now: NOW },
  );
  assert.equal(out.failure, null);
  assert.equal(out.stored.imageId, "i-001");
  assert.equal(out.stored.slug, "goblin-scout-side-view");
  assert.equal(out.stored.boundTo, "goblin");
  assert.equal(readImage(root, "i-001").generation.promptSha256.length, 64);
  assert.equal(readCharacter(root, "goblin").identity.referenceImageId, "i-001");
});

test("with NO characterId the image is stored and bound to nothing", () => {
  const root = store("ss-commit-nobind-", false);
  allocateImageIds(root, 1, { now: NOW });
  const plan = planFor(root, OPTS, "i-001");
  const item = { ok: true, outPath: join(root, "tmp", "out.png"), estCostUsd: 0.04 };
  writeFileSync(item.outPath, cutout());
  const out = commitImage(root, OPTS, plan, "i-001", item, "composed", {
    billing: { status: "charged", usd: 0.04, basis: "measured" },
    now: NOW,
  });
  assert.equal(out.stored.boundTo, null);
  assert.equal(readImage(root, "i-001").imageId, "i-001");
});

test("a REJECTED alpha stores nothing and reports the verdict, and the money is untouched here", () => {
  const root = store("ss-commit-alpha-", false);
  allocateImageIds(root, 1, { now: NOW });
  const plan = planFor(root, OPTS, "i-001");
  const item = { ok: true, outPath: join(root, "tmp", "opaque.png"), estCostUsd: 0.04 };
  writeFileSync(
    item.outPath,
    encodePng({ width: 32, height: 32, data: Buffer.alloc(32 * 32 * 4, 255) }),
  );
  const out = commitImage(root, OPTS, plan, "i-001", item, "composed", {
    billing: { status: "charged", usd: 0.04, basis: "measured" },
    now: NOW,
  });
  assert.equal(out.stored, null);
  assert.ok(out.failure);
  assert.notEqual(out.verdict, "transparent-ok");
});
