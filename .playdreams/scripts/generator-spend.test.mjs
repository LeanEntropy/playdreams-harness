// The spending cap lives in the generator: whatever route imports generate(), nothing paid is sent
// unless the owner's limits admit it. The network is stubbed throughout.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { admitSpend, SPEND_ITEM_ENV, trackBilling } from "./generator-spend.mjs";
import { PRICING } from "./jen-config.mjs";
import { generate } from "./jen-generate.mjs";
import { spawn } from "./lib/env-child.mjs";
import {
  enterBudgetProject,
  holdItem,
  ROOMY,
  withHeldItem,
} from "./lib/generator-spend-testkit.mjs";
import { encodePng } from "./png-codec.mjs";
import { readEvents, replayLedger } from "./sprite-studio-ledger.mjs";
import { storeRoot } from "./sprite-studio-paths.mjs";

const PNG = encodePng({ width: 1, height: 1, data: Buffer.from([1, 2, 3, 255]) });
const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const REQS = {
  openai: { backend: "openai", model: "gpt-image-2.5-flare", quality: "low" },
  google: { backend: "google", model: "gemini-3-pro-image" },
  runcomfy: { backend: "runcomfy", model: "blackforestlabs/flux-2/dev/text-to-image" },
};

/** generate() with a stub provider; `posts` counts what would have been paid calls. */
async function run(backend, over = {}, answer = null) {
  let posts = 0;
  const rows = [];
  const fetch = async (url, init) => {
    if (init?.method === "POST") {
      posts++;
      if (answer) return answer();
      if (backend === "openai") return ok({ data: [{ b64_json: PNG.toString("base64") }] });
      if (backend === "google")
        return ok({
          candidates: [{ content: { parts: [{ inline_data: { data: PNG.toString("base64") } }] } }],
        });
      return ok({ request_id: "r-1" });
    }
    if (String(url).endsWith("/status")) return ok({ status: "completed" });
    if (String(url).endsWith("/result")) return ok({ output: { image: "http://img/p" } });
    return { ok: true, arrayBuffer: async () => PNG };
  };
  const req = {
    prompt: "x",
    size: "1024x1024",
    outPath: "/x.png",
    apiKey: "k",
    pricing: PRICING,
    noTaste: true,
  };
  let error = null;
  try {
    await generate(
      { ...req, ...REQS[backend], ...over },
      {
        fetch,
        writeFile: async () => {},
        appendCost: (r) => rows.push(r),
        appendRun: () => {},
        appendTelemetry: () => {},
        sleep: async () => {},
      },
    );
  } catch (e) {
    error = e;
  }
  return { posts, error, rows };
}
const http = (status) => () => ({ ok: false, status, text: async () => "no" });
const events = () => readEvents(storeRoot(process.cwd()));
const kinds = () => events().map((e) => e.kind);

for (const backend of Object.keys(REQS)) {
  test(`${backend}: a $0 cap, or no budget at all, means no paid call`, async () => {
    for (const cap of [
      { perRunUsd: 0 },
      { perDayUsd: 0 },
      { monthlyBudgetUsd: 0 },
      { perModelMonthlyUsd: { [REQS[backend].model]: 0 } },
    ]) {
      enterBudgetProject(cap);
      const r = await run(backend);
      assert.equal(r.posts, 0, JSON.stringify(cap));
      assert.match(r.error.code, /BUDGET|APPROVAL/, JSON.stringify(cap));
      assert.equal(replayLedger(events()).totalAgainstCap, 0);
    }
    enterBudgetProject(null);
    const none = await run(backend);
    assert.deepEqual([none.posts, none.error.code], [0, "BUDGET_NOT_SET"]);
  });

  test(`${backend}: within the cap it runs and settles one charge`, async () => {
    enterBudgetProject();
    const r = await run(backend);
    assert.equal(r.error, null);
    assert.equal(r.posts, 1);
    assert.deepEqual(kinds(), ["reserved", "submitted", "charged"]);
    assert.ok(replayLedger(events()).chargedUsd > 0);
  });
}

test("nothing the caller passes loosens the cap", async () => {
  enterBudgetProject({ perRunUsd: 0 });
  for (const over of [
    { approved: true },
    { alreadyChecked: true },
    { pricing: { "gpt-image-2.5-flare": { "1024x1024": { low: 0 } } } },
    { declaredUnitCostUsd: 0 },
  ])
    assert.equal((await run("openai", over)).posts, 0, JSON.stringify(over));
});

test("a job above the approval line, or with no known price, is refused", async () => {
  enterBudgetProject({ ...ROOMY, requireApprovalAboveUsd: 0.1 });
  const dear = await run("openai", { quality: "max" });
  assert.deepEqual([dear.posts, dear.error.code], [0, "APPROVAL_REQUIRED"]);
  const auto = await run("openai", { quality: undefined });
  assert.equal(auto.posts, 0, "an unset quality is priced at the dearest tier");
  const unknown = await run("openai", { model: "no-such-model", declaredUnitCostUsd: 0.001 });
  assert.deepEqual([unknown.posts, unknown.error.code], [0, "UNPRICED_MODEL"]);
});

test("a held reservation is drawn once, adds no charge, and cannot be made up", async () => {
  enterBudgetProject();
  const LOW = { ...REQS.openai, size: "1024x1024" };
  await withHeldItem(0.01, LOW, async () => {
    const first = await run("openai");
    assert.equal(first.error, null);
    assert.deepEqual(kinds(), ["reserved", "drawn"], "the holder settles it, not the generator");
    assert.equal(replayLedger(events()).totalAgainstCap, 0.01);
    const second = await run("openai");
    assert.deepEqual([second.posts, second.error.code], [0, "RESERVATION_INVALID"]);
  });
  for (const made of ["op_made/i-001", "nonsense", "true", "1"]) {
    process.env[SPEND_ITEM_ENV] = made;
    const r = await run("openai");
    assert.deepEqual([r.posts, r.error.code], [0, "RESERVATION_INVALID"], made);
  }
  delete process.env[SPEND_ITEM_ENV];
});

test("a failure costs $0 only when the provider cannot have billed it", async () => {
  const cases = [
    ["refused", http(400), 0, "released"],
    ["accepted, no image", () => ok({ data: [] }), undefined, "submitted"],
    [
      "unreadable answer",
      () => ({ ok: true, status: 200, json: async () => JSON.parse("<") }),
      undefined,
      "submitted",
    ],
    ...[401, 402, 403, 404, 422, 429].map((s) => [`HTTP ${s}`, http(s), 0, "released"]),
    ...[500, 502, 503, 408, 409].map((s) => [`HTTP ${s}`, http(s), undefined, "submitted"]),
    [
      "no answer",
      () => {
        throw new Error("socket hang up");
      },
      undefined,
      "submitted",
    ],
  ];
  for (const [name, answer, actual, last] of cases) {
    enterBudgetProject();
    const r = await run("openai", {}, answer);
    assert.ok(r.error, name);
    assert.equal(r.rows[0].actualCostUsd, actual, name);
    assert.equal(kinds().at(-1), last, name);
    assert.equal(replayLedger(events()).totalAgainstCap > 0, actual !== 0, name);
  }
});

test("a connection that was never made is not billed", async () => {
  const t = trackBilling(async () => {
    throw Object.assign(new Error("fetch failed"), { cause: { code: "ECONNREFUSED" } });
  });
  await assert.rejects(t.fetch("http://x", { method: "POST" }));
  assert.equal(t.seen.status, "released");
});

test("a refusal after a call that may have run does not make it free", async () => {
  const answers = [http(500)(), http(401)()];
  const t = trackBilling(async () => answers.shift());
  for (let i = 0; i < 2; i++) await t.fetch("http://x", { method: "POST" });
  assert.equal(t.seen.status, "unknown");
});

test("n is a whole number from 1, and only OpenAI is charged for more than one", async () => {
  for (const backend of Object.keys(REQS))
    for (const n of [0, 0.5, -1, Number.NaN, Number.POSITIVE_INFINITY, "2"]) {
      enterBudgetProject();
      const r = await run(backend, { n });
      assert.deepEqual([r.posts, r.error?.code], [0, "BAD_FIELD"], `${backend} ${n}`);
      await withHeldItem(1, { ...REQS[backend], size: "1024x1024" }, async () =>
        assert.equal((await run(backend, { n })).posts, 0, `held ${backend} ${n}`),
      );
    }
  const reserved = async (backend, n) => {
    enterBudgetProject();
    const r = await run(backend, { n });
    assert.equal(r.error, null);
    return [events()[0].usd, r.rows[0].estCostUsd];
  };
  const [one] = await reserved("openai", 1);
  assert.deepEqual(await reserved("openai", 3), [one * 3, one * 3]);
  assert.deepEqual(await reserved("google", 3), await reserved("google", 1));
  assert.deepEqual(await reserved("runcomfy", 3), await reserved("runcomfy", 1));
});

test("a held reservation pays only for the exact call it was made for", async () => {
  enterBudgetProject();
  const req = { ...REQS.openai, size: "1024x1024" };
  for (const over of [
    { quality: "medium" },
    { model: "gpt-image-2.5-sunburst" },
    { model: "no-such-model" },
    { size: "1024x1536" },
    { n: 2 },
    { ...REQS.google },
    { ...REQS.runcomfy },
  ])
    await withHeldItem(0.25, req, async () => {
      const r = await run("openai", over);
      assert.deepEqual([r.posts, r.error?.code], [0, "RESERVATION_INVALID"], JSON.stringify(over));
    });
  // A price the table lacks counts only when a human approved it for that model.
  const odd = { ...req, model: "no-such-model" };
  process.env[SPEND_ITEM_ENV] = holdItem(process.cwd(), 0.25, odd, { approved: false });
  const unapproved = await run("openai", { model: "no-such-model", declaredUnitCostUsd: 0.01 });
  delete process.env[SPEND_ITEM_ENV];
  assert.deepEqual([unapproved.posts, unapproved.error?.code], [0, "RESERVATION_INVALID"]);
  await withHeldItem(0.25, odd, async () =>
    assert.equal((await run("openai", { model: "no-such-model" })).posts, 1),
  );
});

test("the generator's own reservation cannot pay for a second call", async () => {
  enterBudgetProject();
  await run("openai", {}, () => {
    throw new Error("socket hang up"); // left unresolved, so it is still in the ledger as held
  });
  const [own] = events();
  process.env[SPEND_ITEM_ENV] = `${own.op}/${own.items[0]}`;
  const again = await run("openai");
  delete process.env[SPEND_ITEM_ENV];
  assert.deepEqual([again.posts, again.error?.code], [0, "RESERVATION_INVALID"]);
});

test("the budget is the installed project's, wherever the caller stands", () => {
  enterBudgetProject();
  const request = { ...REQS.openai, provider: "openai", size: "1024x1024" };
  // Outside the test runner: another project's roomy budget is not used.
  assert.throws(() => admitSpend(request, { env: {} }), { code: "WORKDIR_MISMATCH" });
  // The test exception needs a stubbed network, so the variable alone spends nothing.
  assert.throws(() => admitSpend(request, { env: { NODE_TEST_CONTEXT: "1" } }), {
    code: "BUDGET_NOT_SET",
  });
  assert.equal(existsSync(storeRoot(process.cwd())), false);
});

test("a RunComfy model the harness does not list has no known price", async () => {
  enterBudgetProject();
  const r = await run("runcomfy", { model: "some/video-model" });
  assert.deepEqual([r.posts, r.error?.code], [0, "UNPRICED_MODEL"]);
});

test("processes racing for the last of the cap: only what fits is admitted", async () => {
  const root = enterBudgetProject({ perDayUsd: 0.012 }); // two images at $0.00588
  const mod = new URL("./generator-spend.mjs", import.meta.url).href;
  const code = `import(${JSON.stringify(mod)}).then((m) => m.admitSpend(
    { provider: "openai", model: "gpt-image-2.5-flare", quality: "low", size: "1024x1024" },
    { stubbed: true })).then(() => console.log("in"), (e) => console.log(e.code))`;
  const one = () =>
    new Promise((done) => {
      const child = spawn(process.execPath, ["-e", code], { cwd: root, windowsHide: true });
      let out = "";
      child.stdout.on("data", (c) => {
        out += c;
      });
      child.on("close", () => done(out.trim()));
    });
  const got = await Promise.all(Array.from({ length: 5 }, one));
  assert.ok(got.filter((x) => x === "in").length <= 2, got.join(" "));
  assert.ok(got.includes("in"), got.join(" "));
  assert.ok(replayLedger(events()).totalAgainstCap <= 0.012);
});
