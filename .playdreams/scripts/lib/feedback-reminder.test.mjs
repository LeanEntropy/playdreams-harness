import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { appendEvents, registerPage } from "./feature-events-store.mjs";
import { onStopFeedback, unhandledFeedback } from "./feedback-reminder.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const URL = "https://claude.ai/artifact/Pg1";
const fixture = () => {
  const root = makeTempDir("pd-rem-");
  registerPage(root, { feature: "F-A", url: URL });
  return root;
};
const feedback = (root, session = "S1", extra = {}) =>
  appendEvents(root, [
    { kind: "feedback", feature: "F-A", session, url: URL, text: "Brighter.", ...extra },
  ])[0];
const stop = (root, session = "S1", opts = {}) =>
  onStopFeedback(
    { session_id: session, transcript_path: join(root, "none.jsonl") },
    { root, ...opts },
  );

test("fires ONCE for unhandled registered-page feedback, as text only (never a block)", async () => {
  const root = fixture();
  const f = feedback(root);
  const msg = await stop(root);
  assert.equal(typeof msg, "string");
  assert.match(msg, /^\[feature-feedback\] .*F-A \(feedback seq 1\)/);
  assert.match(msg, /Advisory\.$/);
  assert.doesNotMatch(msg, /"decision"/);
  assert.equal(await stop(root), "", "the same rows never remind twice");
  assert.equal(f.seq, 1);
});

test("silent when a rule-added, a dismissal or a later contract write followed the feedback", async () => {
  const root = fixture();
  feedback(root);
  appendEvents(root, [{ kind: "rule-added", feature: "F-A", rule: "R1" }]);
  assert.equal(await stop(root), "");
  feedback(root, "S1", { text: "Second." });
  appendEvents(root, [{ kind: "feedback-dismissed", feature: "F-A", target: 3, reason: "praise" }]);
  assert.equal(await stop(root), "");
  const evs = [
    { seq: 1, kind: "feedback", feature: "F-A", session: "S", at: "2026-11-01T10:00:00Z" },
  ];
  const later = () => "2026-11-01T11:00:00Z";
  assert.equal(
    unhandledFeedback(evs, { session: "S", contractUpdatedAt: later }).unhandled.length,
    0,
  );
});

test("silent for other sessions, unregistered pages and elided markers; waits while it cannot show", async () => {
  const root = fixture();
  feedback(root, "S2");
  appendEvents(root, [{ kind: "feedback", feature: null, session: "S1", text: "unregistered" }]);
  appendEvents(root, [
    { kind: "feedback", feature: "F-A", session: "S1", elided: 4, scope: "comments" },
  ]);
  assert.equal(await stop(root), "");
  feedback(root, "S1");
  assert.equal(await stop(root, "S1", { canShow: false }), "", "a blocked turn shows nothing…");
  assert.match(await stop(root), /feedback seq 4/, "…and the reminder waits for the next Stop");
});

test("a malformed store or transcript never throws out of the Stop core", async () => {
  const root = fixture();
  mkdirSync(join(root, ".playdreams/var/state"), { recursive: true });
  writeFileSync(join(root, ".playdreams/var/state/feature-events.jsonl"), "{not json\n");
  const tx = join(root, "t.jsonl");
  writeFileSync(tx, '{"broken": ArtifactComments\n');
  assert.equal(await onStopFeedback({ session_id: "S1", transcript_path: tx }, { root }), "");
});
