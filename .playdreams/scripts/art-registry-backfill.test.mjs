import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadIndex, readEvents } from "./art-registry.mjs";
import { backfillArt } from "./art-registry-backfill.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { ASSET_SOURCES, COST_LEDGER, TASTE_APPROVED } from "./paths.mjs";
import { encodePng } from "./png-codec.mjs";
import { paths, STORE_REL, storeRoot } from "./sprite-studio-paths.mjs";

const sha = (s) => createHash("sha256").update(s).digest("hex");
const png = (fill = 7) => encodePng({ width: 2, height: 2, data: Buffer.alloc(16, fill) });

function put(root, rel, data) {
  const abs = join(root, rel);
  mkdirSync(join(abs, ".."), { recursive: true });
  writeFileSync(abs, data);
}
const jsonl = (rows) => `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`;

function repo() {
  const root = makeTempDir("art-backfill-");
  put(root, ".playdreams/config.json", JSON.stringify({ gameDir: "Game", gameDirMode: "subdir" }));
  return root;
}

const byPath = (root, rel) =>
  [...loadIndex(root).records.values()].find((r) => r.file?.path === rel && !r.supersededBy);

const PROMPT300 = "p".repeat(300);

test("a cost-ledger pass row enriches the image: generated, model, provider, cost, prompt.user", () => {
  const root = repo();
  put(root, "art/hero.png", png(1));
  put(root, "art/fail.png", png(2));
  put(
    root,
    COST_LEDGER,
    jsonl([
      {
        ts: "2026-11-01T00:00:00Z",
        provider: "openai",
        model: "gpt-image-2",
        operation: "generate",
        estCostUsd: 0.04,
        actualCostUsd: null,
        payloadRef: "art/hero.png",
        outcome: "pass",
        prompt: PROMPT300,
        eventId: "e-1",
      },
      { provider: "openai", model: "m", payloadRef: "art/fail.png", outcome: "fail" },
    ]),
  );
  const r = backfillArt(root);
  assert.equal(r.scanned, 2);
  const rec = byPath(root, "art/hero.png");
  assert.equal(rec.origin, "generated");
  assert.equal(rec.provenance, "backfilled");
  assert.equal(rec.confidence, "partial");
  assert.equal(rec.generator.model, "gpt-image-2");
  assert.equal(rec.generator.provider, "openai");
  assert.equal(rec.cost.estUsd, 0.04);
  assert.equal(rec.prompt.user, PROMPT300);
  assert.equal(byPath(root, "art/fail.png").origin, "unknown");
  assert.ok(r.enriched.partial >= 1);
  assert.equal(r.unknown, 1);
});

test("an asset-sources.json row enriches the file as imported with its source", () => {
  const root = repo();
  put(root, "art/web/tree.png", png(3));
  const row = {
    file: "art/web/tree.png",
    url: "https://example.org/tree.png",
    sourcePage: "https://example.org/",
    license: "CC0",
    attribution: "Someone",
  };
  put(root, ASSET_SOURCES, JSON.stringify([row]));
  backfillArt(root);
  const rec = byPath(root, "art/web/tree.png");
  assert.equal(rec.origin, "imported");
  assert.equal(rec.provenance, "backfilled");
  assert.equal(rec.source.url, row.url);
  assert.equal(rec.source.license, "CC0");
});

test("a sprite-studio images.json generation block gives model and prompt.sha256 only", () => {
  const root = repo();
  const store = storeRoot(root);
  mkdirSync(store, { recursive: true });
  const p = paths(store);
  put(root, `${STORE_REL}/images/i-001-hero.png`, png(4));
  const generation = { backend: "openai", model: "gpt-image-2", promptSha256: sha("x") };
  const doc = {
    version: 1,
    images: [{ imageId: "i-001", file: "images/i-001-hero.png", generation }],
  };
  mkdirSync(join(p.imagesIndex, ".."), { recursive: true });
  writeFileSync(p.imagesIndex, JSON.stringify(doc));
  backfillArt(root);
  const rec = byPath(root, `${STORE_REL}/images/i-001-hero.png`);
  assert.equal(rec.origin, "generated");
  assert.equal(rec.generator.model, "gpt-image-2");
  assert.equal(rec.prompt.sha256, sha("x"));
  assert.equal(rec.prompt.sent ?? null, null);
  assert.equal(rec.prompt.user ?? null, null);
  assert.equal(rec.confidence, "partial");
});

test("a take.json with request.prompt gives prompt.sent exact, confidence exact", () => {
  const root = repo();
  const store = storeRoot(root);
  mkdirSync(store, { recursive: true });
  const p = paths(store);
  const takeDir = p.takeDir("hero", "run", "t-001");
  mkdirSync(takeDir, { recursive: true });
  writeFileSync(join(takeDir, "clip.mp4"), Buffer.from("fake-mp4-bytes"));
  const take = {
    request: { prompt: "a hero runs, magenta bg", modelId: "veo-4" },
    provenance: {
      providerId: "google",
      modelId: "veo-4",
      promptSha256: sha("a hero runs, magenta bg"),
    },
  };
  writeFileSync(p.takeRecord("hero", "run", "t-001"), JSON.stringify(take));
  const r = backfillArt(root);
  const rel = `${STORE_REL}/hero/actions/run/takes/t-001/clip.mp4`;
  const rec = byPath(root, rel);
  assert.equal(rec.prompt.sent, "a hero runs, magenta bg");
  assert.equal(rec.confidence, "exact");
  assert.equal(rec.generator.model, "veo-4");
  assert.ok(r.enriched.exact >= 1);
});

test("a taste/approved.jsonl row enriches approved:true", () => {
  const root = repo();
  put(root, "art/fav.png", png(5));
  put(root, TASTE_APPROVED, jsonl([{ key: "fav", payloadRef: "art/fav.png", prompt: "p" }]));
  backfillArt(root);
  assert.equal(byPath(root, "art/fav.png").approved, true);
});

test("running backfill twice adds no duplicate records or events", () => {
  const root = repo();
  put(root, "art/hero.png", png(1));
  put(root, TASTE_APPROVED, jsonl([{ key: "h", payloadRef: "art/hero.png" }]));
  put(
    root,
    COST_LEDGER,
    jsonl([{ provider: "openai", model: "m", payloadRef: "art/hero.png", outcome: "pass" }]),
  );
  backfillArt(root);
  const n = readEvents(root).events.length;
  const recs = loadIndex(root).records.size;
  backfillArt(root);
  assert.equal(readEvents(root).events.length, n);
  assert.equal(loadIndex(root).records.size, recs);
});

function tree(dir, out = new Map(), base = dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, e.name);
    if (e.isDirectory()) tree(abs, out, base);
    else out.set(abs.slice(base.length), statSync(abs).mtimeMs);
  }
  return out;
}

test("--dry-run writes nothing and still reports what it would do", () => {
  const root = repo();
  put(root, "art/hero.png", png(1));
  put(
    root,
    COST_LEDGER,
    jsonl([{ provider: "openai", model: "m", payloadRef: "art/hero.png", outcome: "pass" }]),
  );
  const before = tree(root);
  const r = backfillArt(root, { dryRun: true });
  assert.deepEqual(tree(root), before);
  assert.equal(r.scanned, 1);
  assert.equal(r.enriched.partial, 1);
});

test("a user-set source is never overwritten by a backfill pass", async () => {
  const { setSource } = await import("./art-source.mjs");
  const root = repo();
  put(root, "art/hero.png", png(1));
  backfillArt(root); // registers it (observed, no source)
  setSource(root, { path: "art/hero.png", kind: "screenshot" });
  put(
    root,
    COST_LEDGER,
    jsonl([
      { provider: "openai", model: "gpt-image-2", payloadRef: "art/hero.png", outcome: "pass" },
    ]),
  );
  backfillArt(root);
  const rec = byPath(root, "art/hero.png");
  assert.equal(rec.provenance, "user-set");
  assert.equal(rec.origin, "rendered");
  assert.equal(rec.source.kind, "screenshot");
});
