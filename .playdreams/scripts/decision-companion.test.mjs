import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  appendEvent,
  appendReply,
  latestVerdicts,
  readRepliesRaw,
  readRounds,
  resolveFeedback,
  summarize,
} from "./decision-companion.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

// Each test gets its own temp file so runs don't bleed into each other.
function tmpPath() {
  const dir = makeTempDir("decision-companion-");
  return { path: join(dir, "decisions.events"), dir };
}

test("appendEvent stamps ts and appends one NDJSON line", () => {
  const { path, dir } = tmpPath();
  try {
    appendEvent(
      {
        agent: "jen",
        round: 1,
        optionId: "A",
        payloadKind: "image",
        payloadRef: "art/a.png",
        verdict: "keep",
      },
      path,
      () => "T0",
    );
    const lines = readFileSync(path, "utf8").split("\n").filter(Boolean);
    assert.equal(lines.length, 1);
    const ev = JSON.parse(lines[0]);
    assert.equal(ev.ts, "T0");
    assert.equal(ev.agent, "jen");
    assert.equal(ev.round, 1);
    assert.equal(ev.optionId, "A");
    assert.equal(ev.payloadKind, "image");
    assert.equal(ev.payloadRef, "art/a.png");
    assert.equal(ev.verdict, "keep");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("appendEvent stores group/context/prompt only when present (back-compat)", () => {
  const { path, dir } = tmpPath();
  try {
    appendEvent(
      {
        agent: "jen",
        round: 3,
        optionId: "A",
        payloadKind: "image",
        payloadRef: "art/a.png",
        group: "Board tiles",
        context: "art/screen.png",
        contextLabel: "Board",
        prompt: "ruby tile",
      },
      path,
      () => "T0",
    );
    appendEvent(
      { agent: "jen", round: 3, optionId: "B", payloadKind: "image", payloadRef: "art/b.png" },
      path,
      () => "T1",
    );
    const rows = readFileSync(path, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    assert.equal(rows[0].group, "Board tiles");
    assert.equal(rows[0].context, "art/screen.png");
    assert.equal(rows[0].contextLabel, "Board");
    assert.equal(rows[0].prompt, "ruby tile");
    // absent on the second event -> keys not present at all (old lines stay byte-identical)
    assert.equal("group" in rows[1], false);
    assert.equal("context" in rows[1], false);
    assert.equal("prompt" in rows[1], false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("appendEvent does not enum-validate verdict (open string)", () => {
  const { path, dir } = tmpPath();
  try {
    // A future Civi would use "pick"/"defer"; the core must not reject it.
    assert.doesNotThrow(() =>
      appendEvent(
        {
          agent: "civi",
          round: 1,
          optionId: "A",
          payloadKind: "text",
          payloadRef: "options/a.md",
          verdict: "pick",
        },
        path,
        () => "T0",
      ),
    );
    const ev = JSON.parse(readFileSync(path, "utf8").split("\n").filter(Boolean)[0]);
    assert.equal(ev.verdict, "pick");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readRounds groups events by round", () => {
  const { path, dir } = tmpPath();
  try {
    const now = () => "T";
    appendEvent(
      {
        agent: "jen",
        round: 1,
        optionId: "A",
        payloadKind: "image",
        payloadRef: "a.png",
        verdict: "keep",
      },
      path,
      now,
    );
    appendEvent(
      {
        agent: "jen",
        round: 1,
        optionId: "B",
        payloadKind: "image",
        payloadRef: "b.png",
        verdict: "reject",
      },
      path,
      now,
    );
    appendEvent(
      {
        agent: "jen",
        round: 2,
        optionId: "C",
        payloadKind: "image",
        payloadRef: "c.png",
        verdict: "keep",
      },
      path,
      now,
    );

    const rounds = readRounds(path);
    // Shape: { [round]: [events...] }
    assert.equal(Object.keys(rounds).length, 2);
    assert.equal(rounds[1].length, 2);
    assert.equal(rounds[2].length, 1);
    assert.deepEqual(
      rounds[1].map((e) => e.optionId),
      ["A", "B"],
    );
    assert.equal(rounds[2][0].optionId, "C");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("latestVerdicts resolves the supersedes chain", () => {
  const { path, dir } = tmpPath();
  try {
    const now = () => "T";
    // Round 1: A is "modify". Then A2 (keep) supersedes A.
    appendEvent(
      {
        agent: "jen",
        round: 1,
        optionId: "A",
        payloadKind: "image",
        payloadRef: "a.png",
        verdict: "modify",
      },
      path,
      now,
    );
    appendEvent(
      {
        agent: "jen",
        round: 1,
        optionId: "B",
        payloadKind: "image",
        payloadRef: "b.png",
        verdict: "reject",
      },
      path,
      now,
    );
    appendEvent(
      {
        agent: "jen",
        round: 1,
        optionId: "A2",
        payloadKind: "image",
        payloadRef: "a2.png",
        verdict: "keep",
        supersedes: "A",
      },
      path,
      now,
    );

    const live = latestVerdicts(path);
    // Shape: { live: [{ optionId, verdict, supersedes, ... }], superseded: { [optionId]: bySuperseder } }
    const liveIds = live.live.map((e) => e.optionId).sort();
    assert.deepEqual(liveIds, ["A2", "B"], "A should be superseded by A2, leaving A2 + B live");

    // A is recorded as superseded, pointing at its replacement A2.
    assert.equal(live.superseded.A, "A2");
    assert.equal(live.live.find((e) => e.optionId === "A2").verdict, "keep");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("summarize returns verdict counts", () => {
  const { path, dir } = tmpPath();
  try {
    const now = () => "T";
    appendEvent(
      {
        agent: "jen",
        round: 1,
        optionId: "A",
        payloadKind: "image",
        payloadRef: "a.png",
        verdict: "keep",
      },
      path,
      now,
    );
    appendEvent(
      {
        agent: "jen",
        round: 1,
        optionId: "B",
        payloadKind: "image",
        payloadRef: "b.png",
        verdict: "reject",
      },
      path,
      now,
    );
    appendEvent(
      {
        agent: "jen",
        round: 1,
        optionId: "C",
        payloadKind: "image",
        payloadRef: "c.png",
        verdict: "modify",
      },
      path,
      now,
    );
    appendEvent(
      {
        agent: "jen",
        round: 2,
        optionId: "D",
        payloadKind: "image",
        payloadRef: "d.png",
        verdict: "keep",
      },
      path,
      now,
    );

    const sum = summarize(path);
    assert.equal(sum.verdicts.keep, 2);
    assert.equal(sum.verdicts.reject, 1);
    assert.equal(sum.verdicts.modify, 1);
    assert.equal(sum.total, 4);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readRounds returns empty object for a missing file", () => {
  const { path, dir } = tmpPath();
  try {
    // path does not exist yet
    assert.deepEqual(readRounds(join(path, "nope.events")), {});
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("appendReply stamps ts and readRepliesRaw reads them back (open verdict)", () => {
  const { path, dir } = tmpPath();
  try {
    appendReply(
      { scope: "page:art-mood", ref: "art/v2.png", verdict: "approve", comment: "warmer is right" },
      path,
      () => "T1",
    );
    appendReply(
      { scope: "round:5", ref: "B", verdict: "changes", comment: "push rim light" },
      path,
      () => "T2",
    );
    const replies = readRepliesRaw(path);
    assert.equal(replies.length, 2);
    assert.equal(replies[0].ts, "T1");
    assert.equal(replies[0].scope, "page:art-mood");
    assert.equal(replies[0].verdict, "approve");
    assert.equal(replies[1].comment, "push rim light");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readRepliesRaw(sinceTs) returns only newer replies; missing file -> []", () => {
  const { path, dir } = tmpPath();
  try {
    assert.deepEqual(readRepliesRaw(join(dir, "none.events")), []);
    appendReply({ scope: "p", ref: "a", verdict: "approve" }, path, () => "2026-06-07T10:00:00Z");
    appendReply({ scope: "p", ref: "b", verdict: "changes" }, path, () => "2026-06-07T12:00:00Z");
    const fresh = readRepliesRaw(path, "2026-06-07T11:00:00Z");
    assert.equal(fresh.length, 1);
    assert.equal(fresh[0].ref, "b");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- appendReply amendment fields (Phase 2b, additive) ------------------------
test("appendReply stamps an id and carries amends/withdrawn/origin only when present", () => {
  const { path, dir } = tmpPath();
  try {
    const plain = appendReply({ scope: "s", ref: "r", comment: "hi" }, path, () => "T1");
    assert.ok(plain.id, "every new reply gets a stable id handle");
    assert.equal("amends" in plain, false, "no amends field on a fresh reply");
    assert.equal("withdrawn" in plain, false);
    assert.equal("origin" in plain, false);

    const amend = appendReply(
      { scope: "s", ref: "r", comment: "edit", amends: plain.id, origin: "composer" },
      path,
      () => "T2",
    );
    assert.equal(amend.amends, plain.id);
    assert.equal(amend.origin, "composer");

    const drop = appendReply({ scope: "s", ref: "r", amends: plain.id, withdrawn: true }, path);
    assert.equal(drop.withdrawn, true);

    // readRepliesRaw is the AUDIT path — it returns the full unfolded log, amendments included.
    assert.equal(readRepliesRaw(path).length, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- resolveFeedback: root-chain fold, the canonical consumer view (Phase 2b) --
test("resolveFeedback: a chained amendment (C→B→A) folds to C's content under one root", () => {
  const raw = [
    { ts: "1", id: "A", scope: "s", ref: "r", verdict: "changes", comment: "first" },
    { ts: "2", id: "B", scope: "s", ref: "r", amends: "A", verdict: "changes", comment: "second" },
    { ts: "3", id: "C", scope: "s", ref: "r", amends: "B", verdict: "changes", comment: "third" },
  ];
  const out = resolveFeedback(raw);
  assert.equal(out.length, 1, "the three-link chain collapses to one effective entry");
  assert.equal(out[0].comment, "third", "latest-by-append-order content wins");
});

test("resolveFeedback: an amendment layered on a withdrawal still drops the whole root", () => {
  const raw = [
    { ts: "1", id: "A", scope: "s", ref: "r", comment: "orig" },
    { ts: "2", id: "B", scope: "s", ref: "r", amends: "A", withdrawn: true },
    { ts: "3", id: "C", scope: "s", ref: "r", amends: "B", comment: "resurrect?" },
  ];
  assert.deepEqual(
    resolveFeedback(raw),
    [],
    "a withdrawal is sticky — no un-say via a later amend",
  );
});

test("resolveFeedback: withdrawing an amendment drops the root", () => {
  const raw = [
    { ts: "1", id: "A", scope: "s", ref: "r", comment: "orig" },
    { ts: "2", id: "B", scope: "s", ref: "r", amends: "A", comment: "edit" },
    { ts: "3", id: "W", scope: "s", ref: "r", amends: "B", withdrawn: true },
  ];
  assert.deepEqual(resolveFeedback(raw), []);
});

test("resolveFeedback: a cycle resolves each reply to its own root and never throws", () => {
  const raw = [
    { ts: "1", id: "A", scope: "s", ref: "r", amends: "B", comment: "a" },
    { ts: "2", id: "B", scope: "s", ref: "r", amends: "A", comment: "b" },
  ];
  let out;
  assert.doesNotThrow(() => {
    out = resolveFeedback(raw);
  });
  assert.equal(out.length, 2, "a cyclic pair fails safe to two self-roots");
});

test("resolveFeedback: an orphan amends (missing target) self-roots; never throws", () => {
  const raw = [{ ts: "1", id: "X", scope: "s", ref: "r", amends: "ghost", comment: "hi" }];
  const out = resolveFeedback(raw);
  assert.equal(out.length, 1);
  assert.equal(out[0].comment, "hi");
});

test("resolveFeedback: legacy no-id rows pass through unchanged alongside new-format rows", () => {
  const raw = [
    { ts: "1", scope: "s", ref: "r1", verdict: "approve", comment: "legacy one" },
    { ts: "2", scope: "s", ref: "r2", verdict: "changes", comment: "legacy two" },
    { ts: "3", id: "A", scope: "s", ref: "r3", comment: "new root" },
    { ts: "4", id: "B", scope: "s", ref: "r3", amends: "A", comment: "new edit" },
  ];
  const out = resolveFeedback(raw);
  assert.equal(out.length, 3, "2 legacy self-roots + 1 folded new chain");
  assert.deepEqual(out.map((r) => r.comment).sort(), ["legacy one", "legacy two", "new edit"]);
});
