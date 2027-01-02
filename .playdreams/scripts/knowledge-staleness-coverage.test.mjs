// THE COVERAGE GATE: is the telemetry window wide enough, and recent enough, for any staleness
// claim at all? Classification lives in knowledge-staleness.test.mjs, the report in
// knowledge-staleness-report.test.mjs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PINNED_BASENAMES, PINNED_TOKENS } from "./knowledge-classes.mjs";
import { ago, inv, NOW, wideEvents } from "./knowledge-staleness.fixtures.test.mjs";
import {
  coverage,
  MIN_SESSIONS_OBSERVED,
  MIN_WINDOW_DAYS,
  RECENT_WITHIN_DAYS,
  STALE_AFTER_DAYS,
  stalenessRows,
} from "./knowledge-staleness.mjs";

test("constants are positive numbers with a defensible order", () => {
  for (const n of [MIN_SESSIONS_OBSERVED, MIN_WINDOW_DAYS, STALE_AFTER_DAYS])
    assert.ok(Number.isFinite(n) && n > 0, `${n} must be a positive number`);
  assert.ok(
    STALE_AFTER_DAYS > MIN_WINDOW_DAYS,
    "aging must outlast the minimum observation window",
  );
  assert.ok(PINNED_TOKENS.length > 0 && PINNED_BASENAMES.length > 0);
});

test("COVERAGE GATE: below the thresholds every verdict is insufficient-data", () => {
  const events = [
    {
      kind: "knowledge",
      event: "read",
      ok: true,
      path: "docs/GDD.md",
      session: "s1",
      ts: ago(1),
    },
  ];
  const cov = coverage(events, { now: NOW });
  assert.equal(cov.sufficient, false);
  assert.equal(cov.sessions, 1);
  assert.match(cov.missing.join(" "), /distinct sessions/);
  assert.match(cov.missing.join(" "), /days observed/);
  const rows = stalenessRows({
    inventory: [inv(".playdreams/agent-extensions/_quiet.md")],
    events,
    now: NOW,
  });
  assert.deepEqual(
    rows.map((r) => r.verdict),
    ["insufficient-data"],
  );
});

test("COVERAGE GATE: enough sessions but too short a window is still insufficient", () => {
  const cov = coverage(wideEvents({ spanDays: 2 }), { now: NOW });
  assert.equal(cov.sessions, MIN_SESSIONS_OBSERVED);
  assert.equal(cov.sufficient, false);
  assert.deepEqual(cov.missing, [`2.0 of ${MIN_WINDOW_DAYS} days observed (first row to last)`]);
});

test("COVERAGE GATE: a wide-enough window decides", () => {
  assert.equal(coverage(wideEvents(), { now: NOW }).sufficient, true);
});

// The ways a log can LOOK like coverage and not be it. The first was a real `sufficient:true`.
test("COVERAGE GATE: a one-day burst a month ago is not a month of observation", () => {
  const burst = wideEvents({ spanDays: 0, endedDaysAgo: 33 });
  const cov = coverage(burst, { now: NOW });
  assert.equal(cov.sessions, MIN_SESSIONS_OBSERVED);
  assert.equal(cov.firstAt, cov.lastAt, "the fixture really is a single day");
  assert.equal(cov.windowDays, 0, "the window is last minus first, not age since first");
  assert.equal(cov.sufficient, false);
  assert.match(cov.missing.join(" "), /0\.0 of \d+ days observed/);
});

test("COVERAGE GATE: twenty days of log ending yesterday is coverage", () => {
  const cov = coverage(wideEvents({ spanDays: 20, endedDaysAgo: 1 }), { now: NOW });
  assert.equal(cov.windowDays, 20);
  assert.equal(cov.staleByDays, 1);
  assert.deepEqual(cov.missing, []);
  assert.equal(cov.sufficient, true);
});

test("COVERAGE GATE: the same twenty days ending 40 days ago is stale telemetry", () => {
  // Wide enough, but the instrument stopped: "unread since" would be a claim about the log.
  const events = wideEvents({ spanDays: 20, endedDaysAgo: 40 });
  const cov = coverage(events, { now: NOW });
  assert.equal(cov.windowDays, 20);
  assert.equal(cov.staleByDays, 40);
  assert.equal(cov.sufficient, false);
  assert.match(cov.missing.join(" "), /newest row is 40\.0 days old/);
  // ...and the verdicts follow the gate, not the window.
  const rows = stalenessRows({
    inventory: [inv(".playdreams/agent-extensions/_quiet.md")],
    events,
    now: NOW,
  });
  assert.deepEqual(
    rows.map((r) => r.verdict),
    ["insufficient-data"],
  );
});

test("the recency limit is a real constant, and aging outlasts it", () => {
  assert.ok(Number.isFinite(RECENT_WITHIN_DAYS) && RECENT_WITHIN_DAYS > 0);
  assert.ok(STALE_AFTER_DAYS > RECENT_WITHIN_DAYS);
  assert.ok(PINNED_TOKENS.length > 0 && PINNED_BASENAMES.length > 0);
  // An empty log has no newest row at all — that is missing coverage, not fresh coverage.
  const empty = coverage([], { now: NOW });
  assert.equal(empty.staleByDays, null);
  assert.equal(empty.sufficient, false);
  assert.match(empty.missing.join(" "), /no dated rows/);
});
