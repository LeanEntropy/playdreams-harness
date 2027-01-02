// What a REPLAY says about each item, and what the batch reply makes of it. A replay answers from
// the job records on disk, so a record that is missing and a record that cannot be read are two
// different facts: the first was reserved and never reached, the second may already be billed.
// Also: which image of a first batch becomes the subject's primary.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { OPTS, okCli, store } from "./lib/sprite-studio-image-fixtures.mjs";
import { batchEnvelope } from "./sprite-studio-api-image-envelope.mjs";
import { generateImage } from "./sprite-studio-images.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";

const BOUND = { ...OPTS, characterId: "goblin" };

async function replayAfter(prefix, damage) {
  const root = store(prefix);
  await generateImage(root, BOUND, { runCli: okCli() });
  damage(paths(root).jobFile("i-001"));
  const out = await generateImage(root, BOUND, {
    runCli: async () => {
      throw new Error("a replay must never call the provider");
    },
  });
  assert.equal(out.replayed, true);
  return { item: out.results[0], envelope: batchEnvelope(out) };
}

test("replay: an ABSENT record is reserved-never-submitted, and the reply says pending", async () => {
  const { item, envelope } = await replayAfter("ss-replay-absent-", (f) => rmSync(f));
  assert.equal(item.jobState, "reserved");
  assert.equal(item.itemId, "i-001");
  assert.equal(envelope.pendingCount, 1);
  assert.equal(envelope.unresolvedCount, 0);
});

test("replay: a CORRUPT record is never in flight — null state, reason corrupt, unresolved", async () => {
  const { item, envelope } = await replayAfter("ss-replay-corrupt-", (f) =>
    writeFileSync(f, "{torn"),
  );
  assert.equal(item.jobState, null);
  assert.equal(item.reason, "corrupt");
  assert.equal(envelope.pendingCount, 0);
  assert.equal(envelope.unresolvedCount, 1);
  assert.equal(envelope.ok, false);
});

test("replay: an UNREADABLE record is never in flight — null state, reason unreadable, unresolved", async () => {
  const { item, envelope } = await replayAfter("ss-replay-unreadable-", (f) => {
    rmSync(f);
    mkdirSync(f); // present, and not readable as a file on every platform
  });
  assert.equal(item.jobState, null);
  assert.equal(item.reason, "unreadable");
  assert.equal(envelope.pendingCount, 0);
  assert.equal(envelope.unresolvedCount, 1);
});

test("replay: a healthy record is returned as it is on disk", async () => {
  const { item, envelope } = await replayAfter("ss-replay-healthy-", () => {});
  assert.equal(item.jobState, "succeeded");
  assert.equal(envelope.ok, true);
});

test("the FIRST image of a first batch becomes the primary, and later ones do not move it", async () => {
  const root = store("ss-replay-primary-");
  const out = await generateImage(root, { ...BOUND, count: 2 }, { runCli: okCli() });
  assert.deepEqual(
    out.results.map((r) => r.ok),
    [true, true],
  );
  const doc = readCharacter(root, "goblin");
  assert.equal(doc.identity.referenceImageId, "i-001");
  assert.deepEqual(
    doc.identity.references.map((b) => b.imageId),
    ["i-001", "i-002"],
  );
});
