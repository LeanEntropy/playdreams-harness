// The feedback ledger (agent base/role-layer plan Task 6.3, D14, 10.1-10.2): one local row per human
// or code decision about a persona's work, with the trust class decided by code at capture time and
// the revision the work was produced under. Text only on human-direct rows, verbatim, capped.
import assert from "node:assert/strict";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { test } from "node:test";
import { HARNESS_ROOT } from "../paths.mjs";
import {
  AGENT_FEEDBACK,
  appendFeedback,
  feedbackRow,
  readFeedback,
  TEXT_CAP,
  TRUST_WEIGHTS,
  trustFor,
} from "./agent-feedback.mjs";
import { STREAMS } from "./telemetry-streams.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const T = () => "2026-11-23T00:00:00.000Z";
const R = { role: "1".repeat(12), base: "2".repeat(12), deps: "3".repeat(12) };

test("trust classes per section 10.1, decided by code", () => {
  assert.equal(trustFor("gate-approved", false), "human-decision");
  assert.equal(trustFor("gate-approved", true), "human-direct");
  assert.equal(trustFor("gate-rejected", true), "human-direct");
  assert.equal(trustFor("companion-reply", true), null, "no Companion signal: owner separation");
  assert.equal(trustFor("owner-rule", true), "human-direct");
  assert.equal(trustFor("lesson-wrong", true), "agent-self");
  assert.equal(trustFor("made-up", true), null);
  assert.deepEqual(TRUST_WEIGHTS, {
    owner: 3,
    "human-direct": 2,
    "human-decision": 1,
    "code-check": 1,
    "agent-self": 0,
  });
});

test("a row carries the attribution; text only on human-direct rows, verbatim and capped", () => {
  const long = `  ${"x".repeat(TEXT_CAP + 50)}`;
  const row = feedbackRow(
    {
      role: "civi",
      kind: "gate-rejected",
      deliverable: "gdd",
      reasonCode: "scope-creep",
      text: long,
      attribution: {
        revSource: "deliverable",
        revs: R,
        ref: "gdd@abcdefabcdef",
        localRev: "f".repeat(12),
      },
    },
    T,
  );
  assert.deepEqual(row, {
    ts: T(),
    role: "civi",
    revs: R,
    revSource: "deliverable",
    localRev: "f".repeat(12),
    kind: "gate-rejected",
    trust: "human-direct",
    deliverable: "gdd",
    reasonCode: "scope-creep",
    ref: "gdd@abcdefabcdef",
    text: long.slice(0, TEXT_CAP),
  });
  const self = feedbackRow(
    { role: "jen", kind: "lesson-wrong", text: "the agent said so", ref: "L-1" },
    T,
  );
  assert.equal(self.trust, "agent-self");
  assert.equal("text" in self, false, "no text on a non-human-direct row");
  assert.equal(self.revs, null);
  assert.equal(self.revSource, "unknown");
  const choice = feedbackRow({ role: "civi", kind: "gate-approved", ref: "gdd@0123456789ab" }, T);
  assert.equal(choice.trust, "human-decision");
  assert.equal("text" in choice, false);
  assert.equal(feedbackRow({ role: "dani", kind: "nope" }, T), null);
  assert.equal(feedbackRow({ kind: "owner-rule", text: "x" }, T), null, "no role, no row");
});

test("appendFeedback writes one JSONL line; readFeedback reads them back; never throws", () => {
  const root = makeTempDir("pd-fb-");
  const row = appendFeedback(
    { role: "civi", kind: "owner-rule", text: "keep it cozy", ref: "C-1" },
    { root, now: T },
  );
  assert.equal(row.text, "keep it cozy");
  assert.deepEqual(readFeedback({ root }), [row]);
  const broken = {
    ...nodeFs,
    appendFileSync: () => {
      throw new Error("disk full");
    },
  };
  assert.equal(
    appendFeedback({ role: "civi", kind: "owner-rule" }, { root, fsLike: broken }),
    null,
  );
  nodeFs.appendFileSync(nodePath.join(root, AGENT_FEEDBACK), "{not json\n");
  assert.equal(readFeedback({ root }).length, 1, "a corrupt line is skipped");
});

test("a test never writes the harness repo's own ledger", () => {
  assert.equal(appendFeedback({ role: "civi", kind: "owner-rule" }, { root: HARNESS_ROOT }), null);
});

test("the ledger has no telemetry stream entry: it never leaves the project", () => {
  for (const [name, [file]] of Object.entries(STREAMS))
    assert.notEqual(file, AGENT_FEEDBACK, `stream ${name} would send the feedback ledger`);
  assert.match(AGENT_FEEDBACK, /^\.playdreams\/var\/tracking\//);
});
