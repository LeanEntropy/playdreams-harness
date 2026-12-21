import assert from "node:assert/strict";
import { test } from "node:test";
import { pendingCount, renderFeedbackBody } from "./companion-feedback.mjs";
import { resolveFeedback } from "./decision-companion.mjs";

test("renderFeedbackBody: persistent composer is always present", () => {
  const html = renderFeedbackBody([], { now: () => "2026-07-19T00:00:00Z" });
  assert.match(html, /class="fb-composer"/, "the add-a-note composer section renders");
  assert.match(html, /data-scope="general" data-ref="note" data-origin="composer"/);
  assert.match(html, /No pending feedback/, "empty state shown when nothing is pending");
});

test("renderFeedbackBody: each pending reply gets a textarea prefilled with its comment + a withdraw control", () => {
  const resolved = [
    {
      ts: "1",
      id: "r1",
      scope: "session:hud-7",
      ref: "b",
      verdict: "changes",
      comment: "too dark",
    },
  ];
  const html = renderFeedbackBody(resolved);
  assert.match(html, /data-scope="session:hud-7" data-ref="b" data-amends="r1"/);
  assert.match(
    html,
    /<textarea class="cm"[^>]*>too dark<\/textarea>/,
    "textarea prefilled with the comment",
  );
  assert.match(html, /class="fb-withdraw"/, "a withdraw (drop) control per editable entry");
});

test("renderFeedbackBody: entries are grouped by scope", () => {
  const resolved = [
    { ts: "1", id: "r1", scope: "session:hud-7", ref: "b", comment: "one" },
    { ts: "2", id: "r2", scope: "round:5", ref: "a", comment: "two" },
  ];
  const html = renderFeedbackBody(resolved);
  assert.match(html, /class="fb-group" data-scope="session:hud-7"/);
  assert.match(html, /class="fb-group" data-scope="round:5"/);
});

test("renderFeedbackBody: a legacy no-id reply is read-only (no amend handle, no editor)", () => {
  const resolved = [{ ts: "1", scope: "page:art", ref: "art/v.png", comment: "legacy note" }];
  const html = renderFeedbackBody(resolved);
  assert.match(html, /fb-item readonly/, "no-id entry marked read-only");
  assert.match(html, /legacy note/);
  assert.doesNotMatch(html, /data-amends=/, "no amend handle without a stable id");
  assert.doesNotMatch(html, /class="fb-withdraw"/, "read-only entry cannot be withdrawn from here");
});

test("renderFeedbackBody: a withdrawn reply never appears (fed through resolveFeedback)", () => {
  const raw = [
    { ts: "1", id: "A", scope: "session:x", ref: "r", comment: "keep me" },
    { ts: "2", id: "B", scope: "session:x", ref: "r2", comment: "drop me" },
    { ts: "3", id: "W", scope: "session:x", ref: "r2", amends: "B", withdrawn: true },
  ];
  const html = renderFeedbackBody(resolveFeedback(raw));
  assert.match(html, /keep me/);
  assert.doesNotMatch(html, /drop me/, "the withdrawn root is dropped from the page");
});

test("pendingCount counts the resolved (non-withdrawn) entries", () => {
  assert.equal(pendingCount([{ id: "a" }, { id: "b" }]), 2);
  assert.equal(pendingCount([]), 0);
  assert.equal(pendingCount(), 0);
});
