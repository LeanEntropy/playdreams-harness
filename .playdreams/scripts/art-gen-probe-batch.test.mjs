// --probe-live is part of the job's money (quote, approval, reservation), and --batch entries take
// jen-generate-cli's `n` as an alias of `count`; `workflow` is refused with a reason.
import assert from "node:assert/strict";
import { test } from "node:test";
import { EXIT, run } from "./art-gen.mjs";
import { LIVE_PROBE_SIZE } from "./art-gen-job-plan.mjs";
import { LIVE_PROBE_SIZE as CLI_PROBE_SIZE } from "./jen-generate-cli.mjs";
import { JEN, jobRig, setLimits } from "./lib/art-gen-job-testkit.mjs";

const FLUX = ["--backend", "runcomfy", "--model", "blackforestlabs/flux-2/dev/text-to-image"];
const quote = async (r, extra) =>
  (await run(["quote", "--prompt", "a hero", ...extra], { env: JEN, ...r.deps() })).out;

test("a job with --probe-live quotes more than the same job without it", async () => {
  const r = jobRig();
  const plain = await quote(r, FLUX);
  const probed = await quote(r, [...FLUX, "--probe-live"]);
  assert.ok(probed.usd > plain.usd, `${probed.usd} > ${plain.usd}`);
  assert.equal(Number((probed.usd - plain.usd).toFixed(6)), probed.probeUsd);
  assert.equal(plain.probeUsd, undefined);
  // openai skips the live stage (no queue): the probe costs nothing there.
  const gpt = ["--model", "gpt-image-2.5-flare", "--quality", "low"];
  assert.equal((await quote(r, [...gpt, "--probe-live"])).usd, (await quote(r, gpt)).usd);
  assert.equal(LIVE_PROBE_SIZE, CLI_PROBE_SIZE, "priced at the size the CLI really probes with");
});

test("the probe can tip a job over the approval threshold", async () => {
  const r = jobRig();
  // The mock CLI stands in for the provider; the backend only needs to read as configured.
  r.studio.cfg = {
    ...r.studio.cfg,
    secretsPresent: { ...r.studio.cfg?.secretsPresent, runcomfy: true },
  };
  const plain = await quote(r, FLUX);
  const probed = await quote(r, [...FLUX, "--probe-live"]);
  setLimits(r.repoRoot, { requireApprovalAboveUsd: (plain.usd + probed.usd) / 2 });
  const gen = (extra) =>
    run(["generate", "--prompt", "a hero", ...FLUX, ...extra], { env: JEN, ...r.deps() });
  const withProbe = await gen(["--probe-live"]);
  assert.equal(withProbe.code, EXIT.APPROVAL_REQUIRED, JSON.stringify(withProbe.out));
  assert.equal(withProbe.out.quote.usd, probed.usd);
  const without = await gen([]);
  assert.notEqual(without.code, EXIT.APPROVAL_REQUIRED, "the same job without the probe is under");
});

test("--batch entries: n is an alias of count, a conflict and workflow are refused", async () => {
  const r = jobRig();
  const batch = async (items) => {
    r.file("roster.json", JSON.stringify(items));
    return (await run(["quote", "--batch", "roster.json"], { env: JEN, ...r.deps() })).out;
  };
  const one = { prompt: "a sword", model: "gpt-image-2.5-flare", quality: "low", out: "art/s.png" };
  assert.equal((await batch([{ ...one, n: 3 }])).count, 3);
  assert.equal((await batch([{ ...one, count: 2 }])).count, 2);
  assert.equal((await batch([{ ...one, n: 2, count: 2 }])).count, 2, "the same value is fine");
  const clash = await batch([{ ...one, n: 2, count: 3 }]);
  assert.equal(clash.code, "BAD_FIELD");
  assert.match(clash.error, /n and count .* differ \(2 vs 3\)/);
  const wf = await batch([{ ...one, workflow: "wf.json" }]);
  assert.equal(wf.code, "BAD_FIELD");
  assert.match(wf.error, /workflow .* not supported by art-gen yet/);
});
