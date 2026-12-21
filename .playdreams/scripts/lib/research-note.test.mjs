// 6.1 — the research note header and its review-by date: the header parses or names its errors;
// market notes go stale after 6 months, engine notes after 12 or on an engine-version change, design
// notes never.
import assert from "node:assert/strict";
import { test } from "node:test";
import { NOTE } from "./research.fixtures.test.mjs";
import { parseNote, reviewBy } from "./research-note.mjs";

test("a valid header parses; the body is not part of it", () => {
  const { header, errors } = parseNote(NOTE());
  assert.deepEqual(errors, []);
  assert.equal(header.class, "market");
  assert.equal(header.sources.length, 2);
  assert.deepEqual(header.sources[0], {
    url: "https://www.gdconf.com/report-2026",
    title: "GDC State of the Industry 2026",
    accessed: "2026-10-01",
  });
  assert.deepEqual(header.finding.src, [1, 2]);
  assert.match(header.finding.claim, /^Store listing video under 30 s/);
  assert.equal(JSON.stringify(header).includes("never leaves"), false);
  assert.deepEqual(parseNote(`---\n${NOTE().replace("\n\n", "\n---\n")}`).errors, []);
});

test("header errors: missing summary, long summary, no source, bad source, unknown class", () => {
  const err = (over) => parseNote(NOTE(over)).errors.join(" | ");
  assert.match(err({ summary: null }), /missing summary/);
  assert.match(err({ summary: "x".repeat(301) }), /summary is longer than 300/);
  assert.match(err({ sources: [] }), /no source/);
  assert.match(err({ sources: [" | A title | 2026-10-01"] }), /source 1 has no URL/);
  assert.match(err({ sources: ["https://x.org/a | A title |"] }), /source 1 has no date/);
  assert.match(err({ class: "vibes" }), /class must be one of market\|engine\|design/);
});

test("finding lines: [src=1] parses; an unlisted source or no [src=…] is an error", () => {
  assert.deepEqual(parseNote(NOTE({ finding: "A claim that holds. [src=1]" })).errors, []);
  assert.match(
    parseNote(NOTE({ finding: "A claim. [src=3]" })).errors.join(),
    /cites a source the note does not list/,
  );
  assert.match(parseNote(NOTE({ finding: "A claim." })).errors.join(), /\[src=<n>\]/);
  assert.equal(parseNote(NOTE({ finding: null })).header.finding, null);
});

test("review-by: market 6 months, engine 12 or on a version change, design never", () => {
  const h = (cls, accessed, engineVersion) =>
    parseNote(NOTE({ class: cls, accessed, engineVersion })).header;
  assert.deepEqual(reviewBy(h("market", "2026-03-20"), "", "2026-10-26"), {
    reviewBy: "2026-09-20",
    stale: true,
  });
  assert.equal(reviewBy(h("market", "2026-05-20"), "", "2026-10-26").stale, false);
  assert.equal(reviewBy(h("engine", "2025-11-26", "4.7"), "4.7", "2026-10-26").stale, false);
  assert.equal(reviewBy(h("engine", "2025-09-26", "4.7"), "4.7", "2026-10-26").stale, true);
  assert.equal(reviewBy(h("engine", "2026-10-01", "4.6"), "4.7", "2026-10-26").stale, true);
  assert.deepEqual(reviewBy(h("design", "2016-01-01"), "", "2026-10-26"), {
    reviewBy: null,
    stale: false,
  });
});
