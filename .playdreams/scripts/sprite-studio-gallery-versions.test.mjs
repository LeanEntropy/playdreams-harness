// The unified gallery's page side (plan 2026-11-18 Task 9): card states, the In progress chip and
// its query state, the version viewer's rows, the closed technical details, the worktree-only
// detail, the polling predicate and the (sha256, rev)-keyed media of an open viewer.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createViewer, pollStep } from "./sprite-studio-assets/gallery-versions.js";
import {
  mediaKey,
  mediaList,
  renderAssetDetail,
  renderVersions,
  versionLabel,
} from "./sprite-studio-assets/gallery-versions-view.js";
import {
  listQuery,
  queryFromState,
  renderFilters,
  renderGrid,
  stateFromQuery,
} from "./sprite-studio-assets/gallery-view.js";

const S1 = "1".repeat(64);
const S2 = "2".repeat(64);
const R1 = "a".repeat(64);
const R2 = "b".repeat(64);
const R3 = "c".repeat(64);
const PID = `p-${"0".repeat(24)}`;
const NOW = Date.parse("2026-11-18T12:00:00Z");

const base = { artId: "a1", path: "Game/art/hero.png", kind: "image", location: "build" };
const ids = { origin: "generated", actor: "agent:jen", pathId: PID, sha256: S1, rev: R1 };
const item = (over = {}) => ({ ...base, ...ids, versionCount: 1, ...over });

const detail = (branch, folder, head = "abcdef1234567") => ({ branch, folder, head });
const record = { artId: "a1", origin: "generated", actor: "agent:jen", model: "m1" };
const v0 = { sha256: S1, rev: R1, kind: "current", committed: null, pending: false, w: 64, h: 64 };
const v1 = { bytes: 1200, mtimeMs: NOW - 3_600_000, copies: 1, checkouts: ["w-main"] };
const v2 = { label: null, labelSource: null, record, detail: [detail("main", "harness")] };
const version = (over = {}) => ({ ...v0, ...v1, ...v2, ...over });
const asset = (over = {}) => ({
  ok: true,
  path: "Game/art/hero.png",
  pathId: PID,
  location: "build",
  current: { sha256: S1, artId: "a1", rev: R1 },
  default: S1,
  versions: [
    version(),
    version({
      sha256: S2,
      rev: R2,
      kind: "modified",
      pending: true,
      copies: 2,
      checkouts: ["w-111111111111", "w-222222222222"],
      label: "Sharper outline for the hero",
      labelSource: "task",
      record: null,
      detail: [detail("feat/secret-branch", "wt-folder-one"), detail(null, "wt-folder-two")],
    }),
  ],
  deletedIn: [],
  moved: null,
  ...over,
});

test("a card shows the In progress pill, with the pending count only when more than one", () => {
  const one = renderGrid([
    item({ versionCount: 2, pending: { versions: 1, kinds: ["modified"] } }),
  ]);
  assert.match(one, /class="badge run g-prog">In progress<\/span>/);
  const two = renderGrid([item({ versionCount: 3, pending: { versions: 2, kinds: ["added"] } })]);
  assert.match(two, /In progress &middot; 2</);
  assert.doesNotMatch(one, /g-stack/, "the pill replaces the versions glyph");
});

test("a card with versions but none in progress shows only the quiet versions glyph", () => {
  const html = renderGrid([item({ versionCount: 2 })]);
  assert.match(html, /class="g-stack"[^>]*aria-label="2 versions"/);
  assert.doesNotMatch(html, /In progress/);
  const plain = renderGrid([item()]);
  assert.doesNotMatch(plain, /g-stack|In progress/);
});

test("a versioned card loads its (sha256, rev) preview; a legacy card keeps the file URL", () => {
  const html = renderGrid([item()]);
  assert.ok(
    html.includes(`data-src="/api/art-studio/gallery/preview/${PID}/${S1}?s=256&amp;r=${R1}"`),
  );
  assert.ok(html.includes(`data-key="${S1}:${R1}:256"`));
  const legacy = renderGrid([item({ pathId: undefined, sha256: undefined, rev: undefined })]);
  assert.match(legacy, /data-src="\/api\/art-studio\/gallery\/file\/a1"/);
});

test("a worktree-only card (artId null) selects by its pathId and never names a checkout", () => {
  const html = renderGrid([
    item({
      artId: null,
      origin: "unknown",
      actor: "unknown",
      pending: { versions: 1, kinds: ["added"] },
    }),
  ]);
  assert.match(html, new RegExp(`data-art="${PID}"`));
  assert.doesNotMatch(html, /data-art=""|gallery\/file\//);
  assert.doesNotMatch(html, /unknown provenance/, "provenance lives in the drawer (G7)");
});

test("the In Progress chip is the last category chip, counts, and hides without an index", () => {
  const facets = { category: { all: 9, game: 2, marketing: 0, progress: 4 } };
  const on = renderFilters(facets, stateFromQuery("?inProgress=1"), { available: true });
  assert.match(
    on,
    /data-category="marketing"[\s\S]*class="g-chip on" data-category="progress"[^>]*aria-pressed="true">In Progress <span class="n">4/,
  );
  assert.equal((on.match(/data-category="progress"/g) ?? []).length, 1, "one chip");
  const off = renderFilters(facets, stateFromQuery(""), { available: false });
  assert.doesNotMatch(off, /data-category="progress"/);
  assert.doesNotMatch(renderFilters(facets, stateFromQuery("")), /data-category="progress"/);
});

test("category=progress round-trips the query and only reaches the API with versions=1", () => {
  const s = stateFromQuery("?inProgress=1&kind=image");
  assert.equal(s.category, "progress");
  assert.equal(stateFromQuery(`?${queryFromState(s)}`).category, "progress");
  assert.equal(stateFromQuery("?inProgress=yes").category, "", "only 1 means on");
  assert.match(
    listQuery(s, 0, 60),
    /^gallery\?category=progress&kind=image&versions=1&offset=0&limit=60$/,
  );
  assert.equal(listQuery(stateFromQuery(""), 0, 60), "gallery?versions=1&offset=0&limit=60");
  const older = listQuery({ ...s, versions: "all" }, 0, 60);
  assert.match(older, /versions=all/);
  assert.doesNotMatch(older, /progress|versions=1/, "older versions is the plain gallery");
});

test("version labels come from the server's label source, never a branch; Main project first", () => {
  const [cur, other] = asset().versions;
  assert.equal(versionLabel(cur, NOW), "Main project");
  assert.equal(versionLabel(other, NOW), "Sharper outline for the hero");
  assert.equal(
    versionLabel({ ...other, labelSource: "commit", label: "tweak run cycle" }, NOW),
    "Latest change: tweak run cycle",
  );
  assert.equal(
    versionLabel({ ...other, labelSource: null, label: null }, NOW),
    "Working copy · changed 1 h ago",
  );
});

test("the viewer rows: default first, shared copies counted, Compare only on another version", () => {
  const a = asset();
  const html = renderVersions(a, { selected: S1, compare: false }, NOW);
  assert.match(html, /<h3 class="g-h">Versions<\/h3>/);
  const rows = [...html.matchAll(/data-version="([0-9a-f]{64})"/g)].map((m) => m[1]);
  assert.deepEqual(rows, [S1, S2]);
  assert.match(html, /in 2 working copies/);
  assert.doesNotMatch(html, /data-vcompare/);
  const sel = renderVersions(a, { selected: S2, compare: true }, NOW);
  assert.match(sel, /data-vcompare[^>]*aria-pressed="true"/);
  assert.equal((sel.match(/class="g-preview checker"/g) ?? []).length, 2, "side by side");
  assert.equal(renderVersions(asset({ versions: [version()] }), { selected: S1 }, NOW), "");
});

test("deleted and moved are one line each", () => {
  const a = asset({
    versions: [version()],
    deletedIn: [{ checkoutId: "w-1", label: null, labelSource: null, detail: detail("b", "f") }],
    moved: { to: [{ path: "Game/art/hero/run.png", checkouts: ["w-1"] }], from: [] },
  });
  const html = renderVersions(a, { selected: S1 }, NOW);
  assert.match(html, /<p class="g-vnote">Deleted in a working copy<\/p>/);
  assert.match(html, /<p class="g-vnote">Moved to <code>Game\/art\/hero\/run\.png<\/code><\/p>/);
});

test("technical details are closed and the only place a branch, folder or commit is rendered", () => {
  const html = renderVersions(asset(), { selected: S2, compare: true }, NOW);
  const block = /<details class="g-tech">[\s\S]*?<\/details>/.exec(html)?.[0] ?? "";
  assert.ok(block, "a details block");
  assert.doesNotMatch(block, /<details[^>]*\bopen\b/, "closed by default");
  for (const raw of ["feat/secret-branch", "wt-folder-one", "wt-folder-two", "abcdef1"]) {
    assert.ok(block.includes(raw), raw);
    assert.equal(html.replace(block, "").includes(raw), false, `${raw} outside the details`);
  }
  const card = renderGrid([
    item({ versionCount: 2, pending: { versions: 1, kinds: ["modified"] } }),
  ]);
  assert.doesNotMatch(card, /secret-branch|wt-folder/);
});

test("a worktree-only detail previews its default and offers only the actions that apply", () => {
  const a = asset({ current: null, default: S2, versions: [asset().versions[1]] });
  const html = renderAssetDetail(a);
  assert.match(html, /id="g-close"/);
  assert.match(html, /data-vslot="main"/);
  assert.doesNotMatch(html, /studio_work_on|studio_sprites_open|data-work|gallery\/file\//);
  assert.doesNotMatch(html, /secret-branch|wt-folder/);
  const media = mediaList(a, { selected: S2, standalone: true });
  assert.deepEqual(
    media.find((m) => m.slot === "main"),
    {
      slot: "main",
      key: mediaKey(S2, R2),
      url: `/api/art-studio/gallery/version/${PID}/${S2}`,
    },
  );
});

test("the polling predicate waits on an incomplete scan or index and spots a moved rev", () => {
  const r = (over = {}) => ({
    registryRev: 10,
    scan: { complete: true },
    index: { available: true, complete: true, rev: 3 },
    ...over,
  });
  const first = pollStep(null, r());
  assert.deepEqual(first, {
    wait: false,
    changed: false,
    seen: { registryRev: 10, indexRev: 3, starsRev: null },
  });
  assert.equal(pollStep(first.seen, r({ scan: { complete: false } })).wait, true);
  assert.equal(
    pollStep(first.seen, r({ index: { available: true, complete: false, rev: 3 } })).wait,
    true,
  );
  assert.equal(
    pollStep(first.seen, r({ index: { available: false, complete: false, rev: 0 } })).wait,
    false,
  );
  assert.equal(pollStep(first.seen, r()).changed, false);
  assert.equal(pollStep(first.seen, r({ registryRev: 11 })).changed, true);
  assert.equal(
    pollStep(first.seen, r({ index: { available: true, complete: true, rev: 4 } })).changed,
    true,
  );
});

function harness(assets) {
  const calls = [];
  const media = [];
  let painted = null;
  const viewer = createViewer({
    fetchJson: async (path) => {
      calls.push(path);
      return assets.shift();
    },
    media: (key, url) => {
      media.push({ key, url });
      return Promise.resolve(`blob:${key}`);
    },
    paint: (html) => {
      painted = html;
    },
    now: () => NOW,
  });
  return { viewer, calls, media, painted: () => painted };
}

test("selecting a version changes no list state and fetches nothing but its media", async () => {
  const h = harness([asset()]);
  const state = stateFromQuery("?kind=image&inProgress=1");
  const before = JSON.stringify(state);
  await h.viewer.open(PID);
  assert.deepEqual(h.calls, [`gallery/asset/${PID}`]);
  h.viewer.select(S2);
  assert.equal(h.viewer.state().selected, S2);
  assert.deepEqual(h.calls, [`gallery/asset/${PID}`], "no list or asset refetch");
  assert.equal(JSON.stringify(state), before);
  assert.ok(
    h.media.some((m) => m.key === mediaKey(S2, R2) && m.url.endsWith(`/version/${PID}/${S2}`)),
  );
  assert.match(h.painted(), new RegExp(`data-version="${S2}"[^>]*aria-pressed="true"`));
});

test("an open viewer fetches a new preview after a dependency-only edit", async () => {
  const edited = asset();
  edited.versions = edited.versions.map((v) => (v.sha256 === S2 ? { ...v, rev: R3 } : v));
  const h = harness([asset(), edited]);
  await h.viewer.open(PID);
  h.viewer.select(S2);
  const keys = () => h.media.map((m) => m.key);
  assert.ok(keys().includes(`${S2}:${R2}:96`));
  await h.viewer.refresh();
  assert.equal(h.viewer.state().selected, S2, "the selection survives the refresh");
  assert.ok(keys().includes(`${S2}:${R3}:96`), "new tile preview under the new rev");
  assert.ok(keys().includes(mediaKey(S2, R3)), "new main preview under the new rev");
  const fresh = h.media.find((m) => m.key === `${S2}:${R3}:96`);
  assert.match(fresh.url, new RegExp(`r=${R3}$`));
});
