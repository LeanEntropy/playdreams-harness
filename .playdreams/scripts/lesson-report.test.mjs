// The anti-rubber-stamp view: counts per role and session, and the advisory line that fires
// when the last window's acceptance falls under the floor (or nothing is ever declined).
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ACCEPTANCE_FLOOR,
  ACCEPTANCE_WINDOW,
  acceptance,
  acceptanceAdvisory,
  MIN_DECIDED,
  RUBBER_STAMP_MIN,
  renderLessons,
} from "./lesson-report.mjs";

const row = (action, id, role = "civi", session = "s1") => ({
  ts: `2026-09-03T00:00:${String(id).padStart(2, "0")}.000Z`,
  kind: "lesson",
  ctx: {},
  action,
  role,
  id: `L-${role}-${id}`,
  session,
});
// n proposals, the first `approvedN` approved, the next `rejectedN` rejected, the rest undecided.
const series = (n, approvedN, rejectedN, role) => {
  const out = [];
  for (let i = 1; i <= n; i++) {
    out.push(row("proposed", i, role));
    if (i <= approvedN) out.push(row("approved", i, role));
    else if (i <= approvedN + rejectedN) out.push(row("rejected", i, role));
  }
  return out;
};

test("acceptance looks at the last window of proposals and only counts decided ones", () => {
  const ev = series(30, 10, 10);
  const a = acceptance(ev);
  assert.equal(a.window, ACCEPTANCE_WINDOW);
  assert.equal(a.proposed, 20);
  // Proposals 11..30: 11..20 rejected, 21..30 undecided.
  assert.deepEqual([a.decided, a.approved, a.rejected], [10, 0, 10]);
  assert.deepEqual(acceptance([]), {
    window: 20,
    proposed: 0,
    decided: 0,
    approved: 0,
    rejected: 0,
  });
});

test("the advisory fires under the floor with enough decisions, and not before", () => {
  assert.equal(ACCEPTANCE_FLOOR, 0.5);
  // 2 approved of 3 decided: above floor -> silent.
  assert.deepEqual(acceptanceAdvisory(series(3, 2, 1)), []);
  // 1 approved of 4 decided: under the floor but under MIN_DECIDED -> silent (no single-rejection alarm).
  assert.ok(MIN_DECIDED > 4);
  assert.deepEqual(acceptanceAdvisory(series(4, 1, 3)), []);
  // 2 approved of 6 decided -> fires, one line, with the numbers.
  const lines = acceptanceAdvisory(series(6, 2, 4));
  assert.equal(lines.length, 1);
  assert.match(
    lines[0],
    /^\[lessons\] ADVISORY: of the last 6 decided proposals only 2 were approved \(33% < 50%\)/,
  );
  // Exactly at the floor is not under it.
  assert.deepEqual(acceptanceAdvisory(series(6, 3, 3)), []);
});

test("many decisions and not one rejection is its own advisory", () => {
  const lines = acceptanceAdvisory(series(RUBBER_STAMP_MIN, RUBBER_STAMP_MIN, 0));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /not one rejection/);
  assert.deepEqual(acceptanceAdvisory(series(RUBBER_STAMP_MIN - 1, RUBBER_STAMP_MIN - 1, 0)), []);
});

test("renderLessons tallies per role and per session, and ignores other kinds", () => {
  const ev = [
    ...series(3, 1, 1, "civi"),
    ...series(2, 2, 0, "jen"),
    { ts: "x", kind: "knowledge", event: "read", path: "docs/GDD.md" },
    { ...row("rolled-back", 1, "jen") },
  ];
  const out = renderLessons(ev);
  assert.match(out, /ADVISORY\. Proposed vs approved vs rejected/);
  assert.match(out, /civi\s+3\s+1\s+1\s+0/);
  assert.match(out, /jen\s+2\s+2\s+0\s+1/);
  assert.match(out, /s1\s+5\s+3\s+1\s+1/);
  assert.match(out, /last 20 proposals: 5 proposed, 4 decided, 3 approved, 1 rejected/);
  assert.ok(!out.includes("ADVISORY:"), "3 of 4 is above the floor");
});
