import assert from "node:assert/strict";
import test from "node:test";
import {
  deriveLifecycle,
  isApproved,
  isReference,
  lastActivityOf,
  lifecycleDaysFromEnv,
} from "./companion-lifecycle.mjs";

// Every test FREEZES `now` (review finding D6) — never the real wall clock.
const NOW = "2026-07-19T00:00:00Z";
const now = () => NOW;
const shelfOf = (list, id) => list.find((e) => e.id === id)?.shelf;
const reasonOf = (list, id) => list.find((e) => e.id === id)?.closedReason;

test("rule 1 — an item updated within the window stays in the feed", () => {
  const entries = [
    {
      kind: "round",
      id: "r-fresh",
      scope: "round:1",
      status: "review",
      updatedAt: "2026-07-18T00:00:00Z",
    },
  ];
  assert.equal(shelfOf(deriveLifecycle(entries, { now, windowDays: 3 }), "r-fresh"), "feed");
});

test("reference-mode session + info page route to the reference shelf (regardless of age)", () => {
  const entries = [
    {
      kind: "session",
      id: "s-ref",
      scope: "session:ref",
      mode: "reference",
      status: "awaiting-review",
      updatedAt: "2026-05-01T00:00:00Z",
    },
    {
      kind: "page",
      id: "p-info",
      scope: "page:p-info",
      status: "info",
      updatedAt: "2026-05-01T00:00:00Z",
    },
  ];
  const out = deriveLifecycle(entries, { now, windowDays: 3 });
  assert.equal(shelfOf(out, "s-ref"), "reference");
  assert.equal(shelfOf(out, "p-info"), "reference");
  // the underlying predicate, directly
  assert.equal(isReference(entries[0]), true);
  assert.equal(isReference(entries[1]), true);
  assert.equal(isReference({ kind: "round", status: "review" }), false);
});

test("rule 3a — an old, never-approved, still-open item stays visible", () => {
  const entries = [
    {
      kind: "session",
      id: "s-open",
      scope: "session:open",
      mode: "visual-choice",
      status: "awaiting-review",
      updatedAt: "2026-06-01T00:00:00Z",
    },
  ];
  assert.equal(shelfOf(deriveLifecycle(entries, { now, windowDays: 3 }), "s-open"), "feed");
});

test("rule 2 — an approved round stays visible; its older sibling on the same group archives", () => {
  const entries = [
    {
      kind: "round",
      id: "r-approved",
      scope: "round:2",
      group: "Board tiles",
      status: "approved",
      updatedAt: "2026-07-05T00:00:00Z",
    },
    {
      kind: "round",
      id: "r-prior",
      scope: "round:1",
      group: "Board tiles",
      status: "review",
      updatedAt: "2026-06-20T00:00:00Z",
    },
  ];
  const out = deriveLifecycle(entries, { now, windowDays: 3 });
  assert.equal(shelfOf(out, "r-approved"), "feed");
  assert.equal(shelfOf(out, "r-prior"), "closed");
  assert.equal(reasonOf(out, "r-prior"), "superseded");
});

test("rule 3b (flagged default) — resolved-but-never-approved past the window archives", () => {
  const entries = [
    {
      kind: "session",
      id: "s-done",
      scope: "session:done",
      mode: "revision-review",
      status: "done",
      updatedAt: "2026-06-01T00:00:00Z",
    },
  ];
  const out = deriveLifecycle(entries, {
    now,
    windowDays: 3,
    replies: [{ scope: "session:done", ts: "2026-06-01T00:00:00Z", verdict: "changes" }],
  });
  assert.equal(shelfOf(out, "s-done"), "closed");
  assert.equal(reasonOf(out, "s-done"), "resolved");
});

test("windowDays 0 disables the time-based close (nothing archives)", () => {
  const entries = [
    {
      kind: "session",
      id: "s-done",
      scope: "session:done",
      status: "done",
      updatedAt: "2026-01-01T00:00:00Z",
    },
  ];
  const out = deriveLifecycle(entries, {
    now,
    windowDays: 0,
    replies: [{ scope: "session:done", ts: "2026-01-01T00:00:00Z", verdict: "changes" }],
  });
  assert.equal(shelfOf(out, "s-done"), "feed");
});

test("a recent reply resets the clock — an old entry with a fresh reply stays in the feed", () => {
  const entries = [
    {
      kind: "session",
      id: "s-done",
      scope: "session:done",
      status: "done",
      updatedAt: "2026-06-01T00:00:00Z",
    },
  ];
  const replies = [
    {
      scope: "session:done",
      ts: "2026-07-18T00:00:00Z",
      verdict: "changes",
      comment: "one more thing",
    },
  ];
  assert.equal(
    shelfOf(deriveLifecycle(entries, { now, windowDays: 3, replies }), "s-done"),
    "feed",
  );
});

test("isApproved reads the latest resolved verdict on the scope (choose = approval)", () => {
  const entry = { kind: "session", id: "s", scope: "session:x", status: "done" };
  assert.equal(
    isApproved(entry, { replies: [{ scope: "session:x", ts: "1", verdict: "choose" }] }),
    true,
  );
  assert.equal(
    isApproved(entry, { replies: [{ scope: "session:x", ts: "1", verdict: "changes" }] }),
    false,
  );
});

test("an old approved session (chose an option) stays visible", () => {
  const entries = [
    {
      kind: "session",
      id: "s-chosen",
      scope: "session:chosen",
      status: "done",
      updatedAt: "2026-06-01T00:00:00Z",
    },
  ];
  const out = deriveLifecycle(entries, {
    now,
    windowDays: 3,
    replies: [{ scope: "session:chosen", ts: "2026-06-01T00:00:00Z", verdict: "choose" }],
  });
  assert.equal(shelfOf(out, "s-chosen"), "feed");
});

test("lastActivityOf takes the max of the entry stamp, replies, and agent events", () => {
  const entry = { scope: "session:x", updatedAt: "2026-06-01T00:00:00Z" };
  const got = lastActivityOf(entry, {
    replies: [{ scope: "session:x", ts: "2026-06-10T00:00:00Z" }],
    agentEvents: [{ scope: "session:x", ts: "2026-06-15T00:00:00Z" }],
  });
  assert.equal(got, "2026-06-15T00:00:00Z");
});

test("lifecycleDaysFromEnv: default 3; explicit honored; 0 allowed; garbage -> default", () => {
  assert.equal(lifecycleDaysFromEnv({}), 3);
  assert.equal(lifecycleDaysFromEnv({ COMPANION_LIFECYCLE_DAYS: "7" }), 7);
  assert.equal(lifecycleDaysFromEnv({ COMPANION_LIFECYCLE_DAYS: "0" }), 0);
  assert.equal(lifecycleDaysFromEnv({ COMPANION_LIFECYCLE_DAYS: "xyz" }), 3);
});
