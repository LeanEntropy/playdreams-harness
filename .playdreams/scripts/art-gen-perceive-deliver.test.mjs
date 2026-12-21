// Perception jobs end to end with the studio closed and a mock generator: the map stored once and
// billed once, outputs published as derived studio images and store files, --out written, the
// manifest last; a failure after the first output resumes without duplicates or a second charge;
// a changed or deleted source never changes the outputs (the pinned blob is read, never the file).
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { EXIT, run } from "./art-gen.mjs";
import { generateJob } from "./art-gen-job.mjs";
import { resolveJobPlan } from "./art-gen-job-plan.mjs";
import { manifestPath, perceptionDir } from "./art-gen-perceive-deliver.mjs";
import { buildConfig, resolveConfig } from "./jen-config.mjs";
import { JEN, jobRig } from "./lib/art-gen-job-testkit.mjs";
import { gemPng, perceptionCli } from "./lib/perception-testkit.mjs";
import { ACTIONS, invoke } from "./playdreams-mcp/action-registry.mjs";
import { EXTRACT_ACTION } from "./playdreams-mcp/actions-art-extract.mjs";
import { createApprovals } from "./playdreams-mcp/approvals.mjs";
import { decodePng } from "./png-codec.mjs";
import { imageLineage } from "./sprite-studio-api-image-ops.mjs";
import { listImages } from "./sprite-studio-collection.mjs";
import { readEvents } from "./sprite-studio-ledger.mjs";

const KEYS = { OPENAI_API_KEY: "sk-test", GEMINI_API_KEY: "gm-test" }; // fakes: no call leaves
function rig() {
  const r = jobRig("art-gen-perceive-");
  const cli = perceptionCli(r.studio.runCli);
  r.studio.runCli = cli.runCli;
  r.studio.cfg = resolveConfig(buildConfig(KEYS), KEYS);
  r.calls = cli.seen;
  r.file("art/gem.png", gemPng());
  return r;
}
const derived = (r) => listImages(r.studio.root).images.filter((i) => i.source === "derived");
const kinds = (r) =>
  derived(r)
    .map((i) => i.generation.perception.kind)
    .sort();

test("mask by text: map stored and billed once, cutout + mask derived, --out and siblings, manifest", async () => {
  const r = rig();
  const out = await run(
    [
      "generate",
      "--perceive",
      "mask",
      "--source",
      "art/gem.png",
      "--target",
      "the gem",
      "--out",
      "art/gem-cut.png",
    ],
    { env: JEN, ...r.deps() },
  );
  assert.equal(out.code, EXIT.OK, JSON.stringify(out.out));
  assert.equal(r.calls.length, 1);
  const { argv, req } = r.calls[0];
  assert.ok(argv.includes("--no-taste"));
  assert.ok(!argv.includes("--ref"), "the source never travels as a plain ref");
  assert.equal(req.prompt.includes('described as "the gem"'), true);
  assert.equal(req.transform.ratio, "5:4");
  const map = listImages(r.studio.root).images.find((i) => i.generation?.perception);
  assert.equal(map.generation.perception.mode, "mask");
  assert.match(map.generation.perception.source.sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(kinds(r), ["cutout", "mask"]);
  const cut = decodePng(readFileSync(join(r.repoRoot, "art/gem-cut.png")));
  const src = decodePng(readFileSync(join(r.repoRoot, "art/gem.png")));
  assert.deepEqual([cut.width, cut.height], [48, 40], "the source raster");
  for (let i = 0; i < src.data.length; i += 4) {
    assert.deepEqual(
      [...cut.data.subarray(i, i + 3)],
      [...src.data.subarray(i, i + 3)],
      "RGB untouched",
    );
    assert.ok(cut.data[i + 3] <= src.data[i + 3]);
  }
  assert.ok(cut.data[(20 * 48 + 24) * 4 + 3] === 255, "the gem's centre is kept");
  assert.ok(existsSync(join(r.repoRoot, "art/gem-cut.mask.png")));
  const m = JSON.parse(readFileSync(join(r.repoRoot, "art/gem-cut.perception.json"), "utf8"));
  assert.equal(m.status, "ok", m.reasons?.join());
  assert.equal(m.map.imageId, map.imageId);
  assert.ok(existsSync(manifestPath(r.studio.root, map.imageId)));
  assert.ok(!existsSync(join(perceptionDir(r.studio.root, map.imageId), ".staging")));
  assert.ok(
    !existsSync(join(r.repoRoot, "art/gem-cut.map.png")),
    "the raw map never goes to --out",
  );
  assert.deepEqual(
    readEvents(r.studio.root).map((e) => e.kind),
    ["reserved", "submitted", "charged"],
  );
});

test("a failure after the first output: two runs of one approved job, one call, one charge, no duplicates", async () => {
  const r = rig();
  const args = {
    perceive: [{ mode: "mask", source: "art/gem.png", target: "the gem" }],
    out: "art/g.png",
  };
  const target = { root: r.repoRoot, checkoutId: "c1" };
  const deps = { studio: r.studio, target };
  const frozen = resolveJobPlan(args, deps);
  const o = {
    idempotencyKey: "pk_same",
    actor: { type: "agent", name: "jen" },
    approved: true,
    target,
  };
  r.studio.perceptionFailAfter = 1;
  const first = await generateJob(r.studio, frozen.plan, frozen.planDigest, o);
  assert.equal(first.ok, false);
  assert.match(first.results[0].error, /perceive-decode --map/);
  const mapId = first.imageIds[0];
  assert.ok(!existsSync(manifestPath(r.studio.root, mapId)), "no manifest after the failure");
  assert.equal(derived(r).length, 1, "the first output was published");
  delete r.studio.perceptionFailAfter;
  const again = await generateJob(r.studio, frozen.plan, frozen.planDigest, o);
  assert.equal(again.replayed, true);
  assert.equal(again.results[0].resumed, true);
  assert.equal(r.calls.length, 1, "one provider call");
  assert.deepEqual(kinds(r), ["cutout", "mask"], "no duplicate outputs");
  assert.ok(existsSync(manifestPath(r.studio.root, mapId)), "the manifest after the resume");
  assert.equal(
    readEvents(r.studio.root).filter((e) => e.kind === "charged").length,
    1,
    "one charge",
  );
  const third = await generateJob(r.studio, frozen.plan, frozen.planDigest, o);
  assert.equal(third.results[0].resumed, false, "a complete manifest is adopted");
});

test("the source deleted after the map: perceive-decode rebuilds identical outputs from the blob", async () => {
  const r = rig();
  const g = ["generate", "--perceive", "mask", "--source", "art/gem.png", "--target", "the gem"];
  const out = await run([...g, "--out", "art/x.png"], { env: JEN, ...r.deps() });
  assert.equal(out.code, EXIT.OK, JSON.stringify(out.out));
  const before = readFileSync(join(r.repoRoot, "art/x.png"));
  const mapId = out.out.imageIds[0];
  unlinkSync(join(r.repoRoot, "art/gem.png"));
  rmSync(perceptionDir(r.studio.root, mapId), { recursive: true });
  rmSync(join(r.repoRoot, "art/x.png"));
  const d = await run(["perceive-decode", "--map", mapId], { env: JEN, ...r.deps() });
  assert.equal(d.code, 0, JSON.stringify(d.out));
  assert.ok(readFileSync(join(r.repoRoot, "art/x.png")).equals(before), "byte-identical cutout");
  const again = await run(["perceive-decode", "--map", mapId], { env: JEN, ...r.deps() });
  assert.equal(again.out.adopted, true);
  assert.equal((await run(["perceive-decode", "--map", "x"], r.deps())).code, 1);
});

test("box + point: per-label masks and cutouts; lineage cutout -> map -> source image", async () => {
  const r = rig();
  const seed = await run(
    ["generate", "--prompt", "a scene", "--model", "gpt-image-2.5-flare", "--quality", "low"],
    {
      env: JEN,
      ...r.deps(),
    },
  );
  assert.equal(seed.code, EXIT.OK, JSON.stringify(seed.out));
  const srcId = seed.out.imageIds[0];
  const out = await run(
    [
      "generate",
      "--perceive",
      "mask",
      "--from-image",
      srcId,
      "--box",
      "left=4,4,20,20",
      "--point",
      "right=48,32",
    ],
    { env: JEN, ...r.deps() },
  );
  assert.equal(out.code, EXIT.OK, JSON.stringify(out.out));
  assert.deepEqual(kinds(r), ["cutout", "cutout-left", "cutout-right", "mask-left", "mask-right"]);
  const cutout = derived(r).find((i) => i.generation.perception.kind === "cutout-left");
  const mapId = cutout.generation.derivedFrom;
  const lin = imageLineage(r.studio.root, cutout.imageId);
  assert.ok(JSON.stringify(lin).includes(mapId), "cutout -> map");
  assert.ok(JSON.stringify(imageLineage(r.studio.root, mapId)).includes(srcId), "map -> source");
});

test("normals to --out; depth with no --out lands in the store dir, registry-recorded", async () => {
  const r = rig();
  const n = await run(
    ["generate", "--perceive", "normals", "--source", "art/gem.png", "--out", "art/n.png"],
    {
      env: JEN,
      ...r.deps(),
    },
  );
  assert.equal(n.code, EXIT.OK, JSON.stringify(n.out));
  assert.equal(r.calls[0].req.tier, "2K");
  assert.equal(r.calls[0].req.thinking, "HIGH");
  const nm = decodePng(readFileSync(join(r.repoRoot, "art/n.png")));
  assert.ok(nm.data[(20 * 48 + 24) * 4 + 2] > 250, "camera-facing");
  assert.ok(existsSync(join(r.repoRoot, "art/n.normal-valid.png")));
  const d = await run(["generate", "--perceive", "depth", "--source", "art/gem.png"], {
    env: JEN,
    ...r.deps(),
  });
  assert.equal(d.code, EXIT.OK, JSON.stringify(d.out));
  const dir = perceptionDir(r.studio.root, d.out.imageIds[0]);
  const files = readdirSync(dir).sort();
  for (const f of ["depth-valid.png", "depth.json", "depth16.png", "perception.json"])
    assert.ok(files.includes(f), f);
  const png = readFileSync(join(dir, "depth16.png"));
  assert.equal(png[24], 16, "16-bit");
  const meta = JSON.parse(readFileSync(join(dir, "depth.json"), "utf8"));
  assert.equal(meta.encoding, "inverse-linear-white-near-v1");
  assert.ok(meta.validFrac > 0.9);
});

test("art_extract and art_generate_image { perceive } share one plan digest, quote and approval", async () => {
  const r = rig();
  const flat = { mode: "depth", source: "art/gem.png", subject: "gem" };
  const job = { subject: "gem", perceive: [{ mode: "depth", source: "art/gem.png" }] };
  const deps = { studio: r.studio, target: { root: r.repoRoot, checkoutId: "c" } };
  const ex = ACTIONS.find((a) => a.name === EXTRACT_ACTION);
  const gen = ACTIONS.find((a) => a.name === "art_generate_image");
  const [a, b] = [await ex.resolve(flat, deps), await gen.resolve(job, deps)];
  assert.equal(a.planDigest, b.planDigest);
  assert.deepEqual(ex.quote(flat, deps), gen.quote(job, deps));

  const approvals = createApprovals({ pageKey: "p".repeat(64), now: () => 1_000_000 });
  const call = (x) =>
    invoke(EXTRACT_ACTION, x, { via: "mcp" }, { deps: { studio: r.studio }, approvals });
  const q = await call(flat);
  assert.equal(q.status, "needs_confirmation", JSON.stringify(q));
  approvals.decide(q.requestId, { decision: "approve" });
  const done = await call({ ...flat, approval_request: q.requestId });
  assert.equal(done.ok, true, JSON.stringify(done));
  const again = await call({ ...flat, approval_request: q.requestId });
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(r.calls.length, 1, "the retry is a replay: no second call");
  const reserved = readEvents(r.studio.root).filter((e) => e.kind === "reserved");
  assert.equal(reserved.length, 1, "reserved once");
});
