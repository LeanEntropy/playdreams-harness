// RunComfy token failover on the IMAGE backend (FLUX / edit models, jen-generate.mjs runRunComfy).
// Mock HTTP only — no paid call. The registry record must carry the slot NAME, never a value.

import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readEvents } from "./art-registry.mjs";
import { generate } from "./jen-generate.mjs";
import { enterBudgetProject } from "./lib/generator-spend-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";

enterBudgetProject(); // generate() holds every run to a real budget

const P = "rc-IMG-PRIMARY-01";
const S1 = "rc-IMG-SPARE1-02";
const S2 = "rc-IMG-SPARE2-03";
const CHAIN = [
  { slot: "primary", key: P },
  { slot: "spare1", key: S1 },
  { slot: "spare2", key: S2 },
];
const PNG = encodePng({ width: 2, height: 2, data: Buffer.alloc(16, 200) });

const notices = [];
const origError = console.error;
console.error = (...a) => notices.push(a.join(" "));
process.on("exit", () => {
  console.error = origError;
});

// submits: the HTTP status each successive submit answers (200 = accepted). poll: status of /status.
// result: the /result body (default: an image). pollStatus: what /status reports.
function rcFetch({ submits, poll = 200, result, pollStatus = "completed" }) {
  const calls = [];
  let n = 0;
  const fn = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, method: init.method ?? "GET", auth: init.headers?.Authorization });
    const json = (status, body) => ({
      ok: status < 400,
      status,
      json: async () => body,
      text: async () => JSON.stringify(body),
    });
    if (init.method === "POST") {
      const s = submits[Math.min(n++, submits.length - 1)];
      return s === 200 ? json(200, { request_id: `rq-${n}` }) : json(s, { detail: "refused" });
    }
    if (u.includes("/status")) return json(poll, { status: pollStatus });
    if (u.includes("/result")) return json(200, result ?? { output: { image: "http://img/p" } });
    return { ok: true, status: 200, arrayBuffer: async () => PNG };
  };
  fn.calls = calls;
  return fn;
}

async function run(fetch, { deps = {}, ...over } = {}) {
  const root = makeTempDir("rc-tok-img-");
  mkdirSync(join(root, "art"), { recursive: true });
  const res = await generate(
    {
      backend: "runcomfy",
      model: "blackforestlabs/flux-2/dev/text-to-image",
      apiBase: "http://rc",
      apiKey: P,
      apiKeys: CHAIN,
      size: "1024x1024",
      prompt: "a knight",
      outPath: join(root, "art", "out.png"),
      pricing: {},
      declaredUnitCostUsd: 0.03,
      noTaste: true,
      retryDelayMs: 0,
      repoRoot: root,
      ...over,
    },
    {
      fetch,
      appendCost: (row) => ({ ...row, eventId: "ev-1" }),
      appendRun: () => {},
      appendTelemetry: () => {},
      tasteFingerprint: "fp-1",
      now: () => "T",
      sleep: async () => {},
      ...deps,
    },
  );
  return { res, root };
}

const posts = (f) => f.calls.filter((c) => c.method === "POST");

test("image: 402 on the primary -> spare1 succeeds, polls use spare1, record says spare1", async () => {
  const f = rcFetch({ submits: [402, 200] });
  const { res, root } = await run(f);
  assert.equal(res.success, true);
  assert.deepEqual(
    posts(f).map((c) => c.auth),
    [`Bearer ${P}`, `Bearer ${S1}`],
  );
  const polls = f.calls.filter((c) => /\/requests\//.test(c.url));
  assert.ok(polls.length >= 2);
  for (const c of polls) assert.equal(c.auth, `Bearer ${S1}`, c.url);
  const ev = readEvents(root).events.find((e) => e.type === "created");
  assert.equal(ev.generator.tokenSlot, "spare1");
  const journal = JSON.stringify(readEvents(root).events);
  for (const k of [P, S1, S2]) assert.ok(!journal.includes(k), "no token value in the record");
});

test("image: 429 on the primary and spare1 -> spare2", async () => {
  const f = rcFetch({ submits: [429, 429, 200] });
  const { root } = await run(f);
  assert.deepEqual(
    posts(f).map((c) => c.auth),
    [`Bearer ${P}`, `Bearer ${S1}`, `Bearer ${S2}`],
  );
  const ev = readEvents(root).events.find((e) => e.type === "created");
  assert.equal(ev.generator.tokenSlot, "spare2");
});

test("image: 500 on the primary -> no failover to a spare", async () => {
  const f = rcFetch({ submits: [500] });
  await assert.rejects(run(f, { maxAttempts: 1 }), /HTTP 500/);
  assert.deepEqual(
    posts(f).map((c) => c.auth),
    [`Bearer ${P}`],
  );
});

test("image: a chain that refuses throughout is never retried on a refusing token", async () => {
  const f = rcFetch({ submits: [402, 402, 402] });
  await assert.rejects(run(f, { maxAttempts: 3 }), /HTTP 402/);
  assert.deepEqual(
    posts(f).map((c) => c.auth),
    [`Bearer ${P}`, `Bearer ${S1}`, `Bearer ${S2}`],
  );
});

test("image: accepted, then a failing poll -> no resubmit", async () => {
  const f = rcFetch({ submits: [200], poll: 429 });
  await assert.rejects(run(f, { maxAttempts: 3 }), /RunComfy status failed: HTTP 429/);
  assert.equal(posts(f).length, 1, "the accepted job was submitted once");
  for (const c of f.calls) assert.equal(c.auth, `Bearer ${P}`);
});

test("image: accepted on spare1, then a failed result -> submitted once, error names id + slot", async () => {
  const f = rcFetch({ submits: [402, 200], result: { status: "failed", error: { code: 3043 } } });
  await assert.rejects(run(f, { maxAttempts: 3 }), (e) => {
    assert.match(e.message, /RunComfy request rq-2 \(spare1 token\) was accepted and then failed/);
    assert.match(e.message, /Not resubmitted/);
    for (const k of [P, S1, S2]) assert.ok(!e.message.includes(k), "no token value in the error");
    return true;
  });
  assert.equal(posts(f).length, 2, "one refused submit, then ONE accepted submit, never resent");
  for (const c of f.calls.filter((c) => /\/requests\//.test(c.url)))
    assert.equal(c.auth, `Bearer ${S1}`, "polls use the submitting slot");
});

test("image: accepted, then timed out -> submitted once, error names id + slot", async () => {
  const f = rcFetch({ submits: [200], pollStatus: "in_queue" });
  let t = 0;
  const clock = () => {
    t += 1000;
    return t;
  };
  await assert.rejects(
    run(f, { maxAttempts: 3, timeoutMs: 5000, deps: { clock } }),
    /RunComfy request rq-1 \(primary token\) was accepted and then failed: .*timed out/,
  );
  assert.equal(posts(f).length, 1, "a timed-out paid job is never resubmitted");
});

test("image: a pre-acceptance 400 does not fail over and is not retried", async () => {
  const f = rcFetch({ submits: [400, 200] });
  await assert.rejects(
    run(f, { maxAttempts: 3 }),
    /RunComfy submit \(primary token\) failed: HTTP 400/,
  );
  assert.deepEqual(
    posts(f).map((c) => c.auth),
    [`Bearer ${P}`],
  );
});

test("image: the primary alone (no spares) behaves as before and records primary", async () => {
  const f = rcFetch({ submits: [200] });
  const { root } = await run(f, { apiKeys: undefined });
  assert.equal(posts(f).length, 1);
  const ev = readEvents(root).events.find((e) => e.type === "created");
  assert.equal(ev.generator.tokenSlot, "primary");
});

test("image: nothing logged names a token value", () => {
  assert.ok(notices.some((n) => /trying spare1/.test(n)));
  for (const n of notices) for (const k of [P, S1, S2]) assert.ok(!n.includes(k));
});
