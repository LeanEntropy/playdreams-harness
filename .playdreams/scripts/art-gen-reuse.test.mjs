// A changed --batch roster reuses what it already paid for: only the new or changed items are
// quoted, reserved and generated; an item marked reuse:false always generates afresh.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { EXIT, run } from "./art-gen.mjs";
import { requestKey } from "./art-gen-reuse.mjs";
import { JEN, jobRig, scenePng } from "./lib/art-gen-job-testkit.mjs";
import { RECIPES } from "./prompt-recipes.mjs";
import { listImages } from "./sprite-studio-collection.mjs";
import { readEvents } from "./sprite-studio-ledger.mjs";

const item = (prompt, out, over = {}) => ({
  prompt,
  out,
  label: prompt,
  model: "gpt-image-2.5-flare",
  quality: "low",
  ...over,
});

async function batch(r, cmd, roster) {
  r.file("roster.json", JSON.stringify(roster));
  return run([cmd, "--batch", "roster.json"], { env: JEN, ...r.deps() });
}

test("a changed roster quotes and generates only the new items; the rest are reused at $0", async () => {
  const r = jobRig();
  const first = await batch(r, "generate", [
    item("a sword", "art/sword.png"),
    item("a shield", "art/shield.png"),
  ]);
  assert.equal(first.code, EXIT.OK, JSON.stringify(first.out));
  assert.equal(r.seen.length, 2);
  const roster = [
    item("a sword", "art/sword.png"),
    item("a shield", "art/shield.png"),
    item("a bow", "art/bow.png"),
  ];
  const q = await batch(r, "quote", roster);
  const one = (await batch(r, "quote", [item("a bow", "art/bow.png")])).out.usd;
  assert.ok(one > 0);
  assert.equal(q.out.usd, one, "only the new item is priced");
  assert.deepEqual(
    q.out.items.map((i) => i.reusedFrom ?? null),
    ["i-001", "i-002", null],
  );
  const second = await batch(r, "generate", roster);
  assert.equal(second.code, EXIT.OK, JSON.stringify(second.out));
  assert.equal(r.seen.length, 3, "one new spawn: the bow");
  assert.deepEqual(second.out.imageIds, ["i-001", "i-002", "i-003"]);
  assert.deepEqual(
    (second.out.untrusted?.results ?? second.out.results).map((x) => Boolean(x.reused)),
    [true, true, false],
  );
  const reserved = readEvents(r.studio.root).filter((e) => e.kind === "reserved");
  assert.equal(reserved.at(-1).usd, one, "the reservation covers the new item only");
  assert.equal(listImages(r.studio.root).images.length, 3);
  assert.ok(existsSync(join(r.repoRoot, "art/bow.png")));
});

test("anything changed is a new item: a changed prompt, a changed ref's bytes, or reuse:false", async () => {
  const r = jobRig();
  r.file("art/ref.png", scenePng(8, 8));
  const withRef = (over) =>
    item("a sword", "art/sword.png", {
      model: "gpt-image-2.5-flare",
      refs: ["object:art/ref.png"],
      ...over,
    });
  const base = await batch(r, "generate", [withRef()]);
  assert.equal(base.code, EXIT.OK, JSON.stringify(base.out));
  const same = await batch(r, "quote", [withRef()]);
  assert.equal(same.out.usd, 0, "identical request and inputs: reused");
  const prompt = await batch(r, "quote", [withRef({ prompt: "a long sword" })]);
  assert.ok(prompt.out.usd > 0, "a changed prompt is a new quote");
  const off = await batch(r, "quote", [withRef({ reuse: false })]);
  assert.ok(off.out.usd > 0, "reuse:false always generates afresh");
  r.file("art/ref.png", scenePng(8, 8, [1, 2, 3]));
  const refChanged = await batch(r, "quote", [withRef()]);
  assert.ok(refChanged.out.usd > 0, "a changed input is a new quote");
});

test("a single-prompt job is never reused (a re-run asks for a new take)", async () => {
  const r = jobRig();
  const gen = () =>
    run(["generate", "--prompt", "a lamp", "--model", "gpt-image-2.5-flare", "--quality", "low"], {
      env: JEN,
      ...r.deps(),
    });
  await gen();
  await gen();
  assert.equal(r.seen.length, 2);
});

test("count:3 reruns reuse three DISTINCT prior images, never one image three times", async () => {
  const r = jobRig();
  const roster = [item("a coin", "art/coin.png", { count: 3 })];
  const first = await batch(r, "generate", roster);
  assert.equal(first.code, EXIT.OK, JSON.stringify(first.out));
  assert.equal(r.seen.length, 3);
  const q = await batch(r, "quote", roster);
  const from = q.out.items.map((i) => i.reusedFrom ?? null);
  assert.equal(q.out.usd, 0, "all three copies have a prior");
  assert.equal(new Set(from).size, 3, `three distinct images, got ${from}`);
  // Four copies now: three reuse their own prior, the fourth has none and is generated.
  const four = await batch(r, "quote", [item("a coin", "art/coin.png", { count: 4 })]);
  const f4 = four.out.items.map((i) => i.reusedFrom ?? null);
  assert.equal(new Set(f4.filter(Boolean)).size, 3);
  assert.equal(f4.filter((x) => x === null).length, 1);
});

test("two identical batch entries never share one stored image", async () => {
  const r = jobRig();
  const first = await batch(r, "generate", [item("a gem", "art/gem.png")]);
  assert.equal(first.code, EXIT.OK, JSON.stringify(first.out));
  const q = await batch(r, "quote", [
    item("a gem", "art/gem-a.png"),
    item("a gem", "art/gem-b.png"),
  ]);
  const from = q.out.items.map((i) => i.reusedFrom ?? null);
  assert.deepEqual(from, ["i-001", null], "the second identical entry has no distinct prior");
  assert.ok(q.out.usd > 0);
});

test("a changed --from-image source is a new item", async () => {
  const r = jobRig();
  const seed = await batch(r, "generate", [
    item("a tree", "art/t1.png"),
    item("a rock", "art/t2.png"),
  ]);
  assert.equal(seed.code, EXIT.OK, JSON.stringify(seed.out));
  const derived = (from) => {
    r.file(
      "roster.json",
      JSON.stringify([item("a sword", "art/s.png", { model: "gpt-image-2.5-flare" })]),
    );
    return run(["generate", "--batch", "roster.json", "--from-image", from], {
      env: JEN,
      ...r.deps(),
    });
  };
  const quote = (from) => {
    r.file(
      "roster.json",
      JSON.stringify([item("a sword", "art/s.png", { model: "gpt-image-2.5-flare" })]),
    );
    return run(["quote", "--batch", "roster.json", "--from-image", from], {
      env: JEN,
      ...r.deps(),
    });
  };
  const g = await derived("i-001");
  assert.equal(g.code, EXIT.OK, JSON.stringify(g.out));
  assert.equal((await quote("i-001")).out.usd, 0, "same source: reused");
  assert.ok((await quote("i-002")).out.usd > 0, "another source: a new quote");
});

test("a changed recipe clause changes the request key (the composed prompt is hashed)", () => {
  const r = jobRig();
  const it = {
    prompt: "a sword",
    backend: "openai",
    model: "gpt-image-2.5-flare",
    size: "1024x1024",
    quality: "low",
    background: "transparent",
    assetType: "item",
    refs: [],
    label: "sword",
  };
  const ctx = { workRoot: r.repoRoot, studioRoot: r.studio.root, flags: {}, readTaste: () => [] };
  const before = requestKey(it, ctx);
  const saved = RECIPES["gpt-image-2"].item.framing;
  try {
    RECIPES["gpt-image-2"].item.framing = `${saved}, seen from above`;
    assert.notEqual(requestKey(it, ctx), before, "recipe text changed: a miss");
  } finally {
    RECIPES["gpt-image-2"].item.framing = saved;
  }
  assert.equal(requestKey(it, ctx), before);
  const taste = { ...ctx, readTaste: () => [{ prompt: "a gold sword", artDirection: "" }] };
  assert.notEqual(requestKey(it, taste), before, "a taste clause changes what is sent");
  const off = { flags: { noTaste: true } };
  assert.equal(requestKey(it, { ...taste, ...off }), requestKey(it, { ...ctx, ...off }));
});
