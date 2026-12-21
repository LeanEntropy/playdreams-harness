import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { listPages, loadPage, safeSlug, writePage } from "./companion-page.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

function tmp() {
  return makeTempDir("companion-page-");
}

test("safeSlug kebabs and prevents path escape", () => {
  assert.equal(safeSlug("Mood Exploration v2"), "mood-exploration-v2");
  assert.equal(safeSlug("../../etc/passwd"), "etc-passwd");
  assert.equal(safeSlug(""), "untitled");
});

test("writePage normalizes fields and listPages/loadPage round-trip", () => {
  const dir = tmp();
  try {
    const p = writePage(
      {
        title: "Mood v2",
        author: "jen",
        summary: "warmer",
        status: "review",
        blocks: [{ type: "prose", md: "hi" }],
      },
      dir,
      () => "2026-06-07T09:00:00Z",
    );
    assert.match(p, /pages[\\/]mood-v2\.page\.json$/);
    const loaded = loadPage("mood-v2", dir);
    assert.equal(loaded.slug, "mood-v2");
    assert.equal(loaded.author, "jen");
    assert.equal(loaded.date, "2026-06-07", "date defaults to today (date-only)");
    assert.equal(loaded.blocks.length, 1);
    const all = listPages(dir);
    assert.equal(all.length, 1);
    assert.equal(all[0].title, "Mood v2");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("writePage coerces an unknown status to 'review' and missing blocks to []", () => {
  const dir = tmp();
  try {
    writePage(
      { slug: "x", title: "X", author: "civi", status: "bogus" },
      dir,
      () => "2026-06-07T00:00:00Z",
    );
    const loaded = loadPage("x", dir);
    assert.equal(loaded.status, "review");
    assert.deepEqual(loaded.blocks, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("writePage stamps a full updatedAt timestamp, advanced on every write", () => {
  const dir = tmp();
  try {
    writePage(
      { slug: "p", title: "P", author: "jen", blocks: [] },
      dir,
      () => "2026-06-20T14:32:10Z",
    );
    assert.equal(loadPage("p", dir).updatedAt, "2026-06-20T14:32:10Z", "stamped on create");
    // a later overwrite advances updatedAt even if an explicit (day) date is pinned
    writePage(
      { slug: "p", title: "P", author: "jen", date: "2026-06-20", blocks: [] },
      dir,
      () => "2026-06-21T09:00:00Z",
    );
    const l = loadPage("p", dir);
    assert.equal(l.updatedAt, "2026-06-21T09:00:00Z", "advanced on update");
    assert.equal(l.date, "2026-06-20", "explicit day date still honored");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("listPages on a missing dir returns []", () => {
  const dir = tmp();
  try {
    assert.deepEqual(listPages(join(dir, "nope")), []);
    assert.equal(loadPage("nope", dir), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
