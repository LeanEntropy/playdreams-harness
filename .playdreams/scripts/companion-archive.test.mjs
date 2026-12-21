import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { archive, deleteEntry, isArchived, readArchive, unarchive } from "./companion-archive.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

function tmp() {
  return makeTempDir("companion-archive-");
}

test("readArchive on a missing file returns {}", () => {
  const dir = tmp();
  try {
    assert.deepEqual(readArchive(dir), {});
    assert.equal(isArchived(dir, "anything"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("archive / isArchived / unarchive round-trip", () => {
  const dir = tmp();
  try {
    archive(dir, "round-5", () => "2026-06-23T10:00:00Z");
    assert.equal(isArchived(dir, "round-5"), true);
    assert.equal(readArchive(dir)["round-5"], "2026-06-23T10:00:00Z");
    // idempotent: re-archiving keeps the original timestamp
    archive(dir, "round-5", () => "2026-06-23T12:00:00Z");
    assert.equal(readArchive(dir)["round-5"], "2026-06-23T10:00:00Z");
    unarchive(dir, "round-5");
    assert.equal(isArchived(dir, "round-5"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("deleteEntry refuses an entry that is not archived", () => {
  const dir = tmp();
  try {
    mkdirSync(join(dir, "pages"), { recursive: true });
    writeFileSync(join(dir, "pages", "art-mood.page.json"), JSON.stringify({ slug: "art-mood" }));
    assert.throws(() => deleteEntry(dir, "art-mood", "page"), /not archived|non-archived/i);
    assert.ok(
      existsSync(join(dir, "pages", "art-mood.page.json")),
      "source untouched when refused",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("deleteEntry page removes the source + generated html and unarchives", () => {
  const dir = tmp();
  try {
    mkdirSync(join(dir, "pages"), { recursive: true });
    writeFileSync(join(dir, "pages", "art-mood.page.json"), JSON.stringify({ slug: "art-mood" }));
    writeFileSync(join(dir, "art-mood.html"), "<html></html>");
    archive(dir, "art-mood", () => "2026-06-23T10:00:00Z");
    deleteEntry(dir, "art-mood", "page");
    assert.equal(existsSync(join(dir, "pages", "art-mood.page.json")), false);
    assert.equal(existsSync(join(dir, "art-mood.html")), false);
    assert.equal(isArchived(dir, "art-mood"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("deleteEntry session removes the matching source file + html", () => {
  const dir = tmp();
  try {
    mkdirSync(join(dir, "sessions"), { recursive: true });
    // entry id for a session is `session-<safeSlug(id)>`
    writeFileSync(
      join(dir, "sessions", "Combat HUD 7.session.json"),
      JSON.stringify({ id: "Combat HUD 7" }),
    );
    writeFileSync(join(dir, "session-combat-hud-7.html"), "<html></html>");
    archive(dir, "session-combat-hud-7", () => "2026-06-23T10:00:00Z");
    deleteEntry(dir, "session-combat-hud-7", "session");
    assert.equal(existsSync(join(dir, "sessions", "Combat HUD 7.session.json")), false);
    assert.equal(existsSync(join(dir, "session-combat-hud-7.html")), false);
    assert.equal(isArchived(dir, "session-combat-hud-7"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("deleteEntry round rewrites decisions.events dropping only that round + removes html", () => {
  const dir = tmp();
  try {
    const events = [
      { ts: "2026-06-23T08:00:00Z", agent: "jen", round: 5, optionId: "a" },
      { ts: "2026-06-23T08:01:00Z", agent: "jen", round: 5, optionId: "b" },
      { ts: "2026-06-23T09:00:00Z", agent: "jen", round: 6, optionId: "a" },
    ];
    writeFileSync(
      join(dir, "decisions.events"),
      events.map((e) => JSON.stringify(e)).join("\n") + "\n",
    );
    writeFileSync(join(dir, "round-5.html"), "<html></html>");
    archive(dir, "round-5", () => "2026-06-23T10:00:00Z");
    deleteEntry(dir, "round-5", "round");
    const remaining = readFileSync(join(dir, "decisions.events"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    assert.equal(remaining.length, 1, "only round 6 survives");
    assert.equal(remaining[0].round, 6);
    assert.equal(existsSync(join(dir, "round-5.html")), false);
    assert.equal(isArchived(dir, "round-5"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
