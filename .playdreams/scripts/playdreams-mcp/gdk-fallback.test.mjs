import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "../lib/test-tmp.mjs";
import {
  FALLBACK_NOTE,
  flattenGenres,
  gdkFallbacks,
  readTaxonomyFallback,
  searchGenres,
  TAXONOMY_FALLBACK_PATH,
} from "./gdk-fallback.mjs";
import { bundledHosted } from "./hosted-defs.mjs";
import { createHostedForwarder } from "./hosted-forward.mjs";
import { FAKE_KEY, fakeUpstream, tool } from "./hosted-testkit.mjs";

const TAXONOMY = {
  categories: {
    casual: {
      displayName: "Casual",
      subcategories: {
        puzzle: {
          displayName: "Puzzle",
          genres: {
            "match-3": { displayName: "Match-3 Puzzle" },
            "solitaire-mahjong": { displayName: "Mahjong Solitaire", aliases: ["shanghai"] },
          },
        },
      },
    },
    casino: { displayName: "Casino", genres: { slots: { displayName: "Slots" } } },
  },
};
const DOC = {
  source: "test",
  fetchedAt: "2026-12-01T00:00:00.000Z",
  version: "v-test",
  taxonomy: TAXONOMY,
};
const text = (r) => r.content.map((c) => c.text).join("\n");
// The fallback answer is the first content item; a no-key call may append the sign-in offer (C4).
const body = (r) => JSON.parse(r.content[0].text);

function fallbackFile(content = DOC) {
  const dir = makeTempDir("pd-gdkfb-");
  const path = join(dir, "genre-taxonomy.fallback.json");
  if (content !== null)
    writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
  return path;
}

async function setup({ key = FAKE_KEY, path = fallbackFile(), upstream = {} } = {}) {
  const up = await fakeUpstream({ key: FAKE_KEY, tools: [tool("get_taxonomy")], ...upstream });
  const changes = [];
  const fwd = createHostedForwarder({
    root: makeTempDir("pd-gdkfb-root-"),
    upstreams: [{ group: "gdk", server: "pd-game-design-knowledge", url: up.pdUrl }],
    getKey: () => key,
    fetchImpl: up.fetchImpl,
    fallbacks: gdkFallbacks({ path }),
    timeoutMs: 2000,
    onTools: (_g, tools) => changes.push(tools.map((t) => t.name)),
  });
  return { up, fwd, changes };
}

test("the bundled snapshot is a readable taxonomy with genres and metadata", () => {
  const r = readTaxonomyFallback(TAXONOMY_FALLBACK_PATH);
  assert.equal(r.error, undefined);
  assert.ok(r.doc.source && r.doc.fetchedAt && r.doc.version);
  assert.equal(r.doc.title, "PlayDreams Taxonomy");
  assert.ok(flattenGenres(r.doc.taxonomy).length >= 50);
});

test("a live answer is served as-is and never reads the fallback file", async (t) => {
  // A corrupt file would turn any read into an error; the live text must come back untouched.
  const s = await setup({
    path: fallbackFile("{corrupt"),
    upstream: { onCall: () => ({ content: [{ type: "text", text: "LIVE-TAXONOMY" }] }) },
  });
  t.after(() => s.up.close());
  await s.fwd.ensure("gdk");
  const r = await s.fwd.call("gdk_get_taxonomy", {});
  assert.equal(r.isError, undefined);
  assert.match(text(r), /LIVE-TAXONOMY/);
  assert.doesNotMatch(text(r), /fallback/);
  assert.equal(r._meta, undefined);
});

test("no key: the offline copy answers with the fallback marker, and its tools are listed", async (t) => {
  const s = await setup({ key: null });
  t.after(() => s.up.close());
  await s.fwd.ensure("gdk");
  // A cold canonical group lists every bundled gdk tool (C4), the two offline-answered ones included.
  const listed = s.changes.at(-1);
  assert.deepEqual(
    listed,
    bundledHosted()
      .map((t) => t.name)
      .filter((n) => n.startsWith("gdk_")),
  );
  for (const n of ["gdk_get_taxonomy", "gdk_search_genres"]) assert.ok(listed.includes(n), n);
  const r = await s.fwd.call("gdk_get_taxonomy", {});
  const b = body(r);
  assert.equal(b.title, "PlayDreams Taxonomy");
  assert.equal(b.fallback, true);
  assert.equal(b.fetchedAt, DOC.fetchedAt);
  assert.equal(b.note, FALLBACK_NOTE);
  assert.deepEqual(b.taxonomy, TAXONOMY);
  assert.equal(r._meta["playdreams/fallback"], true);
  assert.ok(r.content.length <= 2, "at most the answer plus the one sign-in offer");
  if (r.content[1]) assert.match(r.content[1].text, /^\[PlayDreams sign-in\]/);
  assert.equal(s.up.requests.length, 0, "no request without a key");
});

test("a refused key (401) falls back with the marker", async (t) => {
  const s = await setup({ key: "pdk_wrong" });
  t.after(() => s.up.close());
  const b = body(await s.fwd.call("gdk_get_taxonomy", {}));
  assert.equal(b.fallback, true);
  assert.match(b.reason, /refused/);
});

test("an unreachable upstream falls back with the marker; search filters locally", async (t) => {
  const s = await setup({ upstream: { status: { initialize: 503 } } });
  t.after(() => s.up.close());
  const b = body(await s.fwd.call("gdk_search_genres", { query: "shanghai" }));
  assert.equal(b.fallback, true);
  assert.match(b.reason, /unreachable/);
  assert.equal(b.results[0].id, "casual/puzzle/solitaire-mahjong");
});

test("a non-fallback gdk tool keeps the plain auth error", async (t) => {
  const s = await setup({ key: null });
  t.after(() => s.up.close());
  const r = await s.fwd.call("gdk_get_genre_details", {});
  assert.equal(r.isError, true);
  assert.match(text(r), /No PlayDreams key/);
});

test("a missing or corrupt fallback gives a clean error, never a throw", async () => {
  for (const [content, re] of [
    [null, /missing/],
    ["{not json", /not valid JSON/],
    [JSON.stringify({ source: "x" }), /holds no taxonomy/],
  ]) {
    const fb = gdkFallbacks({ path: fallbackFile(content) });
    const r = fb.gdk_get_taxonomy.run({}, "no-key");
    assert.equal(r.isError, true);
    assert.match(text(r), re);
    assert.match(text(r), /unavailable/);
  }
});

test("the playdreams view is not in the offline copy: a clean error", () => {
  const r = gdkFallbacks({ path: fallbackFile() }).gdk_get_taxonomy.run(
    { view: "playdreams" },
    "no-key",
  );
  assert.equal(r.isError, true);
  assert.match(text(r), /only the "gdk" view/);
});

test("searchGenres ranks exact names first, clamps the limit, ignores an empty query", () => {
  assert.equal(searchGenres(TAXONOMY, "match-3")[0].id, "casual/puzzle/match-3");
  assert.equal(searchGenres(TAXONOMY, "slots")[0].id, "casino/slots");
  assert.equal(searchGenres(TAXONOMY, "puzzle", 1).length, 1);
  assert.deepEqual(searchGenres(TAXONOMY, "  "), []);
});
