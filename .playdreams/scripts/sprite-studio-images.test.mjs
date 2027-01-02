// The paths that PRODUCE an image: provenance, ordering, idempotency, chaining, the cap that stops a
// batch before it starts, and an image with no subject at all. The paths that fail live in
// sprite-studio-images-failures.test.mjs.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import { cutout, OPTS, okCli, store } from "./lib/sprite-studio-image-fixtures.mjs";
import { listImages, readImage } from "./sprite-studio-collection.mjs";
import { acquireLock, releaseLock } from "./sprite-studio-fs.mjs";
import { generateImage, readImageJob } from "./sprite-studio-images.mjs";
import { readEvents, replayLedger } from "./sprite-studio-ledger.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";

const BOUND = { ...OPTS, characterId: "goblin" };

test("a successful generation stores an image with full provenance, binds it, and resolves billing", async () => {
  const root = store("ss-img-ok-");
  const r = await generateImage(root, BOUND, { runCli: okCli() });
  assert.deepEqual(r.imageIds, ["i-001"]);
  assert.equal(r.results[0].ok, true);
  assert.equal(r.results[0].slug, "front-neutral");
  assert.equal(r.results[0].boundTo, "goblin");
  const image = readImage(root, "i-001");
  assert.equal(image.source, "generated");
  assert.equal(image.generation.model, "gpt-image-2.5-flare");
  assert.equal(image.generation.op, "generations");
  assert.equal(image.generation.background, "transparent");
  assert.equal(image.alpha.verified, true);
  assert.equal(image.generation.derivedFrom, null);
  assert.match(image.generation.promptSha256, /^[0-9a-f]{64}$/);
  assert.equal(image.billing.status, "charged");
  assert.equal(image.billing.usd, 0.038);
  assert.equal(image.billing.basis, "measured");
  const doc = readCharacter(root, "goblin");
  assert.equal(doc.identity.references[0].imageId, "i-001");
  assert.equal(doc.identity.referenceImageId, "i-001", "the first binding becomes primary");
  const totals = replayLedger(readEvents(root));
  assert.equal(totals.chargedUsd, 0.038);
  assert.equal(totals.unknownUsd, 0);
  assert.equal(totals.reservedUsd, 0);
  const job = readImageJob(root, "i-001");
  assert.equal(job.jobState, "succeeded");
  assert.equal(job.characterId, "goblin");
  assert.deepEqual(job.result, { imageId: "i-001", slug: "front-neutral", boundTo: "goblin" });
});

test("the record and the idempotency key are on disk BEFORE the CLI is invoked", async () => {
  const root = store("ss-img-order-");
  let stateAtCall = null;
  await generateImage(root, BOUND, {
    runCli: async ({ argv }) => {
      stateAtCall = readImageJob(root, "i-001");
      const out = argv[argv.indexOf("--out") + 1];
      writeFileSync(out, cutout());
      return { code: 0, results: [{ ok: true, outPath: out, estCostUsd: 0.038 }] };
    },
  });
  assert.equal(stateAtCall.jobState, "submitting");
  assert.equal(stateAtCall.idempotencyKey, "sk_a");
  assert.equal(stateAtCall.operationId, "op_1");
  assert.equal(stateAtCall.billingStatus, "unknown");
});

test("a replayed idempotency key returns the original ids and spends nothing more", async () => {
  const root = store("ss-img-idem-");
  await generateImage(root, BOUND, { runCli: okCli() });
  let called = false;
  const again = await generateImage(root, BOUND, {
    runCli: async (a) => {
      called = true;
      return okCli()(a);
    },
  });
  assert.deepEqual(again.imageIds, ["i-001"]);
  assert.equal(again.replayed, true);
  assert.equal(called, false);
  assert.equal(readCharacter(root, "goblin").identity.references.length, 1);
  assert.equal(listImages(root).images.length, 1);
});

test("a turnaround request edits against the named image and records derivedFrom", async () => {
  const root = store("ss-img-chain-");
  await generateImage(root, BOUND, { runCli: okCli() });
  let seenArgv = null;
  await generateImage(
    root,
    {
      ...BOUND,
      idempotencyKey: "sk_b",
      operationId: "op_2",
      label: "3/4 turn",
      fromImageId: "i-001",
      prompt: "same character, 3/4 view. Change only the camera angle.",
    },
    {
      runCli: async ({ argv }) => {
        seenArgv = argv;
        const out = argv[argv.indexOf("--out") + 1];
        writeFileSync(out, cutout());
        return { code: 0, results: [{ ok: true, outPath: out, estCostUsd: 0.04 }] };
      },
    },
  );
  const ref = (argv2) => argv2[argv2.indexOf("--ref") + 1];
  assert.match(ref(seenArgv), /^character:.*i-001-front-neutral\.png$/);
  const second = readImage(root, "i-002");
  assert.equal(second.generation.op, "edits");
  assert.equal(second.generation.derivedFrom, "i-001");
  assert.deepEqual(second.generation.refs, [{ role: "character", imageId: "i-001" }]);
});

test("the cap refuses the batch before the CLI runs", async () => {
  const root = store("ss-img-cap-");
  let called = false;
  await assert.rejects(
    () =>
      generateImage(
        root,
        { ...BOUND, count: 4, caps: { perRunUsd: 0.01, perDayUsd: 0.01 } },
        {
          runCli: async () => {
            called = true;
            return { code: 0, results: [] };
          },
        },
      ),
    (e) => e.code === "BUDGET_EXCEEDED" && e.httpStatus === 402,
  );
  assert.equal(called, false);
  assert.equal(readCharacter(root, "goblin").identity.references.length, 0);
  assert.equal(listImages(root).images.length, 0);
});

test("an image with NO subject lands in the collection, bound to nothing, at exactly the bound price", async () => {
  const bound = store("ss-img-priced-");
  const unbound = store("ss-img-nosubject-");
  const a = await generateImage(bound, BOUND, { runCli: okCli() });
  const b = await generateImage(unbound, OPTS, { runCli: okCli() });
  assert.equal(b.results[0].ok, true);
  assert.equal(b.results[0].boundTo, null);
  assert.equal(readImage(unbound, "i-001").source, "generated");
  assert.equal(readCharacter(unbound, "goblin").identity.references.length, 0);
  assert.equal(readImageJob(unbound, "i-001").characterId, null);
  assert.equal(b.reservedUsd, a.reservedUsd);
  assert.equal(b.results[0].actualUsd, a.results[0].actualUsd);
  assert.deepEqual(replayLedger(readEvents(unbound)), replayLedger(readEvents(bound)));
});

// The per-image lock is an expiry lock with no renewal, so it may guard only short record
// transactions; the long-running call is governed by the lease. Probed from INSIDE the call.
test("no per-image or ledger lock is held while the provider call is in flight", async () => {
  const root = store("ss-img-nolock-");
  const seen = [];
  await generateImage(root, BOUND, {
    runCli: async (a) => {
      for (const lock of [paths(root).jobLockFor("i-001"), paths(root).ledgerLock]) {
        const held = acquireLock(lock, { waitMs: 0, log: () => {} });
        seen.push(releaseLock(held));
      }
      return okCli()(a);
    },
  });
  assert.deepEqual(seen, ["released", "released"]);
  assert.equal(readImageJob(root, "i-001").jobState, "succeeded");
});
