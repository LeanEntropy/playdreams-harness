// The list pages' shared toolbar (list-toolbar.js) and the Sprites clip list's filters
// (sprites-filter.js): one markup for search, facets, dates and sort on Gallery, 3D, Images and
// Sprites; the Sprites list filters and sorts in the browser over the takes it already has.
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderFilters as galleryFilters } from "./gallery-view.js";
import { renderFilters as imageFilters } from "./images-view.js";
import {
  countText,
  dateControls,
  facetSelect,
  quickRange,
  sortOf,
  sortSelect,
} from "./list-toolbar.js";
import { renderTakeList, renderTakeTiles } from "./list-view.js";
import {
  dayEdge,
  filterTakes,
  isFiltered,
  renderSpriteFilters,
  takeFacets,
} from "./sprites-filter.js";
import { SPRITE_FILTER_FACETS } from "./studio-reducer.js";

const take = (over) => ({
  characterId: "hero",
  displayName: "Hero",
  actionId: "walk",
  takeId: "t-001",
  frameCount: 4,
  thumbUrl: "/api/art-studio/x.png",
  origin: "imported-video",
  model: null,
  actor: null,
  prompt: null,
  createdAt: "2026-12-01T10:00:00.000Z",
  ...over,
});
const TAKES = [
  take({}),
  take({
    actionId: "run",
    origin: "generated-video",
    model: "veo-3",
    actor: "agent:jen",
    prompt: "a fast run",
    createdAt: "2026-12-03T10:00:00.000Z",
  }),
  take({
    characterId: "goblin",
    displayName: "Goblin",
    actionId: "idle",
    createdAt: "2026-12-02T10:00:00.000Z",
  }),
];
const keys = (list) => list.map((t) => `${t.characterId}/${t.actionId}`);
const names = (html) =>
  [...html.matchAll(/<(?:select|input)[^>]* name="([a-z]+)"/g)].map((m) => m[1]);

test("quick ranges are local days: today, yesterday, Monday-to-today, clear", () => {
  const wed = new Date(2026, 11, 9, 15, 0); // Wednesday 9 Dec 2026
  assert.deepEqual(quickRange("today", wed), { from: "2026-12-09", to: "2026-12-09" });
  assert.deepEqual(quickRange("yesterday", wed), { from: "2026-12-08", to: "2026-12-08" });
  assert.deepEqual(quickRange("week", wed), { from: "2026-12-07", to: "2026-12-09" });
  assert.deepEqual(quickRange("clear", wed), { from: "", to: "" });
});

test("the shared pieces escape values, keep a stale selection and default the sort", () => {
  const html = facetSelect("model", "Model", { '<b>"x"</b>': 2 }, "gone");
  assert.doesNotMatch(html, /<b>"x"/);
  assert.match(html, /&lt;b&gt;&quot;x&quot;&lt;\/b&gt; \(2\)/);
  assert.match(html, /<option value="gone" selected>gone<\/option>/, "a set value stays listed");
  assert.match(
    dateControls("2026-12-01", ""),
    /name="from" data-action="studio_filter" value="2026-12-01"/,
  );
  assert.equal(
    [...dateControls("", "").matchAll(/data-range="(\w+)"/g)].map((m) => m[1]).join(),
    "today,yesterday,week,clear",
  );
  assert.equal(sortOf("random"), "newest");
  assert.match(
    sortSelect("oldest"),
    /<select name="sort" data-local="sort">.*<option value="oldest" selected>/,
  );
  assert.equal(countText(1), "1 item");
  assert.equal(countText(3, "clip"), "3 clips");
});

test("Gallery, Images and Sprites render the same toolbar pieces", () => {
  const gallery = galleryFilters({}, { from: "2026-12-01", sort: "path" }, null);
  const images = imageFilters({}, { from: "2026-12-01" }, "path");
  const sprites = renderSpriteFilters(TAKES, { from: "2026-12-01" }, "path");
  for (const html of [gallery, images, sprites]) {
    assert.ok(html.includes(dateControls("2026-12-01", "")), "the same From / To and quick ranges");
    assert.ok(html.includes(sortSelect("path")), "the same Sort");
    assert.match(html, /<input type="search" name="text"/);
  }
  assert.deepEqual(names(images), [
    "text",
    "subject",
    "tag",
    "op",
    "approved",
    "model",
    "from",
    "to",
    "sort",
  ]);
});

test("the Sprites toolbar offers the clips' own facets, with counts and the character's name", () => {
  const html = renderSpriteFilters(TAKES, { character: "hero" }, "newest");
  assert.match(html, /<form [^>]*id="sp-filters" data-action="studio_filter"/);
  assert.deepEqual(names(html), [
    "text",
    "character",
    "action",
    "origin",
    "actor",
    "model",
    "from",
    "to",
    "sort",
  ]);
  assert.match(html, /<option value="hero" selected>Hero \(2\)<\/option>/);
  assert.match(html, /<option value="veo-3">veo-3 \(1\)<\/option>/);
  assert.deepEqual(takeFacets(TAKES).origin, { "imported-video": 2, "generated-video": 1 });
  assert.deepEqual(
    Object.keys(takeFacets(TAKES)),
    SPRITE_FILTER_FACETS.filter((k) => !["text", "from", "to"].includes(k)),
  );
});

test("Sprites filters by every facet, the local days and search, then sorts like the Gallery", () => {
  assert.deepEqual(
    keys(filterTakes(TAKES)),
    ["hero/run", "goblin/idle", "hero/walk"],
    "newest first",
  );
  assert.deepEqual(keys(filterTakes(TAKES, {}, "oldest")), [
    "hero/walk",
    "goblin/idle",
    "hero/run",
  ]);
  assert.deepEqual(keys(filterTakes(TAKES, {}, "path")), ["goblin/idle", "hero/run", "hero/walk"]);
  assert.deepEqual(keys(filterTakes(TAKES, { character: "hero" })), ["hero/run", "hero/walk"]);
  assert.deepEqual(keys(filterTakes(TAKES, { model: "veo-3", actor: "agent:jen" })), ["hero/run"]);
  assert.deepEqual(keys(filterTakes(TAKES, { origin: "imported-video", action: "idle" })), [
    "goblin/idle",
  ]);
  assert.deepEqual(
    keys(filterTakes(TAKES, { text: "FAST" })),
    ["hero/run"],
    "search reads the prompt",
  );
  assert.deepEqual(keys(filterTakes(TAKES, { text: "goblin" })), ["goblin/idle"]);
  const day = (iso) => new Date(iso).toLocaleDateString("en-CA"); // the local day of a time
  const d2 = day("2026-12-02T10:00:00.000Z");
  assert.deepEqual(keys(filterTakes(TAKES, { from: d2, to: d2 })), ["goblin/idle"]);
  assert.equal(
    filterTakes([take({ createdAt: null })], { from: d2 }).length,
    0,
    "no date: out of a range",
  );
  assert.equal(dayEdge("2026-13-45x"), null);
  assert.equal(isFiltered({ text: "" }), false);
  assert.equal(isFiltered({ action: "run" }), true);
  assert.equal(TAKES[0].actionId, "walk", "the input is never reordered");
});

test("the clip list keeps the upload row and gives the toolbar its hosts above the tiles", () => {
  const html = renderTakeList(TAKES);
  const at = (s) => html.indexOf(s);
  assert.ok(at('id="upload-form"') < at('id="sp-filter-host"'));
  assert.ok(
    at('id="sp-filter-host"') < at('id="sp-total"') && at('id="sp-total"') < at('id="sp-tiles"'),
  );
  assert.ok(html.includes(renderTakeTiles(TAKES)));
  assert.doesNotMatch(renderTakeList([]), /sp-filter-host/, "no clips: no toolbar");
});
