import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { recordFromPayload } from "../hooks/prompt-record.mjs";
import { run } from "./feature-contract.mjs";
import { run as eventsCli } from "./feature-events.mjs";
import { contractRel } from "./lib/feature-contract-store.mjs";
import { appendEvents, readEvents } from "./lib/feature-events-store.mjs";
import { OWNER_PROMPTS_REL } from "./lib/owner-prompts.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const ID = "F-DAILY-STREAK";
const proj = () => {
  const root = makeTempDir("pd-fcp-");
  mkdirSync(path.join(root, "docs/features"), { recursive: true });
  return root;
};
const cli = (root, args, stdin = "") => run(args, { cwd: root, readStdin: () => stdin });
const add = (root, quote, extra = []) =>
  cli(
    root,
    ["add", "--feature", ID, "--quote", "@-", "--date", "2026-11-01", "--source", "s", ...extra],
    quote,
  );
const rules = (root) => JSON.parse(readFileSync(path.join(root, contractRel(ID)), "utf8")).rules;
const prompt = (root, text) =>
  recordFromPayload({ prompt: text, session_id: "S1", cwd: root }, { env: {} });

test("direct is refused when the quote is in no archive; the default no longer claims direct", () => {
  const root = proj();
  const r = add(root, "The streak never resets.");
  assert.equal(r.code, 1);
  assert.match(r.err, /provenance direct refused/);
  assert.equal(add(root, "The streak never resets.", ["--provenance", "direct"]).code, 1);
  assert.match(add(root, "x", ["--provenance", "inferred"]).err, /needs --note/);
  const ok = add(root, "The streak never resets.", [
    "--provenance",
    "inferred",
    "--note",
    "from a call",
  ]);
  assert.equal(ok.code, 0, ok.err);
  assert.deepEqual([rules(root)[0].provenance, rules(root)[0].note], ["inferred", "from a call"]);
});

test("an owner prompt recorded as hashes matches as a line and as a sentence (never stored as text)", () => {
  const root = proj();
  assert.equal(
    prompt(root, "Two things.\nThe flame stays lit on weekends. Make it   brighter!"),
    true,
  );
  const raw = readFileSync(path.join(root, OWNER_PROMPTS_REL), "utf8");
  assert.doesNotMatch(raw, /flame|brighter/i, "only hashes on disk");
  assert.equal(JSON.parse(raw).session, "S1");
  const line = add(root, "The flame stays lit on weekends. Make it brighter!");
  assert.equal(line.code, 0, line.err);
  const sentence = add(root, "make it brighter", ["--source", "s2"]);
  assert.equal(sentence.code, 0, sentence.err);
  assert.deepEqual(
    rules(root).map((r) => [r.provenance, r.evidence?.via]),
    [
      ["direct", "prompt"],
      ["direct", "prompt"],
    ],
  );
  assert.equal(
    add(root, "The flame stays lit", ["--source", "s3"]).code,
    1,
    "a fragment is not a match",
  );
});

test("an archived comment matches whole, by line and by sentence; success appends rule-added", () => {
  const root = proj();
  appendEvents(root, [
    {
      kind: "feedback",
      feature: ID,
      source: "artifact-thread:t/comment:c",
      access: "owner",
      text: "Too dark.\nUse warm light. Keep the glow.",
    },
  ]);
  for (const [q, s] of [
    ["Too dark.\nUse warm light. Keep the glow.", "a"],
    ["Use warm light. Keep the glow.", "b"],
    ["Keep the glow", "c"],
  ])
    assert.equal(add(root, q, ["--source", s]).code, 0, q);
  assert.deepEqual(
    rules(root).map((r) => r.evidence),
    Array(3).fill({ via: "feedback", seq: 1, source: "artifact-thread:t/comment:c" }),
  );
  const added = readEvents(root).filter((e) => e.kind === "rule-added");
  assert.deepEqual(
    added.map((e) => [e.rule, e.revision, e.provenance, e.evidenceSeq]),
    [
      ["R1", 1, "direct", 1],
      ["R2", 2, "direct", 1],
      ["R3", 3, "direct", 1],
    ],
  );
  assert.equal(added[0].quoteSha256.length, 64);
});

test("dismiss records feedback-dismissed for an existing feedback event only", () => {
  const root = proj();
  appendEvents(root, [
    { kind: "feedback", feature: ID, source: "x", commentId: "c-9", text: "nice" },
  ]);
  assert.match(
    cli(root, ["dismiss", "--feature", ID, "--feedback", "7", "--reason", "praise"]).err,
    /no feedback event/,
  );
  const r = cli(root, ["dismiss", "--feature", ID, "--feedback", "c-9", "--reason", "praise only"]);
  assert.equal(r.code, 0, r.err);
  const e = readEvents(root).at(-1);
  assert.deepEqual([e.kind, e.target, e.reason], ["feedback-dismissed", 1, "praise only"]);
});

test("revalidate reports clauses added and superseded since the pin, and the checks they need", () => {
  const root = proj();
  const nd = ["--provenance", "restated", "--note", "fixture"];
  add(root, "Reset at midnight.", nd); // r1
  cli(root, ["clause", "--feature", ID, "--rule", "R1", "--expect", "reset 00:00"]); // r2
  cli(root, [
    "check",
    "--feature",
    ID,
    "--id",
    "chk.a",
    "--kind",
    "gut",
    "--target",
    "t.gd::test_a",
    "--clauses",
    "R1.1",
  ]); // r3
  const pin = 3;
  add(root, "Reset at 4am.", [...nd, "--source", "s2"]); // r4
  cli(root, [
    "clause",
    "--feature",
    ID,
    "--rule",
    "R2",
    "--expect",
    "reset 04:00",
    "--supersedes",
    "R1.1",
  ]); // r5
  cli(root, [
    "check",
    "--feature",
    ID,
    "--id",
    "chk.b",
    "--kind",
    "gut",
    "--target",
    "t.gd::test_b",
    "--clauses",
    "R2.1",
  ]); // r6
  const same = cli(root, ["revalidate", "--feature", ID, "--pinned", "6"]);
  assert.equal(same.code, 0);
  assert.match(same.out, /No change since the pin/);
  const r = cli(root, ["revalidate", "--feature", ID, "--pinned", String(pin)]);
  assert.equal(r.code, 1, "changes since the pin");
  assert.match(r.out, /ADDED r5 R2\.1 \[active\] reset 04:00 — checks: chk\.b/);
  assert.match(r.out, /SUPERSEDED r5 R1\.1 -> R2\.1/);
  assert.match(r.out, /CHECK r6 chk\.b gut t\.gd::test_b -> R2\.1/);
  assert.match(r.out, /Checks to run before merging: chk\.b/);
  assert.doesNotMatch(r.out, /chk\.a/);
  assert.match(cli(root, ["revalidate", "--feature", ID, "--pinned", "9"]).err, /newer than/);
  assert.equal(cli(root, ["revalidate", "--feature", "F-NONE", "--pinned", "1"]).code, 3);
});

test("only hook-captured OWNER feedback makes a quote direct; CLI or non-owner rows never do", () => {
  const root = proj();
  eventsCli(
    [
      "append",
      "--kind",
      "feedback",
      "--feature",
      ID,
      "--source",
      "chat:1",
      "--author",
      "the user (owner)",
      "--text",
      "Never reset the streak.",
    ],
    { cwd: root, readStdin: () => "" },
  );
  appendEvents(root, [
    { kind: "feedback", feature: ID, source: "t/c", access: "editor", text: "Keep it blue." },
  ]);
  const cliRow = readEvents(root)[0];
  assert.deepEqual([cliRow.via, cliRow.verified, cliRow.access], ["cli", false, null]);
  const a = add(root, "Never reset the streak.");
  assert.equal(a.code, 1);
  assert.match(a.err, /matches only feedback seq 1, which is unverified/);
  assert.match(add(root, "Keep it blue.").err, /matches only feedback seq 2, which is unverified/);
  const ok = add(root, "Never reset the streak.", [
    "--provenance",
    "second-hand",
    "--note",
    "chat",
  ]);
  assert.equal(ok.code, 0, ok.err);
});
