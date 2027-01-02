// The paths that produce NO usable image, and what each one does to the money. Every test here asserts
// on the REPLAYED LEDGER, because "the spend was recorded" is the invariant under test.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { cutout, OPTS, okCli, store } from "./lib/sprite-studio-image-fixtures.mjs";
import { encodePng } from "./png-codec.mjs";
import { listImages, readImage } from "./sprite-studio-collection.mjs";
import { generateImage, readImageJob } from "./sprite-studio-images.mjs";
import { readEvents, replayLedger } from "./sprite-studio-ledger.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";

const BOUND = { ...OPTS, characterId: "goblin" };
const bindings = (root) => readCharacter(root, "goblin").identity.references.length;

test("a provider refusal stores NO image, records the message verbatim, and releases only on a confirmed no-charge", async () => {
  const root = store("ss-img-refusal-");
  const r = await generateImage(root, BOUND, {
    runCli: async () => ({
      code: 1,
      results: [
        {
          ok: false,
          error: "content filter: prompt rejected",
          billing: { status: "not-charged", confirmed: true },
        },
      ],
    }),
  });
  assert.equal(r.results[0].ok, false);
  assert.equal(r.results[0].error, "content filter: prompt rejected");
  assert.equal(listImages(root).images.length, 0, "no image");
  assert.equal(bindings(root), 0);
  assert.equal(readImageJob(root, "i-001").jobState, "failed");
  const totals = replayLedger(readEvents(root));
  assert.equal(totals.chargedUsd, 0);
  assert.equal(totals.reservedUsd, 0, "the confirmed no-charge released the reservation");
});

test("an opaque image when transparency was requested fails validation AND still records the spend", async () => {
  const root = store("ss-img-opaque-");
  const opaque = encodePng({ width: 32, height: 32, data: Buffer.alloc(32 * 32 * 4, 255) });
  let staged = null;
  const r = await generateImage(root, BOUND, {
    runCli: async (a) => {
      staged = a.argv[a.argv.indexOf("--out") + 1];
      return okCli(opaque)(a);
    },
  });
  assert.equal(r.results[0].ok, false);
  assert.match(r.results[0].error, /transparent background requested/i);
  assert.equal(r.results[0].verdict, "fully-opaque");
  assert.equal(listImages(root).images.length, 0);
  assert.deepEqual(readFileSync(staged), opaque, "the rejected file stays in tmp/ to be inspected");
  assert.equal(
    replayLedger(readEvents(root)).chargedUsd,
    0.038,
    "the money left; the ledger says so",
  );
});

test("a crash with no reported outcome leaves billing UNKNOWN and the reservation standing", async () => {
  const root = store("ss-img-unknown-");
  const r = await generateImage(root, BOUND, {
    runCli: async () => {
      throw new Error("backend unreachable");
    },
  });
  assert.equal(r.results[0].ok, false);
  assert.equal(r.results[0].billingStatus, "unknown");
  const job = readImageJob(root, "i-001");
  assert.equal(job.billingStatus, "unknown");
  assert.equal(job.actualUsd, null);
  const totals = replayLedger(readEvents(root));
  assert.ok(totals.unknownUsd > 0, "unknown keeps counting against the cap");
  assert.equal(totals.chargedUsd, 0);
});

test("a failure BEFORE the provider call releases the reservation instead of pinning it", async () => {
  const root = store("ss-img-preflight-");
  let called = false;
  const r = await generateImage(root, BOUND, {
    runCli: async () => {
      called = true;
      return { code: 0, results: [] };
    },
    beginLease: () => {
      throw new Error("lease unavailable");
    },
  });
  assert.equal(called, false, "the CLI never ran, so no money can have left");
  assert.equal(r.results[0].ok, false);
  assert.equal(r.results[0].error, "lease unavailable");
  assert.equal(r.results[0].billingStatus, "not-charged");
  assert.equal(listImages(root).images.length, 0);
  assert.equal(readImageJob(root, "i-001").jobState, "failed");
  const totals = replayLedger(readEvents(root));
  assert.equal(totals.reservedUsd, 0, "the reservation was released, not left against the cap");
  assert.equal(totals.unknownUsd, 0);
  assert.equal(totals.chargedUsd, 0);
});

test("an unforeseen throw mid-batch releases only the items that never ran", async () => {
  const root = store("ss-img-abort-");
  await assert.rejects(
    () =>
      generateImage(
        root,
        { ...BOUND, count: 2 },
        {
          runCli: okCli(),
          // Submits, runs, then throws on teardown: the first item is genuinely mid-flight when
          // the batch dies, the second was never touched.
          beginLease: () => () => {
            throw new Error("lease teardown exploded");
          },
        },
      ),
    /lease teardown exploded/,
  );
  const totals = replayLedger(readEvents(root));
  assert.equal(totals.chargedUsd, 0, "the aborted item resolved nothing, so it charged nothing");
  assert.ok(totals.unknownUsd > 0, "the item that was mid-call still counts as unknown");
  assert.equal(totals.reservedUsd, 0, "the untouched item was released, not left pinned");
  assert.deepEqual(
    totals.unresolved.map((u) => u.item),
    ["i-001"],
    "only the mid-flight item is left for recovery",
  );
});

test("an unreadable output records charged+failed and does NOT discard the batch's earlier results", async () => {
  const root = store("ss-img-noread-");
  let call = 0;
  const r = await generateImage(
    root,
    { ...BOUND, count: 2 },
    {
      // The second image reports success for a path it never wrote: the provider billed, the bytes
      // are unusable, and reading them throws from inside commitImage.
      runCli: async ({ argv }) => {
        const out = argv[argv.indexOf("--out") + 1];
        if (call++ === 0) writeFileSync(out, cutout());
        return { code: 0, results: [{ ok: true, outPath: out, estCostUsd: 0.038 }] };
      },
    },
  );
  assert.equal(r.results.length, 2, "the batch returned rather than rejecting");
  assert.equal(r.results[0].ok, true, "the first item's committed image survived");
  assert.equal(r.results[0].slug, "front-neutral");
  assert.equal(r.results[1].ok, false);
  assert.equal(r.results[1].billingStatus, "charged", "the money left; it is recorded as charged");
  assert.ok(r.results[1].error, "the local failure is reported");
  assert.equal(readImageJob(root, "i-002").jobState, "failed");
  assert.equal(bindings(root), 1);
  assert.equal(listImages(root).images.length, 1);
  const totals = replayLedger(readEvents(root));
  assert.equal(Number(totals.chargedUsd.toFixed(3)), 0.076, "both images charged");
  assert.equal(totals.reservedUsd, 0);
  assert.equal(totals.unknownUsd, 0, "nothing is left dangling");
});

test("a request chained from a missing image fails before the CLI and releases the reservation", async () => {
  const root = store("ss-img-badrev-");
  let called = false;
  const r = await generateImage(
    root,
    { ...BOUND, fromImageId: "i-404" },
    {
      runCli: async () => {
        called = true;
        return { code: 0, results: [] };
      },
    },
  );
  assert.equal(called, false, "planFor threw before anything could be submitted");
  assert.equal(r.results[0].ok, false);
  assert.match(r.results[0].error, /no image "i-404"/);
  assert.equal(r.results[0].billingStatus, "not-charged");
  const totals = replayLedger(readEvents(root));
  assert.equal(totals.reservedUsd, 0, "the reservation was released, not stranded");
  assert.equal(totals.unknownUsd, 0);
  assert.equal(totals.chargedUsd, 0);
});

test("a stored image whose BIND fails is charged, kept unbound, and reported as a failure", async () => {
  const root = store("ss-img-bindfail-");
  // bindReference refuses a non-boolean makePrimary, AFTER putImage has already stored the bytes.
  const r = await generateImage(root, { ...BOUND, makePrimary: "yes" }, { runCli: okCli() });
  assert.equal(r.results[0].ok, false);
  assert.match(r.results[0].error, /stored i-001 but could not bind it to "goblin"/);
  assert.equal(r.results[0].billingStatus, "charged");
  assert.equal(r.results[0].boundTo, null);
  assert.equal(readImage(root, "i-001").source, "generated", "the image stands, unbound");
  assert.equal(bindings(root), 0);
  const job = readImageJob(root, "i-001");
  assert.equal(job.jobState, "failed");
  assert.deepEqual(job.result, { imageId: "i-001", slug: "front-neutral", boundTo: null });
  const totals = replayLedger(readEvents(root));
  assert.equal(totals.chargedUsd, 0.038, "the money left; the ledger says so");
  assert.equal(totals.reservedUsd, 0);
  assert.equal(totals.unknownUsd, 0);
});

// R38. The staged file is removed only after a successful commit, with `force`, which ignores
// ENOENT and nothing else. `now` is the one seam that runs between the commit and that removal:
// it is called by the bind that follows putImage, so it can vanish or replace the staged file.
function stagedFileSabotage(root, replaceWith) {
  let outPath = null;
  let done = false;
  const runCli = async ({ argv }) => {
    outPath = argv[argv.indexOf("--out") + 1];
    return okCli()({ argv });
  };
  const now = () => {
    if (!done && outPath && listImages(root).images.length === 1) {
      done = true;
      rmSync(outPath);
      if (replaceWith === "dir") mkdirSync(join(outPath, "child"), { recursive: true });
    }
    return "2026-09-09T10:00:00.000Z";
  };
  return { runCli, now };
}

test("a staged file already gone after the commit is not a failure (force ignores ENOENT)", async () => {
  const root = store("ss-img-r38-enoent-");
  const r = await generateImage(root, BOUND, stagedFileSabotage(root, "none"));
  assert.equal(r.results[0].ok, true, r.results[0].error ?? "");
  assert.equal(readImageJob(root, "i-001").jobState, "succeeded");
});

test("a staged file that cannot be removed fails the item, records the spend, never escapes", async () => {
  const root = store("ss-img-r38-eisdir-");
  const r = await generateImage(root, BOUND, stagedFileSabotage(root, "dir"));
  assert.equal(r.results[0].ok, false, "the cleanup error is reported, not swallowed");
  assert.equal(r.results[0].billingStatus, "charged");
  assert.equal(readImageJob(root, "i-001").jobState, "failed", "never stranded at submitting");
  assert.equal(replayLedger(readEvents(root)).chargedUsd, 0.038);
});

// C4's pre-flight half. The money is already released there, so the behaviour stands; what must not
// happen is a SILENT swallow — a finalize that failed leaves a record the sweep will judge, and the
// operator needs the code to know which failure it was.
test("a pre-flight finalize that fails is LOGGED with its code, and only then", async (t) => {
  const logged = t.mock.method(console, "error", () => {});
  const finalizeLogs = () =>
    logged.mock.calls.map((c) => String(c.arguments[0])).filter((m) => /finalize/.test(m));
  const root = store("ss-img-finalize-log-");
  // No record ever lands (planFor refuses first), so finalizeJob throws NOT_FOUND.
  await generateImage(root, { ...BOUND, fromImageId: "i-404" }, { runCli: okCli() });
  assert.equal(finalizeLogs().length, 1);
  assert.match(finalizeLogs()[0], /i-001/);
  assert.match(finalizeLogs()[0], /NOT_FOUND/);
  // The record exists and finalizes cleanly: nothing to log.
  const other = store("ss-img-finalize-quiet-");
  await generateImage(other, BOUND, {
    runCli: okCli(),
    beginLease: () => {
      throw new Error("lease unavailable");
    },
  });
  assert.equal(finalizeLogs().length, 1);
});
