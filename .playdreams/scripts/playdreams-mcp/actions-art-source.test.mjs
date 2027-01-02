// Chat parity for image sources: art_set_source (by path, parent by file name), art_show's source,
// art_list { nosource }, art_lineage both ways, studio_filter's nosource, and the page's route.
import assert from "node:assert/strict";
import { test } from "node:test";
import { scanArt } from "../art-registry-scan.mjs";
import { project } from "../lib/art-delete-testkit.mjs";
import { call, makeRepo, png } from "../lib/art-gallery-testkit.mjs";
import { invoke, toolsFor } from "./action-registry.mjs";

const run = (name, args, deps) =>
  invoke(name, args, { via: "mcp" }, { deps }).catch((e) => ({ ok: false, code: e.code }));

test("art_set_source records a cut-out by name; lineage, art_show and No source follow", async () => {
  const p = project("src-mcp-");
  const deps = { studio: { repoRoot: p.root } };
  const none = async () =>
    (await run("art_list", { nosource: true }, deps)).untrusted.items.map((i) => i.path).sort();
  assert.deepEqual(await none(), [p.hero.rel, p.sketch.rel].sort());
  const r = await run(
    "art_set_source",
    { path: "sketch.png", kind: "derived", parent: "hero.png" },
    deps,
  );
  assert.equal(r.ok, true, r.code);
  assert.equal(r.source.artId, p.hero.artId);
  assert.equal(r.source.by, "agent:unknown");
  assert.deepEqual(await none(), [p.hero.rel]);
  const shown = await run("art_show", { artId: p.sketch.artId }, deps);
  assert.equal(shown.untrusted.source.kind, "derived");
  const up = await run("art_lineage", { artId: p.sketch.artId }, deps);
  assert.equal(up.untrusted.parents[0].artId, p.hero.artId);
  const down = await run("art_lineage", { artId: p.hero.artId }, deps);
  assert.equal(down.untrusted.children[0].artId, p.sketch.artId);
  assert.equal(
    (await run("art_set_source", { artId: p.hero.artId, kind: "other" }, deps)).code,
    "BAD_ARGS",
  );
  assert.equal((await run("art_set_source", { kind: "imported" }, deps)).code, "BAD_ARGS");
});

test("the tools expose it: art_set_source's kinds, art_list's flag, studio_filter's nosource", () => {
  const tools = toolsFor({ forward: async () => null });
  const by = (n) => tools.find((t) => t.name === n);
  assert.deepEqual(by("art_set_source").inputSchema.properties.kind.enum, [
    "generated",
    "screenshot",
    "derived",
    "imported",
    "hand-authored",
    "other",
  ]);
  assert.equal(by("art_list").inputSchema.properties.nosource.type, "boolean");
  assert.ok(by("studio_filter").inputSchema.properties.category.enum.includes("nosource"));
});

test("POST gallery/source sets it from the page; the item, list and facets follow", async () => {
  const { repoRoot, ctx } = makeRepo("src-route-", { "art/a.png": png(3) });
  for (let i = 0; i < 50 && !scanArt(repoRoot, {}).complete; i++);
  const id = (await call(ctx, "GET", "gallery?limit=200")).json.items[0].artId;
  assert.equal((await call(ctx, "GET", `gallery/item/${id}`)).json.source, null);
  assert.equal(
    (await call(ctx, "GET", "gallery/facets?versions=1")).json.facets.category.nosource,
    1,
  );
  const json = { "content-type": "application/json" };
  const r = await call(ctx, "POST", "gallery/source", json, { artId: id, kind: "screenshot" });
  assert.equal(r.status, 200, r.body);
  assert.equal(r.json.source.by, "human:studio-ui");
  assert.equal((await call(ctx, "GET", `gallery/item/${id}`)).json.source.kind, "screenshot");
  assert.equal((await call(ctx, "GET", "gallery?category=nosource&versions=1")).json.total, 0);
  const bad = await call(ctx, "POST", "gallery/source", json, {
    artId: id,
    kind: "derived",
    parent: "nope",
  });
  assert.equal(bad.status, 404);
});

test("a chat source is pushed to open studio pages at once (live event art)", async () => {
  const p = project("src-push-");
  const sent = [];
  const deps = { studio: { repoRoot: p.root }, hub: { broadcast: (e, d) => sent.push([e, d]) } };
  const r = await run("art_set_source", { artId: p.hero.artId, kind: "screenshot" }, deps);
  assert.deepEqual(sent, [["art", { kind: "source", artId: p.hero.artId, source: r.source }]]);
});
