// art-gen through the REAL generator CLI child, network stubbed by a preload: the child spends from
// art-gen's own reservation, so one image is one charge.
import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./art-gen.mjs";
import { buildConfig, resolveConfig } from "./jen-config.mjs";
import { JEN, scenePng } from "./lib/art-gen-job-testkit.mjs";
import { KEYS, realCliRig } from "./lib/art-gen-real-cli-testkit.mjs";
import { readEvents, replayLedger } from "./sprite-studio-ledger.mjs";

const ARGS = ["generate", "--prompt", "a lamp", "--model", "gpt-image-2.5-flare"];
const LOW = [...ARGS, "--quality", "low", "--background", "opaque"];

test("art-gen within the cap: one paid call, one reservation, one charge", async () => {
  const { r, sent } = realCliRig();
  const out = await run(LOW, { env: JEN, ...r.deps() });
  assert.equal(out.code, 0, JSON.stringify(out.out));
  assert.deepEqual(sent(), ["https://api.openai.com/v1/images/generations"]);
  const events = readEvents(r.studio.root);
  assert.deepEqual(
    events.map((e) => e.kind),
    ["reserved", "submitted", "drawn", "charged"],
  );
  const { chargedUsd, totalAgainstCap } = replayLedger(events);
  assert.equal(chargedUsd, totalAgainstCap);
  assert.ok(chargedUsd > 0 && chargedUsd < 0.01, String(chargedUsd));
});

// What art-gen reserved and what its child then asks for must be the same call, on every route.
for (const [name, flags, calls] of [
  [
    "reference edit",
    ["--model", "gpt-image-2.5-flare", "--quality", "low", "--ref", "style:ref.png"],
    1,
  ],
  ["google portrait", ["--model", "gemini-3-pro-image", "--size", "848x1264"], 1],
  ["RunComfy FLUX with a live probe", ["--backend", "runcomfy", "--probe-live"], 2],
  [
    "gpt-image-2 on RunComfy",
    ["--backend", "runcomfy", "--model", "gpt-image-2", "--quality", "low"],
    1,
  ],
])
  test(`${name}: every paid call is one the job reserved for`, async () => {
    const { r, sent } = realCliRig();
    r.studio.cfg = resolveConfig(buildConfig(KEYS), KEYS);
    r.file("ref.png", scenePng());
    const args = ["generate", "--prompt", "a lamp", "--background", "opaque", ...flags];
    const out = await run(args, { env: JEN, ...r.deps() });
    assert.equal(out.code, 0, JSON.stringify(out.out));
    assert.equal(sent().length, calls);
    const events = readEvents(r.studio.root);
    assert.equal(events.filter((e) => e.kind === "drawn").length, calls);
    assert.equal(events.filter((e) => e.kind === "charged").length, 1);
  });

test("perception: the paid map call is the one the job reserved for", async () => {
  const { r, sent } = realCliRig();
  r.studio.cfg = resolveConfig(buildConfig(KEYS), KEYS);
  r.file("ref.png", scenePng());
  const args = ["generate", "--perceive", "depth", "--source", "ref.png"];
  await run(args, { env: JEN, ...r.deps() }); // the stub's image is no depth map: decoding may fail
  assert.equal(sent().length, 1);
  assert.equal(readEvents(r.studio.root).filter((e) => e.kind === "drawn").length, 1);
});
