// Who sets the price and the limits. A declared price never undercuts the catalogue; a job that
// carries --allow-unpriced-spend always needs a human; the limits come from the project config,
// and an env var can only tighten them. Mock CLI, no paid call.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { test } from "node:test";
import { EXIT, run, usdText } from "./art-gen.mjs";
import { JEN, jobRig, setLimits } from "./lib/art-gen-job-testkit.mjs";
import { readEvents } from "./sprite-studio-ledger.mjs";

const LOW = ["--prompt", "a lamp", "--model", "gpt-image-2.5-flare", "--quality", "low"];
const UNPRICED = ["--prompt", "a lamp", "--model", "gpt-image-2.5-flare", "--quality", "auto"];

function tty(typed) {
  const stdin = Readable.from([`${typed}\n`]);
  stdin.isTTY = true;
  const stdout = new Writable({ write: (_c, _e, cb) => cb() });
  stdout.isTTY = true;
  return { stdin, stdout };
}

test("a declared price under the catalogue price is ignored", async () => {
  const r = jobRig();
  const plain = await run(["quote", ...LOW], { env: JEN, ...r.deps() });
  const cheap = await run(["quote", ...LOW, "--allow-unpriced-spend", "0.000001"], {
    env: JEN,
    ...r.deps(),
  });
  assert.equal(cheap.out.usd, plain.out.usd, "the catalogue upper bound, not the declared figure");
  assert.equal(cheap.out.declaredPrice, false);
  const gen = await run(["generate", ...LOW, "--allow-unpriced-spend", "0.000001"], {
    env: JEN,
    ...r.deps(),
  });
  assert.equal(gen.code, EXIT.APPROVAL_REQUIRED, "the flag alone needs a human");
  assert.equal(r.seen.length, 0);
});

test("an unpriced spend with no human is APPROVAL_REQUIRED, before anything is recorded", async () => {
  const r = jobRig();
  const none = await run(["generate", ...UNPRICED], { env: JEN, ...r.deps() });
  assert.equal(none.out.code, "UNPRICED_MODEL");
  const out = await run(["generate", ...UNPRICED, "--allow-unpriced-spend", "0.01"], {
    env: JEN,
    ...r.deps(),
  });
  assert.equal(out.code, EXIT.APPROVAL_REQUIRED, JSON.stringify(out.out));
  assert.match(out.out.error, /always needs the human's approval/);
  assert.equal(out.out.quote.declaredPrice, true);
  assert.equal(r.seen.length, 0);
  assert.ok(!existsSync(join(r.studio.root, "plans")));
  // Raising the threshold in the config does not change that: a declared price is a human's call.
  setLimits(r.repoRoot, { requireApprovalAboveUsd: 100 });
  const still = await run(["generate", ...UNPRICED, "--allow-unpriced-spend", "0.01"], {
    env: JEN,
    ...r.deps(),
  });
  assert.equal(still.code, EXIT.APPROVAL_REQUIRED);
});

test("the proven human terminal may spend at a declared price for an unpriced model", async () => {
  const r = jobRig();
  const out = await run(
    ["generate", ...UNPRICED, "--allow-unpriced-spend", "0.01", "--approve-usd", "0.01"],
    { env: {}, ...tty(usdText(0.01)), ...r.deps() },
  );
  assert.equal(out.code, EXIT.OK, JSON.stringify(out.out));
  const { argv } = r.seen[0];
  assert.equal(argv[argv.indexOf("--allow-unpriced-spend") + 1], "0.01");
});

test("an env var that loosens a limit has no effect", async () => {
  const r = jobRig();
  setLimits(r.repoRoot, { requireApprovalAboveUsd: 0.001 });
  const env = { ...JEN, JEN_APPROVAL_ABOVE_USD: "1000", SPRITE_STUDIO_MAX_USD_PER_RUN: "1000" };
  const out = await run(["generate", ...LOW], { env, ...r.deps() });
  assert.equal(out.code, EXIT.APPROVAL_REQUIRED, JSON.stringify(out.out));
  assert.equal(r.seen.length, 0);
});

test("an env var that tightens a limit is honoured, at the precheck and at reserve()", async () => {
  const r = jobRig();
  const thr = await run(["generate", ...LOW], {
    env: { ...JEN, JEN_APPROVAL_ABOVE_USD: "0.000001" },
    ...r.deps(),
  });
  assert.equal(thr.code, EXIT.APPROVAL_REQUIRED);
  const cap = await run(["generate", ...LOW], {
    env: { ...JEN, SPRITE_STUDIO_MAX_USD_PER_RUN: "0.000001" },
    ...r.deps(),
  });
  assert.equal(cap.out.code, "BUDGET_EXCEEDED", JSON.stringify(cap.out));
  assert.equal(r.seen.length, 0);
  assert.deepEqual(readEvents(r.studio.root), []);
  const ok = await run(["generate", ...LOW], { env: JEN, ...r.deps() });
  assert.equal(ok.code, EXIT.OK, "the default limits let the same job run");
});
