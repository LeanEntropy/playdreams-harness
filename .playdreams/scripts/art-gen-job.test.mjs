// art-gen jobs with the studio CLOSED: the one recording path (plan + job record before the spawn,
// image record + --out after), every ported jen-generate-cli flag, per-job consent, and the
// layered-scene acceptance case. The generator is a mock CLI: no provider, no paid call.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { EXIT, run } from "./art-gen.mjs";
import { recordBaseline } from "./jen-character-sheet.mjs";
import { DISC, discPng, JEN, jobRig, scenePng, setLimits } from "./lib/art-gen-job-testkit.mjs";
import { imageLineage } from "./sprite-studio-api-image-ops.mjs";
import { listImages } from "./sprite-studio-collection.mjs";
import { readEvents } from "./sprite-studio-ledger.mjs";

const GPT25 = ["--model", "gpt-image-2.5-flare", "--quality", "low"];
const flag = (argv, f) => argv[argv.indexOf(f) + 1];

test("a headless generate records the plan and job before it spawns, then the outputs after", async () => {
  const r = jobRig();
  const ref = r.file("art/refs/style.png", scenePng(8, 8));
  const out = await run(
    [
      "generate",
      "--prompt",
      "a lobby",
      ...GPT25,
      "--ref",
      `style:${ref}`,
      "--out",
      "art/lobby.png",
      "--label",
      "lobby",
    ],
    { env: JEN, ...r.deps() },
  );
  assert.equal(out.code, EXIT.OK, JSON.stringify(out.out));
  const [spawn] = r.seen;
  assert.equal(spawn.plans.length, 1, "the stored plan existed before the spawn");
  assert.ok(spawn.jobs.includes("i-001.json"), "the job record existed before the spawn");
  const plan = JSON.parse(readFileSync(join(r.studio.root, "plans", spawn.plans[0]), "utf8"));
  assert.equal(plan.items[0].prompt, "a lobby");
  assert.equal(plan.items[0].model, "gpt-image-2.5-flare");
  assert.equal(plan.items[0].out, "art/lobby.png");
  assert.equal(plan.refs[0].rel, ref);
  assert.match(plan.refs[0].sha256, /^[0-9a-f]{64}$/);
  assert.ok(plan.quote.usd > 0);
  const [img] = listImages(r.studio.root).images;
  const g = img.generation;
  assert.equal(g.prompt, "a lobby");
  assert.equal(g.planDigest, spawn.plans[0].replace(/\.json$/, ""));
  assert.deepEqual(g.refs, [{ role: "style", path: ref, sha256: plan.refs[0].sha256 }]);
  assert.equal(g.out, "art/lobby.png");
  assert.equal(g.actor, "agent:jen");
  assert.equal(img.billing.usd, 0.05);
  assert.ok(existsSync(join(r.repoRoot, "art/lobby.png")), "--out written");
  const kinds = readEvents(r.studio.root).map((e) => e.kind);
  assert.deepEqual(kinds, ["reserved", "submitted", "charged"]);
  assert.equal(out.out.planDigest, g.planDigest);
});

test("every ported flag reaches the generator CLI unchanged", async () => {
  const r = jobRig();
  const out = await run(
    [
      "generate",
      "--prompt",
      "p",
      "--model",
      "gpt-image-2.5-flare",
      "--probe",
      "--no-taste",
      "--allow-painted-text",
      "--seed",
      "7",
      "--asset-type",
      "item",
      "--transparency",
      "--size",
      "1024x1536",
      "--approve-cost",
    ],
    { env: JEN, ...r.deps() },
  );
  assert.equal(out.code, EXIT.OK, JSON.stringify(out.out));
  const { argv } = r.seen[0];
  for (const f of ["--probe", "--no-taste", "--allow-painted-text"]) assert.ok(argv.includes(f), f);
  assert.equal(flag(argv, "--seed"), "7");
  assert.equal(flag(argv, "--asset-type"), "item");
  assert.equal(flag(argv, "--background"), "transparent");
  assert.equal(flag(argv, "--size"), "1024x1536");
  assert.equal(flag(argv, "--backend"), "openai", "the backend follows the model");
  const live = jobRig();
  await run(
    [
      "generate",
      "--prompt",
      "p",
      "--model",
      "gpt-image-2.5-flare",
      "--probe-live",
      "--out",
      "a.png",
    ],
    { env: JEN, ...live.deps() },
  );
  assert.ok(live.seen[0].argv.includes("--probe-live"));
});

test("--character regenerates from the approved baseline, and is refused before any record without one", async () => {
  const r = jobRig();
  r.file("art/hero/baseline.png", scenePng(8, 8));
  recordBaseline({ name: "hero", image: "art/hero/baseline.png", brief: "b", root: r.repoRoot });
  const ok = await run(["generate", "--prompt", "hero waving", "--character", "hero", ...GPT25], {
    env: JEN,
    ...r.deps(),
  });
  assert.equal(ok.code, EXIT.OK, JSON.stringify(ok.out));
  const { argv } = r.seen[0];
  assert.equal(flag(argv, "--character"), "hero");
  // The baseline's frozen blob (the approved bytes); the record below keeps its repo path.
  assert.match(flag(argv, "--ref"), /^character:.*blobs[\\/][0-9a-f]{64}\.png$/);
  const [img] = listImages(r.studio.root).images;
  assert.equal(img.generation.character, "hero");
  assert.equal(img.generation.refs[0].path, "art/hero/baseline.png");
  assert.equal(img.subject, undefined);
  assert.equal(img.generation.subject, "hero");
  const none = await run(["generate", "--prompt", "x", "--character", "villain", ...GPT25], {
    env: JEN,
    ...r.deps(),
  });
  assert.equal(none.out.code, "GUARD_REFUSED");
  assert.match(none.out.error, /no character sheet for villain/);
  assert.equal(r.seen.length, 1, "nothing spawned");
});

test("--batch is ONE job: one quote, one reservation, every item recorded and written", async () => {
  const r = jobRig();
  const roster = JSON.stringify([
    {
      prompt: "a sword",
      out: "art/sword.png",
      label: "sword",
      model: "gpt-image-2.5-flare",
      quality: "low",
    },
    {
      prompt: "a shield",
      outPath: "art/shield.png",
      label: "shield",
      model: "gpt-image-2.5-flare",
      refs: ["object:art/sword-ref.png"],
    },
  ]);
  r.file("art/sword-ref.png", scenePng(8, 8));
  r.file("roster.json", roster);
  const q = await run(["quote", "--batch", "roster.json"], { env: JEN, ...r.deps() });
  assert.equal(q.out.count, 2);
  const out = await run(["generate", "--batch", "roster.json"], { env: JEN, ...r.deps() });
  assert.equal(out.code, EXIT.OK, JSON.stringify(out.out));
  assert.equal(r.seen.length, 2);
  const reserved = readEvents(r.studio.root).filter((e) => e.kind === "reserved");
  assert.equal(reserved.length, 1);
  assert.equal(reserved[0].usd, q.out.usd, "the job's whole quote, reserved once");
  assert.ok(
    existsSync(join(r.repoRoot, "art/sword.png")) && existsSync(join(r.repoRoot, "art/shield.png")),
  );
  assert.equal(r.seen[1].plans.length, 1, "one plan for the job");
});

test("--dry-run quotes and validates, and records and spends nothing", async () => {
  const r = jobRig();
  const out = await run(["generate", "--prompt", "p", ...GPT25, "--out", "a.png", "--dry-run"], {
    env: JEN,
    ...r.deps(),
  });
  assert.equal(out.out.status, "dry-run");
  assert.equal(out.out.recorded, false);
  assert.equal(r.seen.length, 0);
  assert.ok(!existsSync(join(r.studio.root, "plans")));
  assert.deepEqual(readEvents(r.studio.root), []);
});

test("a path that leaves the repo, or a non-png output, is refused before anything is recorded", async () => {
  const r = jobRig();
  for (const extra of [
    ["--out", "../x.png"],
    ["--ref", "style:C:/x.png"],
    ["--output-format", "jpeg", "--background", "opaque"],
  ]) {
    const out = await run(["generate", "--prompt", "p", ...GPT25, ...extra], {
      env: JEN,
      ...r.deps(),
    });
    assert.equal(out.code, EXIT.REFUSED, JSON.stringify(extra));
    assert.match(out.out.code, /BAD_PATH|BAD_FIELD/);
  }
  assert.equal(r.seen.length, 0);
});

test("a job is approved per JOB: over the threshold it is refused once, with the job's total quote", async () => {
  const r = jobRig();
  const args = [
    "generate",
    "--prompt",
    "a lobby",
    ...GPT25,
    "--layer",
    "lamp:a hanging lamp",
    "--layer",
    "cat:a sleeping cat",
  ];
  const q = await run(["quote", ...args.slice(1)], { env: JEN, ...r.deps() });
  assert.equal(q.out.count, 4, "composite + background + 2 elements");
  const each = q.out.items[0].usd;
  assert.ok(each < q.out.usd);
  // Every IMAGE is under the threshold; the JOB is over it, and the job is what is judged.
  setLimits(r.repoRoot, { requireApprovalAboveUsd: each * 2 });
  const out = await run(args, { env: JEN, ...r.deps() });
  assert.equal(out.code, EXIT.APPROVAL_REQUIRED);
  assert.equal(out.out.quote.usd, q.out.usd);
  assert.equal(r.seen.length, 0);
  assert.deepEqual(readEvents(r.studio.root), [], "nothing reserved or spent");
  assert.match(out.out.error, /Approve on its card/);
  setLimits(r.repoRoot, { monthlyBudgetUsd: 0.01, requireApprovalAboveUsd: null });
  const broke = await run(args, { env: JEN, ...r.deps() });
  assert.equal(broke.out.code, "BUDGET_EXCEEDED");
  assert.equal(r.seen.length, 0);
});

test("ACCEPTANCE: a lobby on gpt-image-2.5, background plate + idle-ready elements, studio closed", async () => {
  const r = jobRig();
  const out = await run(
    [
      "generate",
      "--prompt",
      "a cozy game lobby",
      ...GPT25,
      "--out",
      "art/lobby/lobby.png",
      "--label",
      "lobby",
      "--layer",
      "lamp:a hanging paper lamp",
      "--layer",
      "cat:a cat asleep on the sofa",
    ],
    { env: JEN, ...r.deps() },
  );
  assert.equal(out.code, EXIT.OK, JSON.stringify(out.out));
  assert.equal(r.seen.length, 4);
  const [composite, plate, lamp] = r.seen.map((s) => s.argv);
  assert.equal(flag(composite, "--background"), "opaque");
  assert.equal(flag(plate, "--background"), "opaque");
  assert.match(flag(plate, "--prompt"), /Background plate only.*the lamp, the cat removed/);
  assert.equal(flag(lamp, "--background"), "transparent");
  assert.match(
    flag(lamp, "--ref"),
    /^background:.*i-001/,
    "derived layers take the composite as their ref",
  );
  const m = out.out.manifest;
  assert.equal(out.out.manifestPath, "art/lobby/lobby.layers.json");
  assert.deepEqual(JSON.parse(readFileSync(join(r.repoRoot, out.out.manifestPath), "utf8")), m);
  assert.equal(m.composite.path, "art/lobby/lobby.png");
  assert.equal(m.background.path, "art/lobby/lobby.background.png");
  assert.deepEqual(
    m.elements.map((e) => [e.name, e.z, e.path, e.alphaMethod]),
    [
      ["lamp", 1, "art/lobby/lobby.lamp.png", "native-alpha"],
      ["cat", 2, "art/lobby/lobby.cat.png", "native-alpha"],
    ],
  );
  const { bbox, anchor, canvas } = m.elements[0];
  assert.deepEqual(canvas, { w: 64, h: 64 });
  assert.ok(
    Math.abs(bbox.x + bbox.w / 2 - DISC.x) <= 1 && Math.abs(bbox.y + bbox.h / 2 - DISC.y) <= 1,
    JSON.stringify(bbox),
  );
  assert.deepEqual(anchor, { x: bbox.x + Math.round(bbox.w / 2), y: bbox.y + bbox.h });
  const recs = listImages(r.studio.root).images;
  assert.equal(recs.length, 4);
  assert.equal(new Set(recs.map((x) => x.generation.planDigest)).size, 1, "one job");
  assert.equal(new Set(recs.map((x) => x.operationId)).size, 1);
  for (const x of recs) {
    assert.equal(x.generation.model, "gpt-image-2.5-flare");
    assert.ok(x.generation.prompt.length > 0);
    assert.ok(x.billing.usd > 0);
  }
  const lin = imageLineage(r.studio.root, "i-001");
  assert.deepEqual(lin.children.map((c) => c.imageId).sort(), ["i-002", "i-003", "i-004"]);
  assert.deepEqual(imageLineage(r.studio.root, "i-003").parents, [
    { imageId: "i-001", role: "source" },
  ]);
  assert.deepEqual(recs[2].generation.layer.bbox, bbox);
  assert.ok(readFileSync(join(r.repoRoot, "art/lobby/lobby.cat.png")).equals(discPng()));
});
