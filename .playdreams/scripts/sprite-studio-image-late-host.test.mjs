// A host that stood still past its lease while another host collected its image: it takes the stored
// result and goes on with the batch. Never a second paid request, never a second charge.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { run } from "./art-gen.mjs";
import { discPng, JEN, jobRig } from "./lib/art-gen-job-testkit.mjs";
import { cutout, OPTS, okCli, store } from "./lib/sprite-studio-image-fixtures.mjs";
import { listImages } from "./sprite-studio-collection.mjs";
import { generateImage, readImageJob } from "./sprite-studio-images.mjs";
import { finalizeJob, JOB_STATES, patchJobRecord } from "./sprite-studio-jobs.mjs";
import { collectAcceptedJobs } from "./sprite-studio-jobs-collect.mjs";
import { readEvents, replayLedger } from "./sprite-studio-ledger.mjs";

const FLUX = "blackforestlabs/flux-2/dev/text-to-image";
const BATCH = { ...OPTS, backend: "runcomfy", model: FLUX, count: 2 };
const LATER = () => Date.now() + 3_600_000; // past the lease of the host that stands still
const ledger = (root, kind) =>
  readEvents(root)
    .filter((e) => e.kind === kind)
    .map((e) => e.item);

/** A generator whose first image is collected by another host before this one hears the answer. */
function lateCli(rootOf, bytes, answer) {
  const sent = [];
  const runCli = async (x) => {
    sent.push(x.imageId);
    if (x.imageId !== "i-001") return okCli(bytes)(x);
    x.onAccepted({ backend: "runcomfy", requestId: "rq-1", tokenSlot: "primary" });
    const collect = async () => ({ state: "completed", bytes });
    const [other] = await collectAcceptedJobs(rootOf(), { now: LATER, collect });
    assert.equal(other.action, "collected", JSON.stringify(other));
    return answer(x);
  };
  return { sent, runCli };
}
const ANSWERS = {
  "its own copy arrives": okCli(),
  "its call died": async () => {
    throw new Error("the connection was gone");
  },
};

for (const [name, answer] of Object.entries(ANSWERS))
  test(`another host collected the image, then ${name}: stored result, and the batch goes on`, async () => {
    const root = store("ss-img-late-");
    const { sent, runCli } = lateCli(() => root, cutout(), answer);
    const { results } = await generateImage(root, BATCH, { runCli });
    assert.deepEqual(
      results.map((r) => [r.imageId, r.ok, r.error, r.billingStatus]),
      [
        ["i-001", true, null, "charged"],
        ["i-002", true, null, "charged"],
      ],
    );
    const job = readImageJob(root, "i-001");
    assert.equal(job.jobState, "succeeded");
    assert.deepEqual([results[0].slug, results[0].actualUsd], [job.result.slug, job.actualUsd]);
    assert.equal(listImages(root).images.length, 2);
    assert.deepEqual(sent, ["i-001", "i-002"], "one paid request per image");
    assert.deepEqual(ledger(root, "charged"), ["i-001", "i-002"], "one charge per image");
    assert.deepEqual(ledger(root, "released"), []);
  });

test("another host gave the image up as unknown, then its call died: it stays unknown, and the batch goes on", async () => {
  const root = store("ss-img-late-unknown-");
  const sent = [];
  const runCli = async (x) => {
    sent.push(x.imageId);
    if (x.imageId !== "i-001") return okCli()(x);
    const [other] = await collectAcceptedJobs(root, { now: LATER, collect: assert.fail });
    assert.equal(other.jobState, "submitted-without-job-id");
    return ANSWERS["its call died"]();
  };
  const { results } = await generateImage(root, BATCH, { runCli });
  assert.deepEqual(
    results.map((r) => [r.imageId, r.ok, r.error, r.billingStatus]),
    [
      ["i-001", false, "the connection was gone", "unknown"],
      ["i-002", true, null, "charged"],
    ],
  );
  const job = readImageJob(root, "i-001");
  assert.deepEqual([job.jobState, job.billingStatus], ["submitted-without-job-id", "unknown"]);
  assert.ok(replayLedger(readEvents(root)).unknownUsd > 0, "its price still counts");
  await collectAcceptedJobs(root, { now: LATER, collect: assert.fail }); // the next sweep
  assert.equal((await generateImage(root, BATCH, { runCli })).replayed, true);
  assert.deepEqual(sent, ["i-001", "i-002"], "one paid request per image, also when asked again");
  assert.deepEqual(ledger(root, "charged"), ["i-002"]);
  assert.deepEqual(ledger(root, "released"), []);
});

test("whatever state another host stored, no answer stops the batch, sends again or charges twice", async () => {
  const refused = { ok: false, error: "no", billing: { status: "not-charged", confirmed: true } };
  const answers = { ...ANSWERS, refused: async () => ({ code: 1, results: [refused] }) };
  for (const jobState of JOB_STATES)
    for (const [name, answer] of Object.entries(answers)) {
      const at = `${jobState}, ${name}`;
      const root = store("ss-img-late-any-");
      const sent = [];
      const runCli = async (x) => {
        sent.push(x.imageId);
        if (x.imageId !== "i-001") return okCli()(x);
        patchJobRecord(root, "i-001", { jobState, lease: null });
        return answer(x);
      };
      const out = await generateImage(root, BATCH, { runCli }).catch((e) => e);
      assert.equal(out.results?.[1].ok, true, `${at}: ${out.message}`);
      assert.deepEqual(sent, ["i-001", "i-002"], at);
      assert.ok(ledger(root, "charged").filter((id) => id === "i-001").length <= 1, at);
    }
});

test("the record is closed by another host at the last moment: its result stands, nothing is thrown", async () => {
  const root = store("ss-img-late-close-");
  let armed = false;
  const runCli = async (x) => {
    armed = x.imageId === "i-001";
    return okCli()(x);
  };
  const result = { imageId: "i-001", slug: "theirs", boundTo: null };
  const billing = { billingStatus: "charged", actualUsd: 0.05 };
  const now = () => {
    if (armed) {
      armed = false; // the first clock read after the answer: this host is storing its copy
      finalizeJob(root, "i-001", { jobState: "failed", billing, error: "theirs", result });
    }
    return OPTS.now();
  };
  const { results } = await generateImage(root, BATCH, { runCli, now });
  assert.deepEqual([results[0].ok, results[0].error, results[1].ok], [false, "theirs", true]);
  assert.deepEqual(ledger(root, "charged"), ["i-001", "i-002"]);
});

test("an art-gen batch: the collected image is delivered and the next one is still made", async () => {
  const r = jobRig("ss-img-late-job-");
  r.studio.cfg = {
    ...r.studio.cfg,
    secretsPresent: { ...r.studio.cfg?.secretsPresent, runcomfy: true },
  };
  const { root } = r.studio;
  const { sent, runCli } = lateCli(() => root, discPng(), okCli(discPng()));
  r.studio.runCli = runCli;
  const argv = ["generate", "--prompt", "a hero", "--backend", "runcomfy", "--model", FLUX];
  await run([...argv, "--count", "2", "--out", "art/hero.png"], { env: JEN, ...r.deps() });
  assert.deepEqual(sent, ["i-001", "i-002"], "one paid request per image");
  assert.deepEqual(ledger(root, "charged"), ["i-001", "i-002"], "one charge per image");
  assert.deepEqual(ledger(root, "released"), []);
  assert.equal(listImages(root).images.length, 2);
  assert.ok(existsSync(join(r.repoRoot, "art")));
});
