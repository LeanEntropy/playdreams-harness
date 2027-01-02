// Provenance for the video-take lifecycle: conditioning images are snapshotted at submit time, and a
// charged clip is registered the moment its reservation resolves — before local extraction, so a
// failed import still leaves the paid clip on the record. Every provider call is a stub, $0.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadIndex, registryPaths } from "./art-registry.mjs";
import {
  deps,
  IDS,
  PRICE,
  REQUEST,
  reserveOne,
  SUBMIT_OPTS,
  store,
  stubProvider,
} from "./lib/sprite-studio-take-fixtures.mjs";
import { STORE_REL } from "./sprite-studio-paths.mjs";
import { snapshotTakeRefs } from "./sprite-studio-take-provenance.mjs";
import { advanceTake, submitTake } from "./sprite-studio-take-run.mjs";
import { appendMagentaSuffix } from "./video-providers/prompt-suffix.mjs";

const repoOf = (root) => root.slice(0, -(join(STORE_REL).length + 1));
const records = (root) => [...loadIndex(repoOf(root)).records.values()];
const blobBytes = (repo, ref) => readFileSync(join(registryPaths(repo).dir, ref.blob));

function frames(root) {
  const start = join(root, "tmp", "start.png");
  const end = join(root, "tmp", "end.png");
  writeFileSync(start, "START-1");
  writeFileSync(end, "END-1");
  return { start, end };
}

const withRequest = (root, extra = {}) => ({
  ...SUBMIT_OPTS,
  request: {
    ...REQUEST,
    prompt: appendMagentaSuffix("a goblin walks"),
    conditioningImages: frames(root),
    ...extra,
  },
});

const succeeded = (usd) => () => ({
  state: "succeeded",
  billing: { status: "charged", usd },
  error: null,
  raw: {},
});

async function runTake(root, provider, over = {}) {
  reserveOne(root);
  const opts = withRequest(root);
  await submitTake(root, IDS, opts, deps(provider));
  return { opts, out: await advanceTake(root, IDS, deps(provider, over)) };
}

test("snapshotTakeRefs stores the start and end frames as blobs with their roles", () => {
  const root = store("ss-prov-snap-");
  const repo = repoOf(root);
  const refs = snapshotTakeRefs(repo, { conditioningImages: frames(root) });
  assert.deepEqual(
    refs.map((r) => [r.role, r.exact]),
    [
      ["start", true],
      ["end", true],
    ],
  );
  assert.equal(blobBytes(repo, refs[0]).toString(), "START-1");
  assert.equal(blobBytes(repo, refs[1]).toString(), "END-1");
});

test("snapshotTakeRefs skips a missing frame and never throws", () => {
  const root = store("ss-prov-snap-miss-");
  const refs = snapshotTakeRefs(repoOf(root), {
    conditioningImages: { start: join(root, "nope") },
  });
  assert.deepEqual(refs, []);
  assert.deepEqual(snapshotTakeRefs(repoOf(root), null), []);
});

test("a succeeded take registers clip.mp4 with the D6 prompt, the job's model and the provider figure", async () => {
  const root = store("ss-prov-take-");
  const provider = stubProvider({ poll: succeeded(0.42) });
  reserveOne(root);
  const opts = withRequest(root);
  await submitTake(root, IDS, opts, deps(provider));
  // A conditioning image edited AFTER submit must not change what the record says was sent.
  writeFileSync(opts.request.conditioningImages.start, "START-2-EDITED");
  const out = await advanceTake(root, IDS, deps(provider));
  assert.equal(out.jobState, "succeeded");
  const recs = records(root);
  assert.equal(recs.length, 1);
  const [r] = recs;
  assert.match(r.file.path, /\/t-001\/clip\.mp4$/);
  assert.equal(r.origin, "generated");
  assert.equal(r.generator.tool, "sprite-studio-take");
  assert.equal(r.generator.op, "video");
  assert.equal(r.generator.provider, "google");
  assert.equal(r.generator.model, SUBMIT_OPTS.modelId);
  assert.equal(r.generator.params.durationSec, 8);
  assert.equal(r.generator.params.resolution, "720p");
  assert.equal(r.prompt.sent, opts.request.prompt);
  assert.equal(r.prompt.user, "a goblin walks");
  assert.equal(r.cost.actualUsd, 0.42);
  assert.equal(r.cost.estUsd, PRICE);
  assert.equal(r.cost.basis, "measured");
  assert.equal(r.actor.name, "studio-ui");
  assert.equal(r.actor.via, "studio-ui");
  const start = r.refs.find((x) => x.role === "start");
  assert.equal(blobBytes(repoOf(root), start).toString(), "START-1", "the submit-time bytes");
});

test("a succeeded take with no provider figure records basis estimated at the reserved bound", async () => {
  const root = store("ss-prov-est-");
  const { out } = await runTake(root, stubProvider({ poll: succeeded(null) }));
  assert.equal(out.jobState, "succeeded");
  const [r] = records(root);
  assert.equal(r.cost.basis, "estimated");
  assert.equal(r.cost.actualUsd, PRICE);
});

test("a succeeded take whose import throws is still registered", async () => {
  const root = store("ss-prov-import-");
  const importFn = async () => {
    throw new Error("extraction blew up");
  };
  const { out } = await runTake(root, stubProvider({ poll: succeeded(0.5) }), { importFn });
  assert.equal(out.jobState, "failed");
  assert.equal(records(root).length, 1);
});

test("a failed download registers nothing", async () => {
  const root = store("ss-prov-dl-");
  const provider = stubProvider({
    poll: succeeded(0.5),
    fetchResult: () => {
      throw new Error("download expired");
    },
  });
  await runTake(root, provider);
  assert.equal(records(root).length, 0);
});
