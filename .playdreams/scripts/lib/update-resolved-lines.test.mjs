import assert from "node:assert/strict";
import { test } from "node:test";
import { resolvedLines, settledLines } from "./update-resolved-lines.mjs";

test("resolvedLines: a header, then one sorted path per line with its verdict label", () => {
  const lines = resolvedLines([
    { file: "z/merged.md", verdict: "MERGED" },
    { file: "a/adopt.mjs", verdict: "ADOPT" },
    { file: "m/keep.json", verdict: "KEEP_LOCAL" },
    { file: "b/noop.md", verdict: "NOOP" },
    { file: "c/sub.mjs", verdict: "KEEP_LOCAL", confidence: "subsumed" },
    { file: ".env.publisher.example", verdict: "MERGED", confidence: "keys-added" },
    { file: ".claude/agents/civi.md", verdict: "OVERLAY" },
    { file: "d/hand.md", verdict: "HAND_RESOLVED" },
  ]);
  assert.match(lines[0], /^\[update\] auto-resolved for you \(8\):$/);
  assert.deepEqual(lines.slice(1), [
    "  .claude/agents/civi.md  (overlay)",
    "  .env.publisher.example  (keys added)",
    "  a/adopt.mjs  (adopted)",
    "  b/noop.md  (no-op)",
    "  c/sub.mjs  (already merged)",
    "  d/hand.md  (hand-resolved)",
    "  m/keep.json  (kept yours)",
    "  z/merged.md  (merged)",
  ]);
});

test("resolvedLines: empty or missing input gives no lines; backslashes normalise", () => {
  assert.deepEqual(resolvedLines([]), []);
  assert.deepEqual(resolvedLines(), []);
  assert.deepEqual(resolvedLines([{ file: "a\\b.md", verdict: "hand-resolved" }]), [
    "[update] auto-resolved for you (1):",
    "  a/b.md  (hand-resolved)",
  ]);
});

test("settledLines: install's count lines, each followed by its sorted files", () => {
  assert.deepEqual(settledLines({ keptLocal: [], mergedClean: [] }), []);
  assert.deepEqual(settledLines({ keptLocal: ["b.md", "a.md"], mergedClean: ["c.mjs"] }), [
    "[install] kept 2 customized file(s) upstream did not change since your base (no sidecar)",
    "  a.md",
    "  b.md",
    "[install] merged 1 file(s) cleanly against the recorded base",
    "  c.mjs",
  ]);
  assert.deepEqual(settledLines({ alreadyMerged: ["z.mjs"] }), [
    "[install] kept 1 file(s) that already contain every upstream change since your base (already merged, no sidecar)",
    "  z.mjs",
  ]);
});
