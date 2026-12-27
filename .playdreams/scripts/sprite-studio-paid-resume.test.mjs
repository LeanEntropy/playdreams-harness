// The sweep a studio host runs over jobs another host left: it collects, releases or reports, and
// never submits. Two processes that sweep one store at once record each video once.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { spawn } from "./lib/env-child.mjs";
import {
  deps,
  IDS,
  reserveOne,
  store,
  stubProvider,
  submitted,
} from "./lib/sprite-studio-take-fixtures.mjs";
import { spawnEnvForTests } from "./lib/test-tmp.mjs";
import { fakeProvider } from "./playdreams-mcp/studio-paid-testkit.mjs";
import { newBilling } from "./sprite-studio-billing.mjs";
import { claimLease, createJobRecord, patchJobRecord } from "./sprite-studio-jobs.mjs";
import { readEvents, replayLedger } from "./sprite-studio-ledger.mjs";
import { unsettledPaidJobs, withPaidJobs } from "./sprite-studio-paid-report.mjs";
import { resumePaidJobs, STALE_RESERVED_MS } from "./sprite-studio-paid-resume.mjs";
import { readTakeJob, takeLocator } from "./sprite-studio-take-run.mjs";

const ID = "goblin/idle/t-001";
const done = () => ({
  state: "succeeded",
  billing: { status: "charged", usd: null },
  error: null,
  raw: {},
});
const studio = (root, provider, over = {}) => ({
  root,
  cfg: {},
  deps: {
    ...{ provider, providerCtx: { apiKey: "k" }, importFn: async () => ({}) },
    ...{ driveOpts: { delayMs: 1, record: () => {} }, ...over },
  },
});
const kinds = (root) => readEvents(root).map((e) => e.kind);
const locator = (root) => takeLocator(root, IDS);

test("a video with a saved number is finished without a second submit; a live lease is left alone", async () => {
  const root = store("ss-resume-ok-");
  const provider = stubProvider({ poll: done });
  await submitted(root, provider);
  claimLease(root, IDS.takeId, { owner: "other", ttlMs: 60_000, locator: locator(root) });
  assert.deepEqual((await resumePaidJobs(studio(root, provider))).resumed, []);
  const later = () => Date.now() + 61_000;
  const s = studio(root, provider);
  const r = await resumePaidJobs(s, { now: later });
  assert.deepEqual(r.resumed, [ID]);
  await r.driving; // the runner still sees the lease: a clock of its own, so it stands back
  assert.equal(provider.calls.poll.length, 0);
  claimLease(root, IDS.takeId, { owner: "other", ttlMs: -1, locator: locator(root) });
  await (await resumePaidJobs(s)).driving;
  assert.equal(readTakeJob(root, IDS).jobState, "succeeded");
  assert.equal(provider.calls.submit.length, 1);
  assert.deepEqual(kinds(root), ["reserved", "submitted", "charged"]);
});

test("without the provider's key a video waits instead of running out of tries", async () => {
  const root = store("ss-resume-key-");
  await submitted(root, stubProvider());
  const r = await resumePaidJobs({ root, cfg: {} });
  assert.deepEqual([r.waiting, r.resumed], [[ID], []]);
  assert.equal(readTakeJob(root, IDS).jobState, "submitted");
});

test("a video cut off while being sent is unknown: counted, listed once per session, never sent", async () => {
  const root = store("ss-resume-unknown-");
  const provider = stubProvider({
    submit: () => {
      throw new Error("socket hang up");
    },
  });
  await submitted(root, provider);
  assert.equal(unsettledPaidJobs(root).count, 1, "listed before any sweep");
  const r = await resumePaidJobs(studio(root, provider));
  assert.deepEqual([r.unknown, r.resumed], [[ID], []]);
  assert.equal(provider.calls.submit.length, 1);
  assert.equal(replayLedger(readEvents(root)).unknownUsd, 0.8);
  patchJobRecord(root, IDS.takeId, {}, { locator: locator(root) }); // a current updatedAt
  const answer = { content: [{ type: "text", text: "{}" }] };
  const call = withPaidJobs(
    async () => answer,
    () => root,
  );
  assert.equal((await call("chat_read")).content.length, 1);
  assert.match((await call("art_quote")).content[1].text, /goblin\/idle\/t-001 \(\$0\.8\)/);
  assert.equal((await call("art_quote")).content.length, 1);
});

test("a video reserved and never sent gives its money back once no batch can still run", async () => {
  const root = store("ss-resume-reserved-");
  reserveOne(root);
  createJobRecord(root, {
    ...{ itemId: IDS.takeId, characterId: IDS.characterId, operationId: "op_1", kind: "take" },
    ...{ request: {}, ...newBilling({ estimatedUsd: 0.8, reservedUsd: 0.8 }) },
    locator: locator(root),
  });
  const s = studio(root, stubProvider());
  assert.deepEqual((await resumePaidJobs(s)).released, []);
  const now = () => Date.now() + STALE_RESERVED_MS + 1000;
  assert.deepEqual((await resumePaidJobs(s, { now })).released, [ID]);
  assert.deepEqual(kinds(root), ["reserved", "released"]);
  const rec = readTakeJob(root, IDS);
  assert.deepEqual([rec.jobState, rec.billingStatus, rec.lease], ["failed", "not-charged", null]);
});

test("an image with a RunComfy number is asked for by it, at most five times when that fails", async () => {
  const root = store("ss-resume-image-");
  mkdirSync(join(root, "jobs"), { recursive: true });
  const rec = createJobRecord(root, {
    ...{ itemId: "i-001", operationId: "op_i", kind: "image", request: { backend: "runcomfy" } },
    ...{ estimatedUsd: 0.1, reservedUsd: 0.1, resume: { opts: {}, perItemUsd: 0.1 } },
  });
  const state = { ...rec, jobState: "submitted", providerJobId: "req-1" };
  writeFileSync(join(root, "jobs", "i-001.json"), JSON.stringify(state));
  let asked = 0;
  const collect = async (r) => {
    assert.equal(r.providerJobId, "req-1");
    asked++;
    throw new Error("404");
  };
  const s = studio(root, stubProvider(), { collect });
  const tries = new Map();
  for (let i = 0; i < 7; i++) await resumePaidJobs(s, { tries });
  assert.equal(asked, 5);
});

test("two processes sweep one store at the same moment: one download, one charge", async (t) => {
  const provider = await fakeProvider();
  t.after(() => provider.close());
  const root = store("ss-resume-two-");
  await submitted(root, stubProvider(), deps(stubProvider()));
  Object.assign(provider, { pollMs: 300, video: { state: "succeeded" } });
  const at = Date.now() + 2500;
  const url = (f) => JSON.stringify(new URL(f, import.meta.url).href);
  const code = `Promise.all([import(${url("./sprite-studio-paid-resume.mjs")}), import(${url("./playdreams-mcp/studio-paid-testkit.mjs")})])
    .then(async ([m, kit]) => {
      await new Promise((r) => setTimeout(r, ${at} - Date.now()));
      const r = await m.resumePaidJobs({ root: ${JSON.stringify(root)}, cfg: {}, deps: kit.fakeStudioDeps() });
      await r.driving;
    });`;
  const sweep = () =>
    new Promise((resolve) => {
      const env = spawnEnvForTests(process.env);
      const child = spawn(process.execPath, ["-e", code], {
        env,
        stdio: "ignore",
        windowsHide: true,
      });
      child.once("exit", resolve);
    });
  assert.deepEqual(await Promise.all([sweep(), sweep()]), [0, 0]);
  assert.equal(readTakeJob(root, IDS).jobState, "succeeded");
  assert.deepEqual([provider.polls, provider.downloads], [1, 1]);
  assert.equal(kinds(root).filter((k) => k === "charged").length, 1);
});
