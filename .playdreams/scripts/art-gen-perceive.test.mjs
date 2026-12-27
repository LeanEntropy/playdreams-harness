// A perception job before the spend: items per mode, the defaults, the estimate beside the derived
// worst case, every limit refused before anything is recorded or reserved, destination checks, and
// both source forms pinned as blobs.
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { EXIT, run } from "./art-gen.mjs";
import { foldPerceive } from "./art-gen-args-perceive.mjs";
import { jobQuote, resolveJobPlan } from "./art-gen-job-plan.mjs";
import { destinations, outputsFor, perceptionItems } from "./art-gen-perceive.mjs";
import { JEN, jobRig } from "./lib/art-gen-job-testkit.mjs";
import {
  GOOGLE_PER_IMAGE_USD,
  perceptionEstimateUsd,
  worstCaseUsd,
} from "./lib/google-image-pricing.mjs";
import { gemPng } from "./lib/perception-testkit.mjs";
import { encodePng } from "./png-codec.mjs";
import { readEvents } from "./sprite-studio-ledger.mjs";

const NB3 = GOOGLE_PER_IMAGE_USD["gemini-nano-banana-3"];

function rig() {
  const r = jobRig("art-gen-perceive-plan-");
  r.file("art/gem.png", gemPng());
  return r;
}
const items = (r, perceive, extra = {}) =>
  perceptionItems({ perceive, ...extra }, { repoRoot: r.repoRoot, studioRoot: r.studio.root });

test("pricing: estimates and the derived worst case", () => {
  assert.equal(perceptionEstimateUsd(NB3, "1K", "MEDIUM"), 0.054405);
  assert.equal(perceptionEstimateUsd(NB3, "2K", "MEDIUM"), 0.071205);
  assert.equal(perceptionEstimateUsd(NB3, "1K", "HIGH"), 0.095655);
  assert.equal(perceptionEstimateUsd(NB3, "2K", "HIGH"), 0.112455);
  assert.equal(worstCaseUsd(NB3, "1K"), 0.51972);
  assert.equal(worstCaseUsd(NB3, "2K"), 0.53232);
});

test("defaults: masks 1K / MEDIUM, normals and depth 2K / HIGH; quote carries both figures", () => {
  const r = rig();
  const [m] = items(r, [{ mode: "mask", source: "art/gem.png", target: "the gem" }]);
  assert.equal(m.model, "gemini-nano-banana-3");
  assert.equal(m.backend, "google");
  assert.deepEqual([m.perception.tier, m.perception.thinking], ["1K", "MEDIUM"]);
  assert.equal(m.usd, 0.054405);
  const [n] = items(r, [{ mode: "normals", source: "art/gem.png" }]);
  assert.deepEqual([n.perception.tier, n.perception.thinking], ["2K", "HIGH"]);
  const deps = { studio: r.studio, target: { root: r.repoRoot, checkoutId: "c" } };
  const q = jobQuote({ perceive: [{ mode: "depth", source: "art/gem.png" }] }, deps);
  assert.equal(q.usd, 0.112455);
  assert.deepEqual(q.items[0], {
    label: "perceive-depth",
    backend: "google",
    model: "gemini-nano-banana-3",
    usd: 0.112455,
    layer: undefined,
    perceive: "depth",
    estimateUsd: 0.112455,
    worstCaseUsd: 0.53232,
  });
});

test("outputs and destinations per mode; the raw map is never an output", () => {
  assert.deepEqual(
    destinations("art/g.png", outputsFor("depth")).map((d) => d.path),
    [
      "art/g.png",
      "art/g.depth-valid.png",
      "art/g.depth.json",
      "art/g.depth-preview.png",
      "art/g.perception.json",
    ],
  );
  assert.deepEqual(
    outputsFor("mask", [{ label: "a" }]).map((o) => o.kind),
    ["cutout", "mask-a", "cutout-a"],
  );
});

test("both source forms are pinned as blobs into the frozen plan", async () => {
  const r = rig();
  const deps = { studio: r.studio, target: { root: r.repoRoot, checkoutId: "c" } };
  const f = resolveJobPlan(
    { perceive: [{ mode: "mask", source: "art/gem.png", target: "x" }] },
    deps,
  );
  assert.match(f.plan.refs[0].sha256, /^[0-9a-f]{64}$/);
  assert.equal(f.plan.refs[0].rel, "art/gem.png");
  assert.equal(f.plan.refs[0].path, undefined, "the live path is dropped");
  assert.equal(f.plan.items[0].perception.transform.version, 1);
});

const refusals = [
  ["no source", [{ mode: "mask", target: "x" }], {}, /needs a source/],
  ["mode", [{ mode: "parts", source: "art/gem.png" }], {}, /mode must be/],
  [
    "text and box",
    [{ mode: "mask", source: "art/gem.png", target: "x", boxes: [{ x: 0, y: 0, w: 2, h: 2 }] }],
    {},
    /OR boxes/,
  ],
  ["long text", [{ mode: "mask", source: "art/gem.png", target: "x".repeat(201) }], {}, /200/],
  [
    "bad label",
    [{ mode: "mask", source: "art/gem.png", points: [{ label: "Bad", x: 1, y: 1 }] }],
    {},
    /label/,
  ],
  [
    "dup label",
    [
      {
        mode: "mask",
        source: "art/gem.png",
        points: [
          { label: "a", x: 1, y: 1 },
          { label: "a", x: 2, y: 2 },
        ],
      },
    ],
    {},
    /twice/,
  ],
  [
    "nine targets",
    [
      {
        mode: "mask",
        source: "art/gem.png",
        points: Array.from({ length: 9 }, (_, i) => ({ x: i, y: 1 })),
      },
    ],
    {},
    /at most 8/,
  ],
  [
    "box outside",
    [{ mode: "mask", source: "art/gem.png", boxes: [{ x: 40, y: 0, w: 20, h: 2 }] }],
    {},
    /outside/,
  ],
  ["steer", [{ mode: "depth", source: "art/gem.png", steer: "sideways" }], {}, /steer must be/],
  [
    "mask steer",
    [{ mode: "mask", source: "art/gem.png", target: "x", steer: "painting-flat" }],
    {},
    /steer must be/,
  ],
  [
    "target on depth",
    [{ mode: "depth", source: "art/gem.png", target: "x" }],
    {},
    /takes no target/,
  ],
  [
    "five items",
    Array.from({ length: 5 }, () => ({ mode: "depth", source: "art/gem.png" })),
    {},
    /1-4/,
  ],
  [
    "two sources",
    [
      { mode: "depth", source: "art/gem.png" },
      { mode: "depth", source: "art/b.png" },
    ],
    {},
    /one source/,
  ],
  ["prompt", [{ mode: "depth", source: "art/gem.png" }], { prompt: "x" }, /no prompt/],
  ["out not png", [{ mode: "depth", source: "art/gem.png" }], { out: "art/x.jpg" }, /\.png/],
  [
    "out is source",
    [{ mode: "mask", source: "art/gem.png", target: "x" }],
    { out: "art/gem.png" },
    /overwrite the source/,
  ],
  ["outside checkout", [{ mode: "depth", source: "../x.png" }], {}, /./],
];

test("every limit is refused before anything is recorded or reserved", () => {
  const r = rig();
  for (const [name, perceive, extra, re] of refusals)
    assert.throws(() => items(r, perceive, extra), re, name);
  r.file("art/big.png", encodePng({ width: 4097, height: 1, data: Buffer.alloc(4097 * 4) }));
  assert.throws(() => items(r, [{ mode: "depth", source: "art/big.png" }]), /4096/);
  r.file(
    "art/huge.png",
    encodePng({ width: 4096, height: 4096, data: Buffer.alloc(4096 * 4096 * 4) }),
  );
  const many = Array.from({ length: 8 }, (_, i) => ({ label: `p${i}`, x: i, y: 1 }));
  assert.throws(
    () => items(r, [{ mode: "mask", source: "art/huge.png", points: many }]),
    /outputs would total/,
  );
  r.file("art/not.png", Buffer.from("plain text, not an image"));
  assert.throws(() => items(r, [{ mode: "depth", source: "art/not.png" }]), /must be a PNG/);
});

test("a refused job writes no plan and reserves nothing", async () => {
  const r = rig();
  const out = await run(
    ["generate", "--perceive", "depth", "--source", "art/gem.png", "--steer", "nope"],
    {
      env: JEN,
      ...r.deps(),
    },
  );
  assert.equal(out.code, EXIT.REFUSED);
  const plans = join(r.studio.root, "plans");
  assert.ok(!existsSync(plans) || readdirSync(plans).length === 0);
  assert.equal(readEvents(r.studio.root).length, 0, "nothing reserved");
  assert.equal(r.seen.length, 0);
});

test("flags fold into one perceive item; perception flags without --perceive are refused", () => {
  assert.deepEqual(
    foldPerceive({ perceiveMode: "depth", perceiveSteer: "painting-flat", out: "a.png" }),
    {
      out: "a.png",
      perceive: [{ mode: "depth", steer: "painting-flat" }],
    },
  );
  assert.throws(() => foldPerceive({ perceiveTarget: "x" }), /need --perceive/);
});
