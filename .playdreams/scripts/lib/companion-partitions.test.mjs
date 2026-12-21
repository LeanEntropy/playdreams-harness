// Companion's page partitions are Companion's own configuration (owner directive, 2026-11-23): the
// values the role registry used to carry, unchanged, so page filenames and partitions stay put.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { LESSON_PAGE_PREFIX, lessonPageSlug } from "../lesson-companion.mjs";
import { COMPANION_PARTITIONS } from "./companion-partitions.mjs";

test("the partitions hold the exact prefixes the registry carried", () => {
  assert.deepEqual(COMPANION_PARTITIONS, {
    civi: { pagePrefix: "design-", lessonPagePrefix: "design-lesson" },
    jen: { pagePrefix: "art-", lessonPagePrefix: "art-lesson" },
    dani: { pagePrefix: "growth-", lessonPagePrefix: "growth-lesson" },
    architect: { lessonPagePrefix: "lesson" },
    harness: { lessonPagePrefix: "lesson" },
  });
});

test("lesson pages keep their filenames, read from Companion's config", () => {
  assert.deepEqual(LESSON_PAGE_PREFIX, {
    civi: "design-lesson",
    jen: "art-lesson",
    dani: "growth-lesson",
    architect: "lesson",
    harness: "lesson",
  });
  assert.equal(lessonPageSlug({ role: "jen", id: "L-1" }), "art-lesson-l-1");
  assert.equal(lessonPageSlug({ role: "unknown", id: "L-2" }), "lesson-l-2");
});

test("Companion code never reads the agent role registry", () => {
  for (const f of ["../lesson-companion.mjs", "./companion-partitions.mjs"]) {
    const src = readFileSync(new URL(f, import.meta.url), "utf8");
    assert.doesNotMatch(src, /roles(?:-derive|-fallback)?\.mjs|roles\.json/, f);
  }
});
