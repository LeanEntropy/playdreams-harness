// THE REPORT SURFACE: the git walk behind `lastChangedAt`, the pointer line, and the rendered
// report (advisory, never a fail). Classification is in knowledge-staleness.test.mjs, the coverage
// gate in knowledge-staleness-coverage.test.mjs.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import nodePath from "node:path";
import { test } from "node:test";
import { ago, inv, NOW, refTree, wideEvents } from "./knowledge-staleness.fixtures.test.mjs";
import {
  DAY_MS,
  lastChangedMap,
  MIN_WINDOW_DAYS,
  pointerLine,
  STALE_AFTER_DAYS,
  stalenessRows,
} from "./knowledge-staleness.mjs";
import { protectedOverreach, runReport } from "./knowledge-staleness-report.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const NUL = String.fromCharCode(0); // git log --format=%x00 separator

test("lastChangedMap: one git walk, newest wins, and an unknown path falls back to mtime", () => {
  const calls = [];
  const runGit = (args) => {
    calls.push(args);
    return [
      NUL + "2026-09-01T00:00:00Z",
      "",
      ".playdreams/agent-extensions/_a.md",
      "",
      NUL + "2026-01-01T00:00:00Z",
      "",
      ".playdreams/agent-extensions/_a.md",
      ".playdreams/agent-extensions/_b.md",
      "",
    ].join("\n");
  };
  const fsLike = { statSync: () => ({ mtimeMs: Date.parse("2026-08-08T00:00:00Z") }) };
  const m = lastChangedMap(
    [
      ".playdreams/agent-extensions/_a.md",
      ".playdreams/agent-extensions/_b.md",
      ".playdreams/agent-extensions/_untracked.md",
    ],
    ".",
    { runGit, fsLike },
  );
  assert.equal(calls.length, 1, "ONE spawn, not one per path");
  assert.equal(m.get(".playdreams/agent-extensions/_a.md"), "2026-09-01T00:00:00Z");
  assert.equal(m.get(".playdreams/agent-extensions/_b.md"), "2026-01-01T00:00:00Z");
  assert.equal(
    m.get(".playdreams/agent-extensions/_untracked.md"),
    "2026-08-08T00:00:00.000Z",
    "mtime fallback keeps the map total",
  );
});

test("the pointer line appears IFF the coverage gate is met", () => {
  assert.equal(pointerLine([], { now: NOW }), null);
  assert.equal(pointerLine(wideEvents({ spanDays: 2 }), { now: NOW }), null);
  const line = pointerLine(wideEvents(), { now: NOW });
  assert.match(line, /knowledge-staleness\.mjs --report/);
});

test("the report renders, is advisory, and its verdict is never fail", () => {
  const root = refTree();
  const inventory = [
    inv(".playdreams/agent-extensions/_by-hook.md"),
    inv(".playdreams/agent-extensions/_by-nobody.md"),
    inv(".playdreams/harness-doctrine.md", "doctrine"),
  ];
  const runGit = () => "";
  const fsLike = { statSync: () => ({ mtimeMs: NOW - 999 * DAY_MS }) };
  const thin = runReport({ inventory, events: [], root, now: NOW, runGit });
  assert.equal(thin.verdict.status, "unverifiable");
  assert.match(thin.text, /coverage INSUFFICIENT/);
  assert.match(thin.text, /ADVISORY/);
  assert.match(thin.text, /never a gate/i);

  const wide = runReport({
    inventory,
    events: wideEvents({ spanDays: STALE_AFTER_DAYS + 5 }),
    root,
    now: NOW,
    runGit,
    fsLike,
    all: true,
  });
  assert.equal(wide.verdict.status, "pass");
  assert.match(wide.text, /coverage sufficient/);
  assert.match(wide.text, /stale \(1\)/, "_by-nobody is unreferenced, unread and unchanged");
  assert.match(wide.text, /_by-nobody\.md/);
  assert.match(wide.text, /referenced by hook/, "--all lists the protected files and the reason");
  assert.match(wide.text, /entry point/);
  const noAll = runReport({
    inventory,
    events: wideEvents({ spanDays: STALE_AFTER_DAYS + 5 }),
    root,
    now: NOW,
    runGit,
    fsLike,
  });
  assert.doesNotMatch(noAll.text, /referenced by hook/, "without --all the reasons stay collapsed");
});

test("--json emits the coverage block and the rows", () => {
  const root = refTree();
  const out = runReport({
    inventory: [inv(".playdreams/agent-extensions/_by-nobody.md")],
    events: wideEvents({ spanDays: STALE_AFTER_DAYS + 5 }),
    root,
    now: NOW,
    json: true,
    runGit: () => "",
    fsLike: { statSync: () => ({ mtimeMs: NOW - 999 * DAY_MS }) },
  });
  const parsed = JSON.parse(out.text);
  assert.equal(parsed.coverage.sufficient, true);
  assert.equal(parsed.rows[0].verdict, "stale");
  assert.equal(parsed.rows[0].class, "unprotected");
});

test("an empty inventory is unverifiable, never a clean pass", () => {
  const out = runReport({
    inventory: [],
    events: wideEvents(),
    root: ".",
    now: NOW,
    runGit: () => "",
  });
  assert.equal(out.verdict.status, "unverifiable");
  assert.match(out.verdict.reason, /inventory found nothing/);
});

// ── the protected class audits ITSELF ──────────────────────────────────────────────────────────

const rowsOf = (counts) =>
  Object.entries(counts).flatMap(([verdict, n]) => Array.from({ length: n }, () => ({ verdict })));

test("a protected class covering most of the inventory says the RULE is suspect", () => {
  const line = protectedOverreach(rowsOf({ "must-retain": 153, pinned: 0, stale: 6 }));
  assert.match(line, /protected class covers 96% of the inventory \(153\/159\)/);
  assert.match(line, /the RULE is suspect, not the tree/);
});

test("a normal protected share, an exactly-at-threshold one, and no rows say nothing", () => {
  assert.equal(protectedOverreach(rowsOf({ pinned: 10, stale: 90 })), null);
  assert.equal(protectedOverreach(rowsOf({ pinned: 60, stale: 40 })), null, "60% is not ABOVE 60%");
  assert.equal(protectedOverreach([]), null);
  assert.ok(protectedOverreach(rowsOf({ pinned: 61, stale: 39 })), "61% is");
});
