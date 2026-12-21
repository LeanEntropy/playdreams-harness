import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { recordFromPayload } from "../hooks/prompt-record.mjs";
import { run as accept } from "./feature-accept.mjs";
import { run as contract } from "./feature-contract.mjs";
import { run as eventsCli } from "./feature-events.mjs";
import { appendEvents, readEvents } from "./lib/feature-events-store.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const ID = "F-DAILY-STREAK";
function fixture() {
  const root = makeTempDir("pd-acc-");
  mkdirSync(path.join(root, "docs/features"), { recursive: true });
  appendEvents(root, [
    // Hook-captured owner feedback (what archiveFromPostTool writes for an owner comment).
    {
      kind: "feedback",
      feature: ID,
      source: "chat:1",
      access: "owner",
      text: "Looks right, ship it.",
    },
    { kind: "feedback", feature: ID, source: "chat:2", access: "commenter", text: "Ship it too." },
    { kind: "rule-added", feature: ID, rule: "R0" },
  ]);
  const c = (args, stdin = "") => contract(args, { cwd: root, readStdin: () => stdin });
  const base = ["--feature", ID, "--date", "2026-11-01", "--source", "1"];
  assert.equal(c(["add", ...base, "--quote", "@-"], "Looks right, ship it.").code, 0);
  c(["clause", "--feature", ID, "--rule", "R1", "--expect", "streak keeps on weekends"]);
  c(["clause", "--feature", ID, "--rule", "R1", "--expect", "old wording"]);
  c(["clause", "--feature", ID, "--rule", "R1", "--expect", "new wording", "--supersedes", "R1.2"]);
  return root;
}
const acc = (root, args) => accept(args, { cwd: root });
const events = (root, args) => eventsCli(args, { cwd: root, readStdin: () => "" });

test("an acceptance is stamped with the clock at the write and carries its source and revision", () => {
  const root = fixture();
  const before = Date.now();
  const r = acc(root, [
    "--feature",
    ID,
    "--release",
    "1.4.0",
    "--clauses",
    "R1.1",
    "R1.3",
    "--source",
    "1",
  ]);
  assert.equal(r.code, 0, r.err);
  const e = readEvents(root).at(-1);
  assert.equal(e.kind, "accepted-for-release");
  assert.deepEqual(e.clauses, ["R1.1", "R1.3"]);
  assert.equal(e.sourceSeq, 1);
  assert.equal(e.contractRevision, 4);
  assert.equal(e.acceptedAt, e.at);
  const t = Date.parse(e.acceptedAt);
  assert.ok(t >= before - 1000 && t <= Date.now() + 1000, "server time, not a supplied one");
});

test("no back-dating path: --at / --accepted-at are unknown flags and write nothing", () => {
  const root = fixture();
  const n = readEvents(root).length;
  for (const flag of ["--at", "--accepted-at", "--acceptedAt"]) {
    const r = acc(root, [
      "--feature",
      ID,
      "--release",
      "1.4.0",
      "--clauses",
      "R1.1",
      "--source",
      "1",
      flag,
      "2020-01-01",
    ]);
    assert.equal(r.code, 1);
    assert.match(r.err, /unknown flag/);
  }
  assert.equal(readEvents(root).length, n);
});

test("source must resolve to an existing event; clauses must exist and be live; one of clauses|reference", () => {
  const root = fixture();
  const go = (extra) => acc(root, ["--feature", ID, "--release", "1.4.0", ...extra]);
  assert.match(go(["--clauses", "R1.1", "--source", "99"]).err, /--source 99: no such event/);
  assert.match(go(["--clauses", "R1.1", "--source", "chat:nope"]).err, /no such event/);
  assert.match(go(["--clauses", "R9.9", "--source", "1"]).err, /no such clause/);
  assert.match(go(["--clauses", "R1.2", "--source", "1"]).err, /superseded by R1\.3/);
  assert.match(go(["--source", "1"]).err, /exactly one of/);
  assert.match(
    go(["--clauses", "R1.1", "--reference", "ref-1", "--source", "1"]).err,
    /exactly one of/,
  );
  const ok = go(["--reference", "ref-1", "--source", "chat:1", "--commit", "abc1234"]);
  assert.equal(ok.code, 0, ok.err);
  assert.equal(readEvents(root).at(-1).reference, "ref-1");
});

test("withdrawal appends acceptance-withdrawn once, for an acceptance only, with a reason", () => {
  const root = fixture();
  acc(root, ["--feature", ID, "--release", "1.4.0", "--clauses", "R1.1", "--source", "1"]);
  const seq = readEvents(root).at(-1).seq;
  assert.match(acc(root, ["--withdraw", String(seq)]).err, /needs --reason/);
  assert.match(
    acc(root, ["--withdraw", "1", "--reason", "x"]).err,
    /no accepted-for-release event/,
  );
  const r = acc(root, ["--withdraw", String(seq), "--reason", "regressed on device"]);
  assert.equal(r.code, 0, r.err);
  const w = readEvents(root).at(-1);
  assert.deepEqual(
    [w.kind, w.withdraws, w.feature, w.reason],
    ["acceptance-withdrawn", seq, ID, "regressed on device"],
  );
  assert.match(
    acc(root, ["--withdraw", String(seq), "--reason", "again"]).err,
    /already withdrawn/,
  );
});

test("source must be an owner statement: captured owner feedback, an approval, or an owner prompt", () => {
  const root = fixture();
  const go = (extra, stdin = "") =>
    accept(["--feature", ID, "--release", "1.4.0", "--clauses", "R1.1", ...extra], {
      cwd: root,
      readStdin: () => stdin,
    });
  assert.match(go(["--source", "2"]).err, /access is commenter, not owner/);
  assert.match(go(["--source", "3"]).err, /a rule-added event is not an owner statement/);
  events(root, [
    "append",
    "--kind",
    "feedback",
    "--feature",
    ID,
    "--source",
    "chat:9",
    "--author",
    "the user (owner)",
    "--text",
    "Ship it now.",
  ]);
  const cliSeq = readEvents(root).at(-1).seq;
  assert.equal(readEvents(root).at(-1).verified, false, "CLI feedback is marked unverified");
  assert.match(go(["--source", String(cliSeq)]).err, /CLI-appended feedback is unverified/);
  // An approval row as feature-reference.mjs writes it (generic append refuses the kind).
  appendEvents(root, [
    {
      kind: "reference-approved",
      feature: ID,
      reference: "ref-1",
      sourceSeq: 1,
      sourcePrompt: null,
    },
  ]);
  assert.equal(go(["--source", String(readEvents(root).at(-1).seq)]).code, 0);
  assert.match(go(["--source-quote", "@-"], "never said").err, /matches no recorded owner prompt/);
  recordFromPayload(
    { prompt: "Accept the streak for 1.4.", session_id: "S7", cwd: root },
    { env: {} },
  );
  const r = go(["--source-quote", "@-"], "accept the streak for 1.4");
  assert.equal(r.code, 0, r.err);
  const e = readEvents(root).at(-1);
  assert.deepEqual([e.sourceSeq, e.sourcePrompt.session], [null, "S7"]);
});
