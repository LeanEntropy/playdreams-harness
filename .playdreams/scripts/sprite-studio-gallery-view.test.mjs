import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CATEGORY_CHIPS,
  listQuery,
  queryFromState,
  renderDetail,
  renderFilters,
  renderGrid,
  stateFromQuery,
} from "./sprite-studio-assets/gallery-view.js";

const item = (over = {}) => ({
  artId: "a1",
  path: "Game/art/hero.png",
  kind: "image",
  mediaType: "image/png",
  w: 64,
  h: 64,
  location: "build",
  inBuild: true,
  origin: "generated",
  actor: "agent:jen",
  model: "gpt-image-1",
  createdAt: "2026-11-01T10:00:00.000Z",
  label: null,
  costUsd: 0.04,
  missing: false,
  changed: false,
  supersededBy: null,
  ...over,
});

const record = (over = {}) => ({
  artId: "a1",
  file: { path: "Game/art/hero.png", kind: "image", mediaType: "image/png", w: 64, h: 64 },
  origin: "generated",
  actor: { type: "agent", name: "jen" },
  createdAt: "2026-11-01T10:00:00.000Z",
  generator: {
    tool: "jen-generate",
    provider: "openai",
    model: "gpt-image-1",
    op: "edit",
    params: { size: "1024x1024" },
  },
  prompt: { user: "a hero", sent: "a hero, flat colours", sha256: "x" },
  refs: [],
  cost: { estUsd: 0.04, actualUsd: null, basis: "table" },
  parents: [],
  supersedes: null,
  supersededBy: null,
  ...over,
});

const meta = { location: "build", inBuild: true, missing: false, changed: false };

test("renderGrid escapes a path carrying markup", () => {
  const html = renderGrid([item({ path: "Game/<script>alert(1)</script>.png" })]);
  assert.equal(html.includes("<script>"), false);
  assert.ok(html.includes("&lt;script&gt;"));
});

test("renderGrid renders a changed tile with no image source", () => {
  for (const over of [{ changed: true }, { supersededBy: "a2" }]) {
    const html = renderGrid([item(over)]);
    assert.match(html, /file changed/);
    assert.equal(/<img/.test(html), false, JSON.stringify(over));
    assert.equal(/data-src=/.test(html), false, JSON.stringify(over));
  }
});

test("renderGrid flags missing files and video tiles", () => {
  assert.match(renderGrid([item({ missing: true })]), /missing/);
  const video = renderGrid([item({ kind: "video", mediaType: "video/mp4", path: "a/b.mp4" })]);
  assert.equal(/<img|<video/.test(video), false, "a video tile is an icon, never a player");
  assert.match(renderGrid([item()]), /data-src="\/api\/art-studio\/gallery\/file\/a1"/);
});

test("renderDetail shows the sent prompt verbatim and escaped, and both prompts when they differ", () => {
  const sent = 'a <b>"hero"</b> & co';
  const html = renderDetail(record({ prompt: { user: "a hero", sent } }), meta);
  assert.ok(html.includes("a &lt;b&gt;&quot;hero&quot;&lt;/b&gt; &amp; co"));
  assert.equal(html.includes('<b>"hero"</b>'), false);
  assert.match(html, /a hero/);
  const same = renderDetail(record({ prompt: { user: "same", sent: "same" } }), meta);
  assert.equal((same.match(/>same</g) ?? []).length, 1, "one prompt shown when they match");
});

test("renderDetail labels an inexact ref as remote and thumbnails an exact one", () => {
  const sha = "a".repeat(64);
  const html = renderDetail(
    record({
      refs: [
        {
          role: "style",
          path: "r.png",
          sha256: sha,
          blob: `blobs/${sha}.png`,
          url: null,
          exact: true,
        },
        {
          role: "pose",
          path: null,
          sha256: null,
          blob: null,
          url: "https://x/y.png",
          exact: false,
        },
      ],
    }),
    meta,
  );
  assert.match(html, /remote ref, bytes not kept/);
  assert.ok(html.includes(`data-src="/api/art-studio/gallery/ref/${sha}"`));
  assert.match(html, /style/);
  assert.match(html, /pose/);
});

test("renderDetail shows cost unknown — never $0 — for an unknown basis or a null cost", () => {
  for (const cost of [
    { estUsd: null, actualUsd: null, basis: "unknown" },
    { estUsd: 0, actualUsd: null, basis: "unknown" },
    null,
  ]) {
    const html = renderDetail(record({ cost }), meta);
    assert.match(html, /cost unknown/, JSON.stringify(cost));
    assert.equal(/\$0(\.0+)?\b/.test(html), false, JSON.stringify(cost));
  }
  assert.match(renderDetail(record(), meta), /\$0\.04[^<]*table/);
});

test("renderDetail links each child id and shows none for an empty list", () => {
  const html = renderDetail(record(), { ...meta, children: ["a-kid-1", "a-kid-2"] });
  assert.match(
    html,
    /<dt>Children<\/dt><dd><a [^>]*data-art="a-kid-1"[^<]*<\/a> <a [^>]*data-art="a-kid-2"/,
  );
  assert.match(
    renderDetail(record(), { ...meta, children: [] }),
    /<dt>Children<\/dt><dd><span class="dim">none/,
  );
});

test("renderDetail shows the changed state instead of a preview", () => {
  const html = renderDetail(record(), { ...meta, changed: true });
  assert.match(html, /file changed/);
  assert.equal(/gallery\/file\//.test(html), false);
});

test("renderDetail plays video only in the detail view", () => {
  const html = renderDetail(
    record({ file: { path: "v.mp4", kind: "video", mediaType: "video/mp4" } }),
    meta,
  );
  assert.match(html, /<video[^>]*controls/);
});

// Starred (349c6c6a), No source (66085a2d), Agent output (bf08f86e) and Screenshots (owner request
// 2026-12-16) joined the original four.
test("renderFilters renders exactly the eight category chips with counts; In Progress needs the index", () => {
  const facets = { category: { all: 6, game: 3, marketing: 1, progress: 2 } };
  const html = renderFilters(facets, stateFromQuery("?category=marketing"), { available: true });
  const chips = [
    ...html.matchAll(
      /class="g-chip[^"]*" data-category="([^"]*)"[^>]*>([^<]*)<span class="n">(\d+)/g,
    ),
  ];
  assert.deepEqual(
    chips.map((m) => [m[1], m[2].trim(), Number(m[3])]),
    [
      ["", "All", 6],
      ["game", "In Game", 3],
      ["marketing", "Marketing", 1],
      ["progress", "In Progress", 2],
      ["starred", "Starred", 0],
      ["nosource", "No source", 0],
      ["agent", "Agent output", 0],
      ["screenshots", "Screenshots", 0],
    ],
  );
  assert.match(html, /data-category="marketing"[^>]*aria-pressed="true"/);
  assert.doesNotMatch(html, /WIP|Studio|In build|data-location|data-progress/);
  const noIndex = renderFilters(facets, stateFromQuery(""), { available: false });
  assert.equal(
    noIndex.match(/class="g-chip[ "]/g).length,
    7,
    "In Progress hidden without the index",
  );
});

test("old gallery URLs open the matching chip; older versions drops In Progress", () => {
  assert.equal(stateFromQuery("?location=build").category, "game");
  assert.equal(stateFromQuery("?inProgress=1").category, "progress");
  assert.equal(stateFromQuery("?location=marketing").category, "marketing");
  for (const s of ["?location=wip", "?location=studio", "?category=bogus"])
    assert.equal(stateFromQuery(s).category, "", s);
  assert.equal("location" in stateFromQuery("?location=build"), false);
  assert.match(listQuery(stateFromQuery("?category=game")), /^gallery\?category=game&versions=1&/);
  const older = listQuery({ ...stateFromQuery("?category=progress"), versions: "all" });
  assert.doesNotMatch(older, /category/);
});

test("renderFilters escapes facet values and keeps its two compact rows", () => {
  const facets = {
    category: { all: 6, game: 3, marketing: 1, progress: 2 },
    kind: { image: 5 },
    origin: { generated: 4 },
    actor: { "agent:<x>": 2 },
    model: { "gpt-image-1": 4 },
  };
  const html = renderFilters(facets, stateFromQuery(""));
  assert.equal(html.includes("agent:<x>"), false);
  assert.match(html, /id="g-rescan"/);
  // Compact: two rows (chips + search + Rescan; dropdowns + older versions), labels inside controls.
  assert.equal(html.match(/class="g-row"/g).length, 2);
  assert.match(html.split('class="g-row"')[1], /g-chips[\s\S]*name="text"[\s\S]*g-rescan/);
  assert.match(
    html.split('class="g-row"')[2],
    /name="kind"[\s\S]*name="sort"[\s\S]*name="versions"/,
  );
  assert.doesNotMatch(html, /g-field/, "no stacked label rows");
});

test("stateFromQuery(queryFromState(s)) round-trips", () => {
  const s = {
    category: "marketing",
    kind: "image",
    origin: "generated",
    actor: "agent:jen",
    model: "gpt image & co",
    from: "2026-01-01",
    to: "2026-02-01",
    text: "hero <1>",
    versions: "all",
    sort: "oldest",
  };
  assert.deepEqual(stateFromQuery(queryFromState(s)), s);
  assert.deepEqual(stateFromQuery(`?${queryFromState(s)}`), s);
  const empty = stateFromQuery("");
  assert.deepEqual(stateFromQuery(queryFromState(empty)), empty);
  assert.equal(queryFromState(empty), "", "defaults leave the query empty");
});

test("renderDetail offers Work on this for one image file only, by artId (data-work, not data-art)", () => {
  const html = renderDetail(record(), meta);
  assert.match(html, /data-action="studio_work_on" data-work="a1"/);
  const video = record({ file: { path: "Game/a.mp4", kind: "video" } });
  assert.doesNotMatch(renderDetail(video, meta), /studio_work_on/);
  const set = record({
    file: { path: "Game/set", members: [{ path: "a.png" }, { path: "b.png" }] },
  });
  assert.doesNotMatch(renderDetail(set, meta), /studio_work_on/);
  assert.doesNotMatch(renderDetail(record(), { ...meta, missing: true }), /studio_work_on/);
});

test("the detail preview opens full screen from the record's own file URL", () => {
  assert.match(renderDetail(record(), meta), /data-full="[^"]*\/file\/a1" tabindex="0"/);
});

test("the Agent output chip and its query round-trip", () => {
  assert.ok(CATEGORY_CHIPS.some((c) => JSON.stringify(c) === '["agent","Agent output","agent"]'));
  assert.equal(stateFromQuery("category=agent").category, "agent");
});
