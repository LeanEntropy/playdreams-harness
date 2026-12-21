// PROJECT → HARNESS PROMOTION: an approved lesson becomes a proposal in the harness insight
// queue — but only on a human's say-so (`--scope any-project` at approval, or `promote` with an
// identity), never when any written field names project content, and the source event travels
// only as a kind + hash. Every case below is hermetic: a temp project tree, injected `now`, no
// network and no git.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { renderReport } from "./insights-lifecycle.mjs";
import { promotedTag, validatePromoted } from "./insights-schema.mjs";
import { addCandidate } from "./lesson-add.mjs";
import { approve } from "./lesson-apply.mjs";
import { recordPreview } from "./lesson-approve.mjs";
import { readAudit, readCandidate, recordEvent } from "./lesson-events.mjs";
import { clearLeakCache } from "./lesson-leak.mjs";
import { PROMOTED_CATEGORY_BY_ROLE, promote } from "./lesson-promote.mjs";
import { runCli } from "./lesson-propose.mjs";
import { defaultScope } from "./lesson-routes.mjs";
import { markAsDevRepo } from "./lib/dev-repo.fixtures.test.mjs";
import { personaIds } from "./lib/roles.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { HARNESS_INSIGHTS, TELEMETRY_LOG } from "./paths.mjs";
import { clearIdentityCache, resolveProjectIdentity } from "./project-identity.mjs";

const NOW = () => "2026-09-03T12:00:00.000Z";
const EVENT = "gate:B_gdd:pending>approved";
const okRun = (argv) => ({ ok: true, argv, output: "" });

const write = (root, rel, text) => {
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), text);
};

/** A project with a name, a game dir, a feature doc and engine files — every token class. */
function project() {
  const root = makeTempDir("pd-lesson-promote-");
  markAsDevRepo(root); // promotion is the harness owner's, in the dev repo (lesson-verbs.mjs)
  clearLeakCache();
  clearIdentityCache();
  write(root, ".playdreams/config.json", JSON.stringify({ gameDir: "Game", engine: "godot" }));
  write(
    root,
    ".playdreams/var/state/scope-state.json",
    JSON.stringify({ project: { name: "Aurora Drift" }, feature: { id: "f-12" } }),
  );
  write(root, "docs/features/near-win-continue.md", "# feature\n");
  write(root, "Game/scenes/tilebag.tscn", "[gd_scene]\n");
  write(root, "Game/scripts/moonwell.gd", "extends Node\n");
  write(root, "Game/art/skybird-logo.svg", "<svg/>\n");
  write(root, "Game/audio/thunderclap.ogg", "");
  write(root, "Game/data/loadouts.json", "{}\n");
  recordEvent(root, { kind: "gate", name: "B_gdd", from: "pending", to: "approved" }, { now: NOW });
  recordEvent(
    root,
    { kind: "feature", name: "f-7", from: "planned", to: "built", attempt: 0 },
    { now: NOW },
  );
  return root;
}

function candidate(root, { role = "architect", lesson = "Say what changed before the diff.", id }) {
  return addCandidate(
    root,
    { role, event: EVENT, lesson, evidence: EVENT },
    { now: NOW, id, session: "s1" },
  ).candidate;
}
/** add → show → approve: an applied lesson ready to promote. */
function applied(root, over) {
  const c = candidate(root, over);
  recordPreview(root, c.id, { now: NOW });
  approve(root, c.id, { by: "user", now: NOW, run: okRun });
  return c;
}

const queue = (root) =>
  existsSync(join(root, HARNESS_INSIGHTS))
    ? readFileSync(join(root, HARNESS_INSIGHTS), "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
const telemetry = (root) =>
  existsSync(join(root, TELEMETRY_LOG))
    ? readFileSync(join(root, TELEMETRY_LOG), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l))
    : [];

test("a role's default scope decides whether a lesson can leave the project at all", () => {
  for (const role of [...personaIds(), "architect"])
    assert.equal(defaultScope(role), "this-project", `${role} is project-local by default`);
  assert.equal(defaultScope("harness"), "any-project");
  const root = project();
  assert.equal(candidate(root, { id: "L-scope-1" }).scope, "this-project");
});

test("approve --scope any-project promotes; the default this-project approval does not", () => {
  const root = project();
  candidate(root, { id: "L-a1", lesson: "State the verdict before the evidence." });
  candidate(root, { id: "L-a2", lesson: "A count taken through a shell pipe can be truncated." });
  runCli(["show", "L-a1", "--root", root]);
  runCli(["approve", "L-a1", "--by", "user", "--root", root]);
  assert.deepEqual(queue(root), [], "a this-project approval writes nothing to the queue");

  runCli(["show", "L-a2", "--root", root]);
  const out = runCli(["approve", "L-a2", "--by", "user", "--scope", "any-project", "--root", root]);
  assert.match(out.text, /promoted L-a2 -> .*harness-insights\.jsonl as \[gotcha\]/);
  const [line] = queue(root);
  assert.equal(line.scope, "any-project");
  assert.equal(line.category, PROMOTED_CATEGORY_BY_ROLE.architect);
  assert.deepEqual(line.promoted, {
    lessonId: "L-a2",
    role: "architect",
    project: "aurora-drift",
    event: { kind: "gate", hash: createHash("sha1").update(EVENT).digest("hex") },
  });
  assert.equal(line.projectIdentity, "aurora-drift", "the stable identity, not the temp dir name");
  assert.equal(readCandidate(root, "L-a2").promoted.approvalSource, "cli");
});

test("promote: needs an identity, IS the scope decision, and records who and through which source", () => {
  const root = project();
  applied(root, { id: "L-p1", lesson: "A gate that never refuses is not a gate." });
  assert.deepEqual(queue(root), []);
  assert.throws(
    () => runCli(["promote", "L-p1", "--root", root]),
    /--by architect \(or user\|director\), or --via companion:<replyId>; got ""/,
  );
  assert.throws(() => promote(root, "L-p1", { by: "jen" }), /--by architect/);
  assert.equal(
    readCandidate(root, "L-p1").scope,
    "this-project",
    "a refused promote changes nothing",
  );
  assert.deepEqual(queue(root), []);
  const out = runCli([
    "promote",
    "L-p1",
    "--by",
    "architect",
    "--category",
    "friction",
    "--root",
    root,
  ]);
  assert.match(out.text, /promoted L-p1 .* source: cli\)/);
  assert.equal(out.verdict.status, "pass");
  const [line] = queue(root);
  assert.equal(line.category, "friction");
  assert.equal(line.observation, "A gate that never refuses is not a gate.");
  const c = readCandidate(root, "L-p1");
  assert.equal(c.scope, "any-project", "set explicitly by the promotion");
  assert.equal(c.promoted.fingerprint, line.fingerprint);
  assert.equal(c.promoted.by, "architect");
  assert.equal(c.promoted.approvalSource, "cli");

  const audit = readAudit(root).filter((a) => a.action === "promoted");
  assert.equal(audit.length, 1);
  assert.deepEqual([audit[0].lessonId, audit[0].by, audit[0].source], ["L-p1", "architect", "cli"]);
  assert.equal(audit[0].fingerprint, line.fingerprint);
  const rows = telemetry(root).filter((e) => e.kind === "lesson" && e.action === "promoted");
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].scope, rows[0].source], ["any-project", "cli"]);
});

test("promote refuses a proposed lesson, a skill gap and a harness-routed one", () => {
  const root = project();
  candidate(root, { id: "L-r1" });
  assert.throws(() => promote(root, "L-r1", { by: "user" }), /only an applied/);
  applied(root, { id: "L-r2", role: "harness", lesson: "The queue dedupes by fingerprint." });
  assert.throws(
    () => promote(root, "L-r2", { by: "user" }),
    /already appends to the insight queue/,
  );
  assert.throws(() => promote(root, "L-nope", { by: "user" }), /no lesson candidate/);
});

test("--dry-run prints the insight and writes nothing; a second promote dedupes", () => {
  const root = project();
  applied(root, { id: "L-d1", lesson: "An absent input is unverifiable, never a pass." });
  const dry = runCli(["promote", "L-d1", "--by", "user", "--dry-run", "--root", root]);
  assert.match(dry.text, /dry-run — would promote L-d1/);
  assert.deepEqual(queue(root), []);
  assert.equal(readCandidate(root, "L-d1").promoted, undefined);
  assert.equal(readCandidate(root, "L-d1").scope, "this-project", "a dry run decides nothing");

  runCli(["promote", "L-d1", "--by", "user", "--root", root]);
  const again = runCli(["promote", "L-d1", "--by", "user", "--root", root]);
  assert.match(again.text, /already in the harness queue \(fingerprint [0-9a-f]{40}\)/);
  assert.equal(queue(root).length, 1, "the fingerprint dedup keeps one line");
});

test("--report tags a promoted entry with where it came from", () => {
  const root = project();
  applied(root, { id: "L-t1", lesson: "Name the artifact the review is about." });
  promote(root, "L-t1", { by: "user", now: NOW });
  const text = readFileSync(join(root, HARNESS_INSIGHTS), "utf8");
  const lines = renderReport(text, "", { categories: ["gotcha"] }).join("\n");
  assert.match(lines, /\[promoted from aurora-drift\/architect\]/);
  assert.equal(promotedTag({}), "");
});

test("the promoted provenance has a validated shape; the event is a kind + sha1", () => {
  assert.deepEqual(validatePromoted(undefined), {});
  assert.deepEqual(validatePromoted({ lessonId: "L-1", role: "jen", project: "p" }), {
    promoted: { lessonId: "L-1", role: "jen", project: "p" },
  });
  const hash = "a".repeat(40);
  assert.deepEqual(
    validatePromoted({ lessonId: "L-1", role: "jen", project: "p", event: { kind: "gate", hash } })
      .promoted.event,
    { kind: "gate", hash },
  );
  assert.throws(
    () =>
      validatePromoted({
        lessonId: "L-1",
        role: "jen",
        project: "p",
        event: { kind: "feature", hash: "f-12" },
      }),
    /promoted\.event must be/,
  );
  assert.throws(() => validatePromoted({ lessonId: "L-1", role: "jen" }), /promoted.project/);
  assert.throws(() => validatePromoted("nope"), /must be an object/);
});

test("project identity prefers the ledger's name over the directory", () => {
  const root = project();
  const { identity, source } = resolveProjectIdentity(root);
  assert.equal(identity, "aurora-drift");
  assert.equal(source, "scope-state");
  const bare = makeTempDir("pd-identity-bare-");
  clearIdentityCache();
  const fallback = resolveProjectIdentity(bare);
  assert.equal(fallback.source, "directory", "no ledger, no git remote -> the directory name");
  assert.ok(fallback.identity.startsWith("pd-identity-bare-"));
});
