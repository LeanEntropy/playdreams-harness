// Image sources (art-source.mjs): the kinds, the registry write, derived lineage, the No source
// group, inheritance across a rescan, and the enrichers leaving a user-set source alone.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { recordDerived } from "./art-derive-record.mjs";
import { galleryFacets, queryGallery } from "./art-gallery-query.mjs";
import { upgradeEvents } from "./art-provenance-adopt.mjs";
import { appendEvent, loadIndex } from "./art-registry.mjs";
import { setSource, sourceContext, sourceOf } from "./art-source.mjs";
import { makeRepo, png, put } from "./lib/art-gallery-testkit.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");
function scene() {
  const { repoRoot } = makeRepo("art-source-");
  const reg = (rel, bytes, extra = {}) => {
    put(repoRoot, rel, bytes);
    return appendEvent(repoRoot, {
      type: "observed",
      file: { path: rel, sha256: sha(bytes), kind: "image" },
      ...extra,
    }).artId;
  };
  return { home: repoRoot, reg };
}

test("an observed image has no source; generated and derived records already have one", () => {
  const { home, reg } = scene();
  const a = reg("art/a.png", png(1));
  const g = reg("art/g.png", png(2), { origin: "generated", generator: { model: "m-1" } });
  const recs = loadIndex(home).records;
  assert.equal(sourceOf(recs.get(a), recs), null);
  assert.deepEqual(sourceOf(recs.get(g), recs), {
    kind: "generated",
    label: "Generated",
    model: "m-1",
  });
});

test("screenshot, other and derived are set as one user-set enriched event", () => {
  const { home, reg } = scene();
  const shot = reg("art/shot.png", png(3));
  const full = reg("art/full.png", png(4));
  const crop = reg("art/crop.png", png(5));
  const s = setSource(home, {
    artId: shot,
    kind: "screenshot",
    note: "web build 1.2",
    by: "human:studio-ui",
  });
  assert.deepEqual(s.source, {
    kind: "screenshot",
    label: "Screenshot from a build",
    note: "web build 1.2",
    by: "human:studio-ui",
  });
  const rec = loadIndex(home).records.get(shot);
  assert.equal(rec.provenance, "user-set");
  assert.equal(rec.origin, "rendered");
  assert.throws(() => setSource(home, { artId: shot, kind: "other" }), { code: "BAD_ARGS" });
  assert.equal(
    setSource(home, { artId: shot, kind: "other", note: "from a forum" }).source.kind,
    "other",
  );
  // derived: the parent by file name, linked both ways
  const d = setSource(home, { path: "crop.png", kind: "derived", parent: "full.png" });
  assert.equal(d.artId, crop);
  assert.equal(d.source.artId, full);
  const recs = loadIndex(home).records;
  assert.deepEqual(recs.get(crop).parents, [full]);
  assert.equal(recs.get(crop).origin, "derived");
  // switching away from derived drops that parent
  setSource(home, { artId: crop, kind: "imported" });
  assert.deepEqual(loadIndex(home).records.get(crop).parents, []);
});

test("derived refuses itself, a loop, an unknown parent and an ambiguous name", () => {
  const { home, reg } = scene();
  const a = reg("art/a.png", png(1));
  const b = reg("art/b.png", png(2));
  reg("art/x/same.png", png(3));
  reg("art/y/same.png", png(4));
  assert.throws(() => setSource(home, { artId: a, kind: "derived", parent: a }), {
    code: "BAD_ARGS",
  });
  setSource(home, { artId: b, kind: "derived", parent: a });
  assert.throws(() => setSource(home, { artId: a, kind: "derived", parent: b }), {
    code: "BAD_ARGS",
  });
  assert.throws(() => setSource(home, { artId: a, kind: "derived", parent: "nope.png" }), {
    code: "PARENT_NOT_FOUND",
  });
  assert.throws(() => setSource(home, { artId: a, kind: "derived", parent: "same.png" }), {
    code: "AMBIGUOUS",
  });
  assert.throws(() => setSource(home, { artId: "a-none", kind: "imported" }), {
    code: "NOT_FOUND",
  });
});

test("No source lists only records without one, with a count; a set source leaves it", () => {
  const { home, reg } = scene();
  const a = reg("art/a.png", png(1));
  reg("art/g.png", png(2), { origin: "generated" });
  let recs = loadIndex(home).records;
  const ctx = () => ({
    gameDir: ".",
    gameDirMode: "root",
    sources: sourceContext(recs),
    categories: { of: () => ({}) },
  });
  const none = queryGallery(recs, ctx(), { category: "nosource" });
  assert.deepEqual(
    none.items.map((i) => i.artId),
    [a],
  );
  assert.equal(none.items[0].noSource, true);
  assert.equal(galleryFacets(recs, ctx(), {}).category.nosource, 1);
  setSource(home, { artId: a, kind: "hand-authored" });
  recs = loadIndex(home).records;
  assert.equal(queryGallery(recs, ctx(), { category: "nosource" }).total, 0);
});

test("a rescan's new version inherits the user-set source; the enrichers never overwrite it", () => {
  const { home, reg } = scene();
  const a = reg("art/a.png", png(1));
  setSource(home, { artId: a, kind: "other", note: "client sent it" });
  const b = reg("art/a.png", png(9), { supersedes: a });
  const recs = loadIndex(home).records;
  assert.deepEqual(sourceOf(recs.get(b), recs), {
    kind: "other",
    label: "Other",
    note: "client sent it",
    inherited: true,
  });
  // adopt's upgrade enriches an unknown record from a harvest match, but never a user-set one
  const c = reg("art/c.png", png(5));
  const cRec = () => loadIndex(home).records.get(c);
  const file = { path: "art/c.png", sha256: cRec().file.sha256 };
  const entry = { event: { artId: "a-h", file, origin: "generated" } };
  assert.equal(upgradeEvents(new Map([[c, cRec()]]), [entry]).events.length, 1, "control");
  setSource(home, { artId: c, kind: "other", note: "mine" });
  assert.equal(upgradeEvents(new Map([[c, cRec()]]), [entry]).events.length, 0);
});

test("recordDerived links the harness's cutout to its input, by path or by bytes", () => {
  const { home, reg } = scene();
  const src = reg("art/hero.png", png(6));
  put(home, "art/hero.cut.png", png(7));
  const r = recordDerived(home, {
    file: join(home, "art/hero.cut.png"),
    from: "art/hero.png",
    tool: "jen-remove-bg",
    op: "remove-bg",
  });
  assert.equal(r.parent, src);
  const rec = loadIndex(home).records.get(r.artId);
  assert.deepEqual(rec.parents, [src]);
  assert.equal(rec.origin, "derived");
  // the same bytes elsewhere (a temp copy) still find the parent by sha256
  const copy = join(home, "tmp-copy.png");
  writeFileSync(copy, png(6));
  put(home, "art/hero.cut2.png", png(8));
  assert.equal(
    recordDerived(home, { file: join(home, "art/hero.cut2.png"), from: copy, tool: "t", op: "o" })
      .parent,
    src,
  );
});
