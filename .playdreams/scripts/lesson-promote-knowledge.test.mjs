// C3 — /learn promotes a civi/jen/dani lesson as a FIELD-KNOWLEDGE NOMINATION (project outbox), never
// as an insight; the architect/harness routes are unchanged (lesson-promote.test.mjs). A nomination
// needs a project-agnostic --claim + --kind + --kb-scope, is checked BEFORE an approval applies, and
// keeps the leak refusal. Hermetic: temp project, injected `now`, no network, no git.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { KNOWLEDGE_OUTBOX } from "./field-knowledge.mjs";
import { addCandidate } from "./lesson-add.mjs";
import { approve } from "./lesson-apply.mjs";
import { recordPreview } from "./lesson-approve.mjs";
import { readAudit, readCandidate, recordEvent } from "./lesson-events.mjs";
import { clearLeakCache } from "./lesson-leak.mjs";
import { runCli } from "./lesson-propose.mjs";
import { markAsDevRepo } from "./lib/dev-repo.fixtures.test.mjs";
import { envelopeErrors } from "./lib/field-knowledge-nomination.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { DESIGN_LOG, HARNESS_INSIGHTS } from "./paths.mjs";
import { clearIdentityCache } from "./project-identity.mjs";

const NOW = () => "2026-10-24T12:00:00.000Z";
const EVENT = "gate:B_gdd:pending>approved";
const CLAIM =
  "State the verdict before the evidence in a design review, so the owner can decide on one read.";
const KB = ["--kind", "rule", "--kb-scope", "universal", "--claim", CLAIM];
const write = (root, rel, text) => {
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const lines = (root, rel) =>
  existsSync(join(root, rel))
    ? readFileSync(join(root, rel), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];

function project() {
  const root = makeTempDir("pd-lesson-nominate-");
  clearLeakCache();
  clearIdentityCache();
  write(root, ".playdreams/config.json", JSON.stringify({ gameDir: "Game", engine: "godot" }));
  write(
    root,
    ".playdreams/var/state/scope-state.json",
    JSON.stringify({ project: { name: "Aurora Drift" } }),
  );
  write(root, "Game/scenes/tilebag.tscn", "[gd_scene]\n");
  // The owner's verbs run only in the harness repo (lesson-verbs.mjs: a game project never asks).
  markAsDevRepo(root);
  recordEvent(root, { kind: "gate", name: "B_gdd", from: "pending", to: "approved" }, { now: NOW });
  return root;
}
const candidate = (root, id, role = "civi") =>
  addCandidate(
    root,
    { role, event: EVENT, lesson: "Lead the review with the verdict.", evidence: EVENT },
    { now: NOW, id, session: "s1" },
  ).candidate;
const cli = (root, argv) => runCli([...argv, "--root", root]);

test("approve --scope any-project on a civi lesson: one outbox line, zero insight lines", () => {
  const root = project();
  candidate(root, "L-k1");
  cli(root, ["show", "L-k1"]);
  const out = cli(root, ["approve", "L-k1", "--by", "user", "--scope", "any-project", ...KB]);
  assert.match(out.text, /nominated L-k1 -> .*outbox\.jsonl as fk-civi-rule-[0-9a-f]{10}/);
  assert.equal(readCandidate(root, "L-k1").status, "applied");
  assert.deepEqual(
    lines(root, HARNESS_INSIGHTS),
    [],
    "a civi lesson never reaches the insight queue",
  );
  const [env] = lines(root, KNOWLEDGE_OUTBOX);
  assert.deepEqual(envelopeErrors(env), []);
  assert.equal(env.meta.source, "lesson");
  assert.equal(env.record.agent, "civi");
  assert.equal(env.record.claim, CLAIM);
  assert.deepEqual(
    [env.record.evidence[0].type, env.record.evidence[0].ref],
    ["lesson", ".playdreams/var/lessons/L-k1.json"],
  );
  assert.ok(
    !JSON.stringify(env).includes("Lead the review"),
    "the lesson text stays in the project",
  );
  assert.equal(readCandidate(root, "L-k1").promoted.nomination, env.record.fingerprint);
});

test("the nomination is checked BEFORE the approval applies: missing flags / a leak change nothing", () => {
  const root = project();
  candidate(root, "L-k2");
  cli(root, ["show", "L-k2"]);
  assert.throws(
    () => cli(root, ["approve", "L-k2", "--by", "user", "--scope", "any-project"]),
    /nomination needs --kind, --kb-scope, --claim/,
  );
  const leaky = [
    "--kind",
    "rule",
    "--kb-scope",
    "universal",
    "--claim",
    `Aurora Drift taught us: ${CLAIM}`,
  ];
  assert.throws(
    () => cli(root, ["approve", "L-k2", "--by", "user", "--scope", "any-project", ...leaky]),
    /names project content: "Aurora Drift"/,
  );
  const c = readCandidate(root, "L-k2");
  assert.deepEqual([c.status, c.scope], ["proposed", "this-project"]);
  assert.equal(existsSync(join(root, DESIGN_LOG)), false, "nothing applied");
  assert.deepEqual(lines(root, KNOWLEDGE_OUTBOX), []);
});

test("promote <id> on an applied jen lesson: identity first, one nomination, then dedupe", () => {
  const root = project();
  candidate(root, "L-k3", "jen");
  recordPreview(root, "L-k3", { now: NOW });
  approve(root, "L-k3", { by: "user", now: NOW, run: () => ({ ok: true, argv: [], output: "" }) });
  assert.throws(() => cli(root, ["promote", "L-k3", ...KB]), /--by jen/);
  const dry = cli(root, ["promote", "L-k3", "--by", "jen", "--dry-run", ...KB]);
  assert.match(dry.text, /dry-run — would nominate L-k3/);
  assert.deepEqual(lines(root, KNOWLEDGE_OUTBOX), []);
  const out = cli(root, [
    "promote",
    "L-k3",
    "--by",
    "jen",
    "--scope",
    "universal",
    "--kind",
    "rule",
    "--claim",
    CLAIM,
  ]);
  assert.match(out.text, /nominated L-k3 .* as fk-jen-rule-/);
  assert.equal(lines(root, KNOWLEDGE_OUTBOX).length, 1);
  assert.deepEqual(lines(root, HARNESS_INSIGHTS), []);
  const audit = readAudit(root).filter((a) => a.action === "promoted");
  assert.deepEqual([audit.length, audit[0].destination], [1, "knowledge-outbox"]);
  const again = cli(root, ["promote", "L-k3", "--by", "jen", ...KB]);
  assert.match(again.text, /already in the knowledge outbox/);
  assert.equal(lines(root, KNOWLEDGE_OUTBOX).length, 1);
});
