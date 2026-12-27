import assert from "node:assert/strict";
import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  buildGalleryItems,
  collectGalleryItems,
  readGalleryLedgers,
  renderGalleryBody,
  resolveGalleryRoots,
} from "./companion-gallery.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const now = () => "2026-07-19T00:00:00Z";
// A fixed mtime for an on-disk-but-unlogged file (utimes takes Date/seconds).
const setMtime = (p, iso) => utimesSync(p, new Date(iso), new Date(iso));

function tmp(prefix) {
  return makeTempDir(prefix);
}

test("collectGalleryItems: newest-first, ledger captions/notes applied, unlogged falls back to mtime+filename", () => {
  const root = tmp("gallery-");
  try {
    mkdirSync(join(root, "art", "web"), { recursive: true });
    for (const f of ["hero.png", "tile.png", "orphan.png"])
      writeFileSync(join(root, "art", f), "x");
    writeFileSync(join(root, "art", "web", "wood.png"), "x");
    setMtime(join(root, "art", "orphan.png"), "2026-07-09T00:00:00Z");

    const ledgers = {
      cost: [
        {
          outcome: "pass",
          payloadRef: "art/hero.png",
          ts: "2026-07-10T00:00:00Z",
          prompt: "glowing hero knight",
        },
        {
          outcome: "pass",
          payloadRef: "art/tile.png",
          ts: "2026-07-12T00:00:00Z",
          notes: "ruby tile",
          assetKey: "tile-ruby",
        },
        { outcome: "fail", payloadRef: "art/reject.png", ts: "2026-07-14T00:00:00Z", notes: "bad" },
      ],
      taste: [],
      assetSources: [
        {
          file: "art/web/wood.png",
          ts: "2026-07-11T00:00:00Z",
          attribution: "by Example Artist (CC0)",
          sourcePage: "https://example.com/assets",
        },
      ],
    };
    const items = collectGalleryItems({
      roots: [{ abs: join(root, "art"), rel: "art" }],
      ledgers,
      now,
    });

    assert.deepEqual(
      items.map((i) => i.img),
      ["art/tile.png", "art/web/wood.png", "art/hero.png", "art/orphan.png"],
      "newest-first by ledger ts, then mtime",
    );
    assert.equal(
      items[0].caption,
      "ruby tile",
      "cost-ledger notes become the caption when no prompt",
    );
    assert.equal(
      items.find((i) => i.img === "art/web/wood.png").caption,
      "by Example Artist (CC0)",
    );
    assert.equal(items.find((i) => i.img === "art/hero.png").caption, "glowing hero knight");
    assert.equal(
      items.find((i) => i.img === "art/orphan.png").caption,
      "orphan",
      "unlogged image falls back to its filename",
    );
    assert.ok(
      !items.some((i) => i.img === "art/reject.png"),
      "a non-pass (failed) ledger row is excluded",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("collectGalleryItems: an approved-taste prompt takes caption precedence and floats the item by its ts", () => {
  const root = tmp("gallery-taste-");
  try {
    mkdirSync(join(root, "art"), { recursive: true });
    writeFileSync(join(root, "art", "hero.png"), "x");
    const ledgers = {
      cost: [
        {
          outcome: "pass",
          payloadRef: "art/hero.png",
          ts: "2026-07-10T00:00:00Z",
          prompt: "cost prompt",
        },
      ],
      taste: [
        {
          key: "hero",
          payloadRef: "art/hero.png",
          ts: "2026-07-13T00:00:00Z",
          prompt: "taste prompt hero",
        },
      ],
      assetSources: [],
    };
    const items = collectGalleryItems({
      roots: [{ abs: join(root, "art"), rel: "art" }],
      ledgers,
      now,
    });
    assert.equal(items[0].caption, "taste prompt hero", "taste prompt wins caption precedence");
    assert.equal(
      items[0].ts,
      "2026-07-13T00:00:00Z",
      "ts is the most recent mention across ledgers",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("collectGalleryItems: a missing root is skipped, not thrown", () => {
  const root = tmp("gallery-missing-");
  try {
    let items;
    assert.doesNotThrow(() => {
      items = collectGalleryItems({
        roots: [{ abs: join(root, "does-not-exist"), rel: "nope" }],
        ledgers: {},
        now,
      });
    });
    assert.deepEqual(items, [], "no images, no throw");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("collectGalleryItems: no roots / no images -> empty array", () => {
  assert.deepEqual(collectGalleryItems({ roots: [], ledgers: {}, now }), []);
  assert.deepEqual(collectGalleryItems({ now }), []);
});

test("collectGalleryItems: caps at the newest N", () => {
  const root = tmp("gallery-cap-");
  try {
    mkdirSync(join(root, "art"), { recursive: true });
    for (let i = 0; i < 5; i++) {
      const p = join(root, "art", `img${i}.png`);
      writeFileSync(p, "x");
      setMtime(p, `2026-07-0${i + 1}T00:00:00Z`); // img4 newest
    }
    const items = collectGalleryItems({
      roots: [{ abs: join(root, "art"), rel: "art" }],
      ledgers: {},
      now,
      cap: 3,
    });
    assert.equal(items.length, 3, "cap honored");
    assert.deepEqual(
      items.map((i) => i.img),
      ["art/img4.png", "art/img3.png", "art/img2.png"],
      "keeps the newest 3 by mtime",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("resolveGalleryRoots: defaults, JEN_GALLERY_ROOTS override, and screenshots shifts with gameDir", () => {
  const root = tmp("gallery-roots-");
  try {
    const def = resolveGalleryRoots(root, {});
    assert.deepEqual(
      def.map((r) => r.rel),
      ["art", "screenshots", ".playdreams/var/screenshots/web"],
      "default three roots",
    );
    assert.equal(
      def[1].abs,
      join(root, "screenshots"),
      "screenshots abs at repo root when gameDir is .",
    );

    const over = resolveGalleryRoots(root, { JEN_GALLERY_ROOTS: "art, custom/dir" });
    assert.deepEqual(
      over.map((r) => r.rel),
      ["art", "custom/dir"],
      "env override parsed",
    );

    mkdirSync(join(root, ".playdreams"), { recursive: true });
    writeFileSync(join(root, ".playdreams", "config.json"), JSON.stringify({ gameDir: "Game" }));
    const shifted = resolveGalleryRoots(root, {});
    assert.equal(shifted[1].rel, "Game/screenshots", "screenshots rel shifts with gameDir");
    assert.equal(
      shifted[1].abs,
      join(root, "Game", "screenshots"),
      "screenshots abs shifts with gameDir",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("readGalleryLedgers: reads cost/taste jsonl + asset-sources json, robust to missing", () => {
  const root = tmp("gallery-ledgers-");
  try {
    assert.deepEqual(
      readGalleryLedgers(root),
      { cost: [], taste: [], assetSources: [] },
      "missing -> empty",
    );

    mkdirSync(join(root, ".playdreams", "var", "jen", "taste"), { recursive: true });
    writeFileSync(
      join(root, ".playdreams", "var", "jen", "cost-ledger.jsonl"),
      `${JSON.stringify({ outcome: "pass", payloadRef: "art/a.png", ts: "1" })}\n${JSON.stringify({ outcome: "fail", payloadRef: "art/b.png", ts: "2" })}\n`,
    );
    writeFileSync(
      join(root, ".playdreams", "var", "jen", "taste", "approved.jsonl"),
      `${JSON.stringify({ key: "a", payloadRef: "art/a.png", ts: "3" })}\n`,
    );
    writeFileSync(
      join(root, ".playdreams", "var", "jen", "asset-sources.json"),
      JSON.stringify([{ file: "art/web/c.png", ts: "4", attribution: "CC0" }]),
    );
    const led = readGalleryLedgers(root);
    assert.equal(led.cost.length, 2, "all cost rows read (pass-filter is a downstream concern)");
    assert.equal(led.taste.length, 1);
    assert.equal(led.assetSources.length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("buildGalleryItems: composes roots + ledgers from a project root", () => {
  const root = tmp("gallery-build-");
  try {
    mkdirSync(join(root, "art"), { recursive: true });
    writeFileSync(join(root, "art", "x.png"), "x");
    mkdirSync(join(root, ".playdreams", "var", "jen"), { recursive: true });
    writeFileSync(
      join(root, ".playdreams", "var", "jen", "cost-ledger.jsonl"),
      `${JSON.stringify({ outcome: "pass", payloadRef: "art/x.png", ts: "2026-07-15T00:00:00Z", prompt: "a widget" })}\n`,
    );
    const items = buildGalleryItems(root, { env: {}, now });
    const it = items.find((i) => i.img === "art/x.png");
    assert.ok(it, "the on-disk image is found");
    assert.equal(it.caption, "a widget", "ledger prompt used as caption");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("renderGalleryBody: gallery block for items, friendly empty state for none", () => {
  const empty = renderGalleryBody([], { now });
  assert.match(empty, /No generated art yet/, "empty state present");
  assert.doesNotMatch(empty, /class="block gallery"/, "no gallery block when empty");

  const html = renderGalleryBody(
    [{ img: "art/hero.png", caption: "hero art", ts: "2026-07-10T00:00:00Z" }],
    { now },
  );
  assert.match(html, /class="block gallery"/, "reuses the bGallery renderer");
  assert.match(
    html,
    /class="g-img" src="\.\.\/\.\.\/\.\.\/art\/hero\.png"/,
    "project-relative asset url",
  );
  assert.match(html, /hero art/, "caption rendered");
  assert.doesNotMatch(html, /class="review"/, "browse gallery is review-free");
});
