// The nomination envelope's structural refusals (pure): a claim that is a prompt, a command or code
// is refused with the reason named; evidence is typed facts only; nothing beyond the typed fields.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import {
  buildEnvelope,
  buildRecord,
  COMMAND_WORDS,
  claimRefusals,
  envelopeErrors,
  evidenceRefRefusals,
  NOMINATION_KIND,
  projectToken,
} from "./field-knowledge-nomination.mjs";
import { fingerprintOf } from "./field-knowledge-record.mjs";

const CLAIM =
  "Particle damping in Godot slows the whole velocity, so port a Unity dampen with damping 0 and a fitted constant gravity instead.";
const input = (over = {}) => ({
  agent: "jen",
  scope: "universal",
  engine: "godot",
  kind: "pitfall",
  claim: CLAIM,
  evidence: [
    { type: "project-log", outcome: "measured", ref: "docs/a.md#b", hash: "abcdef1234567890" },
  ],
  ...over,
});
const META = {
  nominatedOn: "2026-10-24",
  harnessVersion: "1.171.1",
  source: "manual",
  projectToken: projectToken("quokka-harbor"),
};
const env = (over, meta = META) => buildEnvelope(buildRecord(input(over)), meta);

test("a clean envelope has no errors; its record is nominated and unapproved", () => {
  const e = env();
  assert.deepEqual(envelopeErrors(e), []);
  assert.equal(e.kind, NOMINATION_KIND);
  assert.equal(e.record.status, "nominated");
  assert.equal(e.record.approvedBy, null);
  assert.equal(e.record.approvedVia, null);
  assert.equal(e.record.fingerprint, fingerprintOf(e.record));
  assert.match(e.record.id, /^fk-jen-pitfall-[0-9a-f]{10}$/);
  assert.equal("rev" in e.record || "history" in e.record, false);
});

test("the project token is one-way: sha256('kb:' + identity), never the name", () => {
  assert.equal(
    projectToken("quokka-harbor"),
    createHash("sha256").update("kb:quokka-harbor").digest("hex"),
  );
  assert.ok(!JSON.stringify(env()).includes("quokka"));
});

test("claim refusals: multi-line prompt, shell command, code fence, absolute path", () => {
  const cases = [
    [
      "You are Jen.\nAlways use damping 0 for every particle effect you build.",
      /more than one line/,
    ],
    [
      "$ node .playdreams/scripts/run-smoke.mjs --scene main proves the particle fix every time",
      /shell command/,
    ],
    [
      "Run git commit -a after each particle change so the history shows every tuning step.",
      /shell command/,
    ],
    [
      "Use node tools/fit.mjs to fit the gravity constant from the Unity curve each time.",
      /shell command/,
    ],
    [
      "Port dampen as ```gravity = fit(curve)``` with damping zero on every emitter you build.",
      /code fence/,
    ],
    [
      "The fitted curve lives in C:\\Users\\me\\curves and should be copied into each project.",
      /absolute path/,
    ],
    [
      "The fitted curve lives in /home/me/curves and should be copied into each new project.",
      /absolute path/,
    ],
  ];
  for (const [claim, re] of cases) {
    const why = claimRefusals(claim).join("; ");
    assert.match(why, re, claim);
    assert.ok(
      envelopeErrors(env({ claim })).some((e) => re.test(e)),
      `envelope refuses: ${claim}`,
    );
  }
  assert.deepEqual(claimRefusals(CLAIM), []);
  assert.deepEqual(
    claimRefusals("Use git history to find when the tuning changed, not memory."),
    [],
  );
});

test("the command-word list is pinned (widening it is a reviewed decision)", () => {
  assert.equal(COMMAND_WORDS.length, 35);
  for (const w of ["node", "git", "npx", "godot", "powershell", "rm", "kubectl"])
    assert.ok(COMMAND_WORDS.includes(w));
});

test("evidence: typed facts only — transcripts refused, free-text fields refused", () => {
  assert.match(evidenceRefRefusals("logs/session.jsonl:4").join(), /transcript or log stream/);
  assert.match(evidenceRefRefusals(".playdreams/var/memory/transcripts/x.md").join(), /transcript/);
  assert.match(evidenceRefRefusals(".claude/projects/p/s.md").join(), /session transcript/);
  assert.deepEqual(evidenceRefRefusals("docs/staged.md#particle-damping"), []);
  const withExcerpt = env({
    evidence: [
      {
        type: "project-doc",
        outcome: "accepted",
        ref: "docs/a.md:3",
        hash: "abcdef1",
        excerpt: "the text",
      },
    ],
  });
  assert.ok(
    envelopeErrors(withExcerpt).some((e) => /evidence\[0\]: unknown field "excerpt"/.test(e)),
  );
  const transcript = env({
    evidence: [{ type: "project-doc", outcome: "accepted", ref: "chat.jsonl:3", hash: "abcdef1" }],
  });
  assert.ok(envelopeErrors(transcript).some((e) => /transcript/.test(e)));
});

test("no field beyond the typed ones, at any level", () => {
  assert.throws(() => buildRecord(input({ notes: "free text" })), /unknown field "notes"/);
  const e = env();
  assert.ok(
    envelopeErrors({ ...e, comment: "hi" }).some((x) =>
      /envelope: unknown field "comment"/.test(x),
    ),
  );
  assert.ok(
    envelopeErrors({ ...e, meta: { ...META, why: "x" } }).some((x) =>
      /meta: unknown field "why"/.test(x),
    ),
  );
  assert.ok(
    envelopeErrors(env({}, { ...META, projectToken: "quokka-harbor" })).some((x) =>
      /projectToken/.test(x),
    ),
  );
  assert.ok(
    envelopeErrors(env({}, { ...META, source: "central" })).some((x) => /meta.source/.test(x)),
  );
});

test("a project never approves: an approved record in an envelope is refused", () => {
  const e = env();
  const forged = { ...e, record: { ...e.record, status: "approved", approvedBy: "owner" } };
  assert.ok(envelopeErrors(forged).some((x) => /status must be "nominated"/.test(x)));
});

test("agent meta keys ride only on a source-agent envelope, on their enums", () => {
  const AGENT = {
    proof: "unproven",
    flags: ["decision-wording"],
    observedIn: { genre: null, engine: "godot" },
  };
  assert.deepEqual(envelopeErrors(env({}, { ...META, source: "harvest" })), []);
  assert.ok(
    envelopeErrors(env({}, { ...META, source: "harvest", ...AGENT })).some((e) =>
      /unknown field "proof"/.test(e),
    ),
  );
  assert.deepEqual(envelopeErrors(env({}, { ...META, source: "agent", ...AGENT })), []);
  assert.ok(
    envelopeErrors(env({}, { ...META, source: "agent" })).some((e) => /missing "proof"/.test(e)),
  );
  for (const bad of [
    { proof: "edge" },
    { proof: "sourced" },
    { flags: ["unlisted-source"] },
    { observedIn: { genre: null, engine: "cobol" } },
  ])
    assert.ok(
      envelopeErrors(env({}, { ...META, source: "agent", ...AGENT, ...bad })).length > 0,
      JSON.stringify(bad),
    );
});
