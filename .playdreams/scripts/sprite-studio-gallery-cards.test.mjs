// Gallery cards and branch-only previews (plan 2026-11-20 §8, §11, task G7): a card carries the file
// name, the category badges and a video's duration only; the drawer keeps provenance and names a
// plain still "Animate in Sprites"; a branch-only version previews by git id and offers no actions.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  mediaList,
  renderAssetDetail,
  renderVersions,
} from "./sprite-studio-assets/gallery-versions-view.js";
import { renderDetail, renderGrid } from "./sprite-studio-assets/gallery-view.js";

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

const S1 = "1".repeat(64);
const S2 = "2".repeat(64);
const R1 = "a".repeat(64);
const R2 = "b".repeat(64);
const PID = `p-${"0".repeat(24)}`;
const NOW = Date.parse("2026-11-18T12:00:00Z");

const detail = (branch, folder, head = "abcdef1234567") => ({ branch, folder, head });
const compact = { artId: "a1", origin: "generated", actor: "agent:jen", model: "m1" };
const v0 = { sha256: S1, rev: R1, kind: "current", committed: null, pending: false, w: 64, h: 64 };
const v1 = { bytes: 1200, mtimeMs: NOW - 3_600_000, copies: 1, checkouts: ["w-main"] };
const v2 = { label: null, labelSource: null, record: compact, detail: [detail("main", "harness")] };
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

// G7 (plan 2026-11-20 §8, §11): cards carry the name, category badges and a video's duration only.
test("a card shows no provenance, origin, model or actor; the drawer still shows them", () => {
  const it = item({ origin: "unknown", model: "wan-2-2", actor: "agent:jen", location: "wip" });
  const card = renderGrid([it]);
  for (const t of ["unknown provenance", "unknown", "wan-2-2", "agent:jen", "WIP", "In build"])
    assert.equal(card.includes(t), false, t);
  assert.match(card, /hero\.png/);
  const rec = record({ origin: "unknown", generator: { model: "wan-2-2", provider: "fal" } });
  const html = renderDetail(rec, meta);
  for (const t of ["unknown", "agent:jen", "wan-2-2", "a hero, flat colours", "$0.04"])
    assert.ok(html.includes(t), t);
});

test("category badges: one per category, each with title and aria-label, distinct shapes", () => {
  const all = { inGame: true, marketing: true, inProgress: true };
  const html = renderGrid([item({ categories: all })]);
  const badges = [...html.matchAll(/<span[^>]*data-cbadge[^>]*>/g)].map((m) => m[0]);
  assert.equal(badges.length, 3);
  for (const b of badges) {
    assert.match(b, /title="[^"]+"/);
    assert.match(b, /aria-label="[^"]+"/);
  }
  assert.match(html, /aria-label="In game"[\s\S]*<circle/);
  assert.match(html, /aria-label="Marketing"[\s\S]*<rect/);
  assert.match(html, /aria-label="In progress"/);
  const none = renderGrid([
    item({ categories: { inGame: false, marketing: false, inProgress: false } }),
  ]);
  assert.doesNotMatch(none, /data-cbadge/);
  const one = renderGrid([
    item({ categories: { inGame: false, marketing: true, inProgress: false } }),
  ]);
  assert.equal(one.match(/data-cbadge/g).length, 1);
});

test("a video card adds its duration; the drawer names a plain still Animate in Sprites", () => {
  const v = renderGrid([item({ kind: "video", path: "a/b.mp4", durationSec: 5.2 })]);
  assert.match(v, /0:05/);
  assert.match(renderDetail(record(), { ...meta, spritesMode: "start" }), />Animate in Sprites</);
  for (const mode of ["sheet", "adopt", "sprite", undefined])
    assert.match(renderDetail(record(), { ...meta, spritesMode: mode }), />Open in Sprites</);
});

test("a branch-only card previews through the branch preview route", () => {
  const gitId = "e".repeat(40);
  const it = item({ artId: null, pathId: `p-${"1".repeat(24)}`, sha256: null, rev: null, gitId });
  const html = renderGrid([it]);
  assert.match(
    html,
    new RegExp(`data-src="/api/art-studio/gallery/branch-preview/p-1{24}/${gitId}[?]s=256"`),
  );
});

// G7: a branch-only version (no file on disk) previews through git, keyed by its git id, and
// offers no Import, Edit or Delete.
const GIT = "f".repeat(40);
const branchOnly = () =>
  version({
    sha256: null,
    rev: null,
    kind: "added",
    committed: true,
    branchOnly: true,
    gitId: GIT,
    checkouts: [],
    copies: 0,
  });

test("a branch-only version tile previews by git id and gets no version action", () => {
  const a = asset({ versions: [version(), branchOnly()] });
  const html = renderVersions(a, {}, NOW, {
    versionAction: () => `<button class="g-import">Import</button>`,
  });
  assert.match(html, new RegExp(`data-version="git:${GIT}"`));
  assert.equal(html.match(/g-import/g).length, 1, "only the on-disk version gets an action");
  const media = mediaList(a, { selected: `git:${GIT}`, standalone: true });
  const tile = media.find((m) => m.slot === `t:git:${GIT}`);
  assert.match(tile.url, new RegExp(`/gallery/branch-preview/${PID}/${GIT}[?]s=96$`));
  const main = media.find((m) => m.slot === "main");
  assert.match(main.url, new RegExp(`/gallery/branch-preview/${PID}/${GIT}[?]s=1024$`));
});

test("a branch-only asset's detail shows no Import, Edit, Work on or Delete", () => {
  const a = asset({ current: null, default: null, versions: [branchOnly()] });
  const html = renderAssetDetail(a);
  assert.doesNotMatch(html, /Import|Edit|Work on|Delete|data-import|data-delete|studio_work_on/);
  const media = mediaList(a, { standalone: true });
  assert.match(media.find((m) => m.slot === "main").url, /branch-preview/);
});
