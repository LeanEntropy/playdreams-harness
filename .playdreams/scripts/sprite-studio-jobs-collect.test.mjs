// The provider request-id receipt and restart collection: the id is on disk the moment the
// provider accepts, and a restart collects BY THAT ID — never by submitting again.

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { EXIT, run } from "./art-gen.mjs";
import { generate } from "./jen-generate.mjs";
import { discPng, JEN, jobRig } from "./lib/art-gen-job-testkit.mjs";
import { gitWorktrees } from "./lib/art-write-testkit.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import { enterBudgetProject } from "./lib/generator-spend-testkit.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { emitAcceptedLine, parseAcceptedLine } from "./runcomfy-poll.mjs";
import { listImages } from "./sprite-studio-collection.mjs";
import { RECEIPT_AUDIT, recordAccepted } from "./sprite-studio-image-item.mjs";
import { spawnGenerateCli } from "./sprite-studio-image-run.mjs";
import { collectAcceptedJobs, runcomfyCollector } from "./sprite-studio-jobs-collect.mjs";
import { readEvents } from "./sprite-studio-ledger.mjs";
import { STORE_REL } from "./sprite-studio-paths.mjs";

enterBudgetProject(); // generate() holds every run to a real budget

const FLUX = ["--backend", "runcomfy", "--model", "blackforestlabs/flux-2/dev/text-to-image"];
const LATER = () => Date.now() + 3_600_000; // past every lease the crashed run held

/**
 * A rig whose generator CLI dies mid-call: it reports the receipt (or not), then the disk is put
 * back exactly as it stood at that moment, as if the process had been killed there.
 */
async function crashAfterAccept({ receipt = true } = {}) {
  const r = jobRig();
  r.studio.cfg = {
    ...r.studio.cfg,
    secretsPresent: { ...r.studio.cfg?.secretsPresent, runcomfy: true },
  };
  let spawns = 0;
  let snapshot = null;
  const jobFile = join(r.studio.root, "jobs", "i-001.json");
  r.studio.runCli = async (x) => {
    spawns++;
    if (receipt) x.onAccepted?.({ backend: "runcomfy", requestId: "rq-77", tokenSlot: "spare1" });
    snapshot = readFileSync(jobFile, "utf8");
    throw new Error("the process died here");
  };
  const out = await run(["generate", "--prompt", "a hero", ...FLUX, "--out", "art/hero.png"], {
    env: JEN,
    ...r.deps(),
  });
  writeFileSync(jobFile, snapshot); // the crash: nothing after the receipt ever landed
  return { r, out, jobFile, spawns: () => spawns };
}

test("crash after accept: the provider id is on disk, and a restart collects it without resubmitting", async () => {
  const { r, jobFile, spawns } = await crashAfterAccept();
  const rec = JSON.parse(readFileSync(jobFile, "utf8"));
  assert.equal(rec.jobState, "submitted");
  assert.equal(rec.providerJobId, "rq-77");
  assert.equal(rec.tokenSlot, "spare1");
  const asked = [];
  const results = await collectAcceptedJobs(r.studio.root, {
    now: LATER,
    collect: async (job) => {
      asked.push(job.providerJobId);
      return { state: "completed", bytes: discPng() };
    },
  });
  assert.deepEqual(asked, ["rq-77"], "collected by the stored id, once");
  assert.equal(spawns(), 1, "never resubmitted");
  assert.equal(results[0].action, "collected", JSON.stringify(results));
  const after = JSON.parse(readFileSync(jobFile, "utf8"));
  assert.equal(after.jobState, "succeeded");
  assert.equal(after.billingStatus, "charged");
  const [img] = listImages(r.studio.root).images;
  assert.equal(img.imageId, "i-001");
  assert.equal(img.generation.prompt, "a hero");
  assert.ok(readEvents(r.studio.root).some((e) => e.kind === "charged" && e.item === "i-001"));
  // A second sweep finds nothing open: collection is idempotent.
  assert.deepEqual(
    await collectAcceptedJobs(r.studio.root, { now: LATER, collect: () => assert.fail() }),
    [],
  );
});

test("without the receipt the id is lost: the same crash stays manual reconciliation (the gap)", async () => {
  const { r, jobFile } = await crashAfterAccept({ receipt: false });
  assert.equal(JSON.parse(readFileSync(jobFile, "utf8")).providerJobId, null);
  const results = await collectAcceptedJobs(r.studio.root, {
    now: LATER,
    collect: () => assert.fail("nothing to collect by"),
  });
  assert.equal(results[0].jobState, "submitted-without-job-id");
  assert.equal(results[0].action, "manual-reconciliation");
});

test("still running at the provider: left submitted; a provider failure goes to a human, never retried", async () => {
  const pending = await crashAfterAccept();
  const p = await collectAcceptedJobs(pending.r.studio.root, {
    now: LATER,
    collect: async () => ({ state: "pending" }),
  });
  assert.equal(p[0].action, "pending-at-provider");
  const rec = JSON.parse(readFileSync(pending.jobFile, "utf8"));
  assert.equal(rec.jobState, "submitted");
  assert.equal(rec.lease, null);
  const failed = await crashAfterAccept();
  const f = await collectAcceptedJobs(failed.r.studio.root, {
    now: LATER,
    collect: async () => ({ state: "failed", reason: "RunComfy job failed (3043)" }),
  });
  assert.equal(f[0].action, "manual-reconciliation");
  assert.equal(
    JSON.parse(readFileSync(failed.jobFile, "utf8")).jobState,
    "provider-failed-unknown",
  );
  assert.equal(failed.spawns(), 1);
});

test("a dry run reports what it would collect and changes nothing", async () => {
  const { r, jobFile } = await crashAfterAccept();
  const before = readFileSync(jobFile, "utf8");
  const d = await collectAcceptedJobs(r.studio.root, {
    now: LATER,
    dryRun: true,
    collect: () => assert.fail(),
  });
  assert.equal(d[0].action, "would-collect");
  assert.equal(JSON.parse(readFileSync(jobFile, "utf8")).jobState, JSON.parse(before).jobState);
});

test("the RunComfy collector only reads (GET), with the token of the slot that submitted", async () => {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({
      url: String(url),
      method: init.method ?? "GET",
      auth: init.headers?.Authorization,
    });
    if (String(url).endsWith("/status"))
      return { ok: true, json: async () => ({ status: "completed" }) };
    if (String(url).endsWith("/result"))
      return { ok: true, json: async () => ({ output: { image: "http://img/x.png" } }) };
    return { ok: true, arrayBuffer: async () => discPng() };
  };
  const chain = [
    { slot: "primary", key: "k0" },
    { slot: "spare1", key: "k1" },
  ];
  const got = await runcomfyCollector({ chain, fetch, apiBase: "http://rc" })({
    providerJobId: "rq-5",
    tokenSlot: "spare1",
  });
  assert.equal(got.state, "completed");
  assert.ok(
    calls.every((c) => c.method === "GET"),
    JSON.stringify(calls),
  );
  assert.equal(calls[0].url, "http://rc/requests/rq-5/status");
  assert.equal(calls[0].auth, "Bearer k1");
});

test("generate(runcomfy) hands the request id to onAccepted before it polls", async () => {
  const order = [];
  const fetch = async (url, init = {}) => {
    const u = String(url);
    if (init.method === "POST") {
      order.push("submit");
      return { ok: true, status: 200, json: async () => ({ request_id: "req-1" }) };
    }
    if (u.includes("/status")) {
      order.push("poll");
      return { ok: true, json: async () => ({ status: "completed" }) };
    }
    if (u.includes("/result"))
      return { ok: true, json: async () => ({ output: { image: "http://i" } }) };
    return { ok: true, arrayBuffer: async () => Buffer.from([0x89, 0x50, 0x4e, 0x47]) };
  };
  await generate(
    {
      backend: "runcomfy",
      model: "blackforestlabs/flux-2/dev/text-to-image",
      size: "1024x1024",
      outPath: "/tmp/x.png",
      apiBase: "http://rc",
      apiKey: "k",
      pricing: {},
    },
    {
      fetch,
      onAccepted: (r) => order.push(`accepted:${r.requestId}:${r.tokenSlot}`),
      writeFile: async () => {},
      appendCost: () => {},
      appendRun: () => {},
      appendTelemetry: () => {},
      recordArt: () => ({}),
      sleep: async () => {},
      now: () => "T",
    },
  );
  assert.deepEqual(order.slice(0, 3), ["submit", "accepted:req-1:primary", "poll"]);
});

test("the spawn seam turns a receipt line, even split across chunks, into onAccepted while the CLI runs", async () => {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  let env = null;
  const seen = [];
  const p = spawnGenerateCli({
    argv: [],
    cwd: ".",
    spawnFn: (_bin, _args, o) => {
      env = o.env;
      return child;
    },
    onAccepted: (r) => seen.push(r),
  });
  let line = "";
  emitAcceptedLine({ backend: "runcomfy", requestId: "rq-3", tokenSlot: "primary" }, (t) => {
    line = `${t}\n`;
  });
  child.stderr.emit("data", "[jen-generate] working\n" + line.slice(0, 10));
  assert.equal(seen.length, 0, "half a line is not a receipt");
  child.stderr.emit("data", line.slice(10));
  assert.deepEqual(seen, [{ backend: "runcomfy", requestId: "rq-3", tokenSlot: "primary" }]);
  child.stdout.emit("data", "[]");
  child.emit("close", 0);
  await p;
  assert.equal(env.PD_ACCEPT_RECEIPT, "1");
  assert.equal(parseAcceptedLine("[pd-accepted] not json"), null);
});

test("an art-gen run that completes normally still ends succeeded (the receipt does not disturb it)", async () => {
  const r = jobRig();
  const base = r.studio.runCli;
  r.studio.runCli = async (x) => {
    x.onAccepted?.({ backend: "openai", requestId: "rq-ok", tokenSlot: null });
    return base(x);
  };
  const out = await run(
    ["generate", "--prompt", "p", "--model", "gpt-image-2.5-flare", "--quality", "low"],
    {
      env: JEN,
      ...r.deps(),
    },
  );
  assert.equal(out.code, EXIT.OK, JSON.stringify(out.out));
  const rec = JSON.parse(readFileSync(join(r.studio.root, "jobs", "i-001.json"), "utf8"));
  assert.equal(rec.jobState, "succeeded");
  assert.equal(rec.providerJobId, "rq-ok");
});

/** A crash whose disk is NOT restored: the run itself closed the record timed-out-unknown. */
async function timedOutWithId() {
  const r = jobRig();
  r.studio.cfg = {
    ...r.studio.cfg,
    secretsPresent: { ...r.studio.cfg?.secretsPresent, runcomfy: true },
  };
  r.studio.runCli = async (x) => {
    x.onAccepted?.({ backend: "runcomfy", requestId: "rq-9", tokenSlot: "primary" });
    throw new Error("RunComfy poll timed out");
  };
  await run(["generate", "--prompt", "a hero", ...FLUX, "--out", "art/hero.png"], {
    env: JEN,
    ...r.deps(),
  });
  return { r, jobFile: join(r.studio.root, "jobs", "i-001.json") };
}

test("a timed-out job that holds its request id is collected, and lands at its --out", async () => {
  const { r, jobFile } = await timedOutWithId();
  const rec = JSON.parse(readFileSync(jobFile, "utf8"));
  assert.equal(rec.jobState, "timed-out-unknown");
  assert.equal(rec.providerJobId, "rq-9");
  assert.ok(!existsSync(join(r.repoRoot, "art/hero.png")));
  const res = await collectAcceptedJobs(r.studio.root, {
    now: LATER,
    collect: async () => ({ state: "completed", bytes: discPng() }),
  });
  assert.equal(res[0].action, "collected", JSON.stringify(res));
  assert.equal(res[0].out, "art/hero.png");
  assert.equal(JSON.parse(readFileSync(jobFile, "utf8")).jobState, "succeeded");
  assert.ok(existsSync(join(r.repoRoot, "art/hero.png")), "copied to the item's --out");
});

test("a dry run is fully read-only: no lease cleared, no demotion, no lock, no file touched", async () => {
  const { r, jobFile } = await crashAfterAccept({ receipt: false });
  // A dead lease on a submitting record: a real sweep clears it and demotes the record.
  const rec = JSON.parse(readFileSync(jobFile, "utf8"));
  rec.lease = { owner: "dead", expiresAt: 1 };
  writeFileSync(jobFile, JSON.stringify(rec));
  const snap = () =>
    readdirSync(join(r.studio.root, "jobs"))
      .map((f) => `${f}:${readFileSync(join(r.studio.root, "jobs", f), "utf8")}`)
      .join("\n");
  const before = snap();
  const d = await collectAcceptedJobs(r.studio.root, {
    now: LATER,
    dryRun: true,
    collect: () => assert.fail(),
  });
  assert.equal(d[0].jobState, "submitted-without-job-id", "reports what it WOULD do");
  assert.equal(snap(), before, "nothing under jobs/ changed");
});

test("the state is re-checked under the lease: a record finished meanwhile is not collected", async () => {
  const { r, jobFile } = await crashAfterAccept();
  const res = await collectAcceptedJobs(r.studio.root, {
    now: LATER,
    beforeLease: () => {
      const rec = JSON.parse(readFileSync(jobFile, "utf8"));
      writeFileSync(jobFile, JSON.stringify({ ...rec, jobState: "succeeded", rev: rec.rev + 1 }));
    },
    collect: () => assert.fail("a finished record must not be fetched"),
  });
  assert.equal(res[0].action, "skipped", JSON.stringify(res));
  assert.equal(JSON.parse(readFileSync(jobFile, "utf8")).lease, null, "the lease is released");
});

test("an error settling one record releases its lease and is reported, never thrown", async () => {
  const { r, jobFile } = await crashAfterAccept();
  // A stored request whose source image is gone: planFor() in settle() throws NOT_FOUND.
  const stored = JSON.parse(readFileSync(jobFile, "utf8"));
  stored.resume.opts.fromImageId = "i-099";
  writeFileSync(jobFile, JSON.stringify(stored));
  const res = await collectAcceptedJobs(r.studio.root, {
    now: LATER,
    collect: async () => ({ state: "completed", bytes: discPng() }),
  });
  assert.equal(res[0].action, "error", JSON.stringify(res));
  assert.ok(res[0].reason);
  const rec = JSON.parse(readFileSync(jobFile, "utf8"));
  assert.equal(rec.lease, null);
  assert.equal(rec.jobState, "submitted", "left for the next sweep");
});

test("a failed request-id write is retried with backoff; exhausted, it leaves an audit line", async () => {
  const r = jobRig();
  const root = r.studio.root;
  let calls = 0;
  const waits = [];
  const flaky = () => {
    calls++;
    if (calls < 3) throw Object.assign(new Error("lock busy"), { code: "LOCK_BUSY" });
  };
  const sleep = async (ms) => waits.push(ms);
  const rq = { backend: "runcomfy", requestId: "rq-1", tokenSlot: "primary" };
  assert.equal(await recordAccepted(root, "i-001", rq, undefined, { mark: flaky, sleep }), true);
  assert.equal(calls, 3);
  assert.deepEqual(waits, [50, 100]);
  const never = () => {
    throw Object.assign(new Error("lock busy"), { code: "LOCK_BUSY" });
  };
  const ok = await recordAccepted(root, "i-002", { ...rq, requestId: "rq-2" }, undefined, {
    mark: never,
    sleep,
    attempts: 3,
  });
  assert.equal(ok, false);
  const audit = readFileSync(join(root, "jobs", RECEIPT_AUDIT), "utf8")
    .trim()
    .split("\n");
  const line = JSON.parse(audit.at(-1));
  assert.equal(line.imageId, "i-002");
  assert.equal(line.requestId, "rq-2");
  assert.match(line.error, /LOCK_BUSY/);
});

test("collecting a timed-out record leaves exactly one charge for it in the ledger", async () => {
  const { r } = await timedOutWithId();
  await collectAcceptedJobs(r.studio.root, {
    now: LATER,
    collect: async () => ({ state: "completed", bytes: discPng() }),
  });
  const charged = readEvents(r.studio.root).filter(
    (e) => e.kind === "charged" && e.item === "i-001",
  );
  assert.equal(charged.length, 1, JSON.stringify(charged));
});

test("the --out copy only goes to a live working copy of this project; anything else is refused", async () => {
  const { r } = await timedOutWithId();
  const L = gitWorktrees();
  // A copy of the crashed run's store, mounted in L.main, its record pointing the copy at `root`.
  const collectInto = async (targetRoot) => {
    rmSync(join(L.main, STORE_REL), { recursive: true, force: true });
    cpSync(r.studio.root, join(L.main, STORE_REL), { recursive: true });
    const jobFile = join(L.main, STORE_REL, "jobs", "i-001.json");
    const rec = JSON.parse(readFileSync(jobFile, "utf8"));
    rec.resume.targetRoot = targetRoot;
    writeFileSync(jobFile, JSON.stringify(rec));
    const res = await collectAcceptedJobs(join(L.main, STORE_REL), {
      now: LATER,
      collect: async () => ({ state: "completed", bytes: discPng() }),
    });
    return { res: res[0], rec: JSON.parse(readFileSync(jobFile, "utf8")) };
  };
  // A worktree removed since the run: its path must not be recreated.
  L.git(L.main, "worktree", "remove", "--force", L.b);
  const arbitrary = makeTempDir("collect-arbitrary-");
  for (const [what, root] of [
    ["removed worktree", L.b],
    ["foreign repository", L.foreign],
    ["arbitrary directory", arbitrary],
  ]) {
    const { res, rec } = await collectInto(root);
    assert.equal(res.action, "collected", `${what}: ${JSON.stringify(res)}`);
    assert.equal(res.out, null, `${what}: no copy`);
    assert.match(res.error ?? "", /WORKDIR_|working copy|repository/, what);
    assert.equal(rec.jobState, "succeeded", `${what}: the image stays stored`);
    assert.equal(existsSync(join(root, "art")), false, `${what}: no directory created`);
  }
  assert.equal(existsSync(L.b), false, "the removed worktree was not recreated");
  const ok = await collectInto(L.a);
  assert.equal(ok.res.out, "art/hero.png", JSON.stringify(ok.res));
  assert.ok(existsSync(join(L.a, "art", "hero.png")), "a live working copy still gets the copy");
});

test("without a studio folder the command says so instead of reporting nothing to do", () => {
  const dir = makeTempDir("collect-none-");
  const cli = fileURLToPath(new URL("./sprite-studio-jobs-collect.mjs", import.meta.url));
  const o = { cwd: dir, encoding: "utf8", windowsHide: true, env: spawnEnvForTests() };
  for (const args of [[], ["--root", "nowhere"]]) {
    const r = spawnSync(process.execPath, [cli, ...args], o);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /no Art Studio folder at .*nothing was checked.*--root/);
    assert.equal(r.stdout, "");
  }
});
