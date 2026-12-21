// The Gallery's star markup: the Starred chip with its count, the card and detail toggles (escaped,
// aria-pressed), no star on a worktree-only card, and the poll ignoring the page's own star.
import assert from "node:assert/strict";
import { test } from "node:test";
import { pollStep } from "./gallery-versions.js";
import { renderDetail, renderFilters, renderGrid } from "./gallery-view.js";

test("the Starred chip sits with the other groups and shows its count", () => {
  const html = renderFilters({ category: { all: 5, starred: 2 } }, { category: "starred" }, null);
  assert.match(
    html,
    /data-category="starred"[^>]*aria-pressed="true">Starred <span class="n">2<\/span>/,
  );
  assert.match(html, /data-category="game"/);
});

test("cards and the detail carry a star toggle; a starred card stays a normal card", () => {
  const grid = renderGrid([
    { artId: "a-1", path: "art/a.png", starred: true, categories: { inGame: true } },
    { artId: 'a-"2', path: "art/b.png" },
    { artId: null, pathId: "p-1", path: "art/wt.png" },
  ]);
  assert.match(
    grid,
    /data-action="art_star" data-star="a-1" aria-pressed="true" aria-label="Unstar"/,
  );
  assert.match(grid, /g-cb-game/, "the in-game badge stays");
  assert.match(grid, /data-star="a-&quot;2" aria-pressed="false" aria-label="Star"/);
  assert.equal((grid.match(/data-star=/g) ?? []).length, 2, "no star without an artId");
  const detail = renderDetail({ artId: "a-1", file: { path: "art/a.png" } }, { starred: true });
  assert.match(
    detail,
    /<button class="icon-btn g-star g-dstar on"[^>]*data-action="art_star" data-star="a-1"/,
  );
});

test("the poll redraws for a star from chat, not for the page's own", () => {
  const seen = pollStep(null, { registryRev: 1, starsRev: 3 }).seen;
  assert.equal(pollStep(seen, { registryRev: 1, starsRev: 3 }).changed, false);
  assert.equal(pollStep(seen, { registryRev: 1, starsRev: 4 }, 4).changed, false, "own click");
  assert.equal(pollStep(seen, { registryRev: 1, starsRev: 5 }, 4).changed, true, "chat star");
});
