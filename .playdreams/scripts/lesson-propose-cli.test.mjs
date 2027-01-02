// The lesson channel's DESTINATIONS and its CLI: a project gotcha through the bounded memory
// write, a harness lesson through the insight queue, and every verb of the CLI with the verdict it
// reports. The proposal/approval semantics are in lesson-propose.test.mjs; the shared fixtures in
// lesson-propose.fixtures.test.mjs.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fingerprintInsight } from "./harness-insights.mjs";
import { approve, rollback } from "./lesson-apply.mjs";
import { readCandidate } from "./lesson-events.mjs";
import { base, EVENT, NOW, okRun, preview, project } from "./lesson-propose.fixtures.test.mjs";
import { addCandidate, renderCandidateDiff, runCli } from "./lesson-propose.mjs";
import { MEMORY_BUDGET_CHARS } from "./memory-write.mjs";
import { GAME_MEMORY, HARNESS_INSIGHTS } from "./paths.mjs";

test("a MEMORY.md gotcha goes through the bounded write: over budget overflows, never refuses", () => {
  const root = project();
  const filler = Array.from({ length: 40 }, (_, i) => `- old fact ${i} ${"x".repeat(150)}`).join(
    "\n",
  );
  const pre = `# Game Memory\n\n## Project-Specific Gotchas\n\n${filler}\n`;
  assert.ok(pre.length > MEMORY_BUDGET_CHARS, "precondition: already over budget");
  writeFileSync(join(root, GAME_MEMORY), pre);
  addCandidate(root, base({ role: "architect", lesson: "Never await in _process." }), {
    now: NOW,
    id: "L-1",
  });
  preview(root, "L-1");
  const r = approve(root, "L-1", { by: "architect", now: NOW, run: okRun });
  assert.match(r.warning, /exceeded its 6000-char budget/);
  assert.ok(r.overflowPath?.endsWith("MEMORY.md.overflow.md"));
  const now = readFileSync(join(root, GAME_MEMORY), "utf8");
  assert.ok(now.length <= MEMORY_BUDGET_CHARS);
  assert.ok(
    now.includes("- Never await in _process. (lesson L-1;"),
    "the newest entry survives the drop",
  );
  assert.equal(rollback(root, "L-1", { now: NOW }).restored, "pre-image");
  assert.equal(readFileSync(join(root, GAME_MEMORY), "utf8"), pre);
});

test("a harness lesson lands in the insights queue via appendInsight, deduped by fingerprint", () => {
  const root = project();
  addCandidate(
    root,
    base({ role: "harness", lesson: "The template scan gate fires on tests too." }),
    { now: NOW, id: "L-1" },
  );
  const c = readCandidate(root, "L-1");
  assert.equal(c.scope, "any-project");
  assert.equal(c.category, "friction");
  assert.match(renderCandidateDiff(root, c), /appendInsight/);
  assert.throws(
    () => approve(root, "L-1", { by: "civi", now: NOW, run: okRun }),
    /--by orchestrator/,
  );
  preview(root, "L-1");
  const r = approve(root, "L-1", { by: "orchestrator", now: NOW, run: okRun });
  assert.equal(r.warning, null);
  const rows = readFileSync(join(root, HARNESS_INSIGHTS), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].observation, "The template scan gate fires on tests too.");
  assert.equal(rows[0].fingerprint, fingerprintInsight("friction", rows[0].observation));
  addCandidate(
    root,
    base({ role: "harness", lesson: "The template scan gate fires on tests too." }),
    { now: NOW, id: "L-2" },
  );
  preview(root, "L-2");
  assert.match(
    approve(root, "L-2", { by: "user", now: NOW, run: okRun }).warning,
    /already in the queue/,
  );
  assert.equal(rollback(root, "L-1", { now: NOW }).restored, "deleted");
  assert.equal(existsSync(join(root, HARNESS_INSIGHTS)), false);
});

test("the CLI: events, add, list, show, approve, rollback, dismiss-event — with verdict.mjs verdicts", () => {
  const root = project();
  const cli = (args) => runCli(args, root);
  // An empty store is UNVERIFIABLE, never a pass (the verdict contract).
  assert.equal(cli(["list"]).verdict.status, "unverifiable");
  const ev = cli(["events"]);
  assert.match(ev.text, new RegExp(`^${EVENT}  ${NOW()}$`, "m"));
  assert.equal(ev.verdict.status, "pass");
  assert.equal(ev.verdict.of, 1);
  const added = cli([
    "add",
    "--role",
    "dani",
    "--event",
    EVENT,
    "--lesson",
    "Lead with the hook.",
    "--evidence",
    "docs/GDD.md:7",
    "--evidence",
    EVENT,
  ]);
  const id = /proposed (L-\S+) ->/.exec(added.text)[1];
  assert.match(
    added.text,
    /diff an approval applies:\n--- \.playdreams\/var\/dani\/memory\.jsonl \(new file\)/,
  );
  assert.match(added.text, /review: node .*lesson-propose\.mjs publish L-\S+/);
  assert.match(added.text, /approve L-\S+ --by dani/);
  assert.equal(added.verdict.detail, "proposed — nothing applied");
  assert.match(cli(["list"]).text, new RegExp(`${id}  \\[proposed\\]  dani -> `));
  assert.match(cli(["list"]).text, /publish \(Companion, human-verified\)/);
  assert.equal(
    cli(["events"]).text,
    "[lessons] no un-distilled events",
    "a cited event is distilled",
  );
  assert.throws(() => cli(["approve", id, "--by", "civi"]), /--by dani/);
  assert.throws(() => cli(["approve", id, "--by", "dani"]), /has not been shown/);
  const shown = cli(["show", id]);
  assert.match(shown.text, /> Lead with the hook\./);
  assert.match(shown.text, /preview [0-9a-f]{12} recorded — approve is bound to this diff/);
  assert.match(readCandidate(root, id).previewHash, /^[0-9a-f]{40}$/);
  const ap = cli(["approve", id, "--by", "dani"]);
  assert.match(ap.text, /applied L-\S+ -> \.playdreams\/var\/dani\/memory\.jsonl \(source: cli;/);
  assert.equal(ap.verdict.status, "pass", "no targeted test on the dani route");
  assert.match(cli(["approve", id, "--by", "dani"]).text, /already applied/);
  assert.match(cli(["rollback", id]).text, /restored \(switched off\)/);
  assert.throws(
    () => cli(["dismiss-event", "gate:X:a>b", "--reason", "noise"]),
    /not in the ledger/,
  );
  assert.throws(() => cli(["nonsense"]), /usage:/);
});

test("an unauthorized approve changes NOTHING — not even the --scope it carried", () => {
  const root = project();
  addCandidate(root, base(), { now: NOW, id: "L-s" });
  assert.throws(
    () => runCli(["approve", "L-s", "--by", "jen", "--scope", "any-project"], root),
    /--by civi/,
  );
  const c = readCandidate(root, "L-s");
  assert.equal(c.scope, "this-project", "the scope rewrite never ran");
  assert.equal(c.status, "proposed");
  assert.equal(c.previewHash, undefined);
});

test("the CLI verdict on approve: absent test is unverifiable; a failing one rolls back and is fail", () => {
  const root = project();
  const a = addCandidate(root, base({ role: "architect" }), { now: NOW, id: "L-1" });
  assert.equal(a.candidate.role, "architect");
  runCli(["show", "L-1"], root);
  const r = runCli(["approve", "L-1", "--by", "architect"], root);
  assert.equal(r.verdict.status, "unverifiable", "memory-write.test.mjs is not in this project");
  assert.match(r.verdict.reason, /not present in this project/);
  // A stub test that fails: the apply is rolled back, the verdict is fail, the output carries the
  // test's own, and the candidate is proposed again.
  mkdirSync(join(root, ".playdreams/scripts"), { recursive: true });
  writeFileSync(
    join(root, ".playdreams/scripts/memory-write.test.mjs"),
    'import { test } from "node:test";\ntest("boom", () => { throw new Error("nope"); });\n',
  );
  addCandidate(root, base({ role: "architect" }), { now: NOW, id: "L-2" });
  runCli(["show", "L-2"], root);
  const before = readFileSync(join(root, GAME_MEMORY), "utf8");
  const f = runCli(["approve", "L-2", "--by", "architect"], root);
  assert.equal(f.verdict.status, "fail");
  assert.match(f.verdict.reason, /FAILED — the apply was rolled back automatically/);
  assert.match(f.text, /targeted test \.playdreams\/scripts\/memory-write\.test\.mjs:/);
  assert.match(f.text, /ROLLED BACK L-2: .* restored; the candidate is proposed again/);
  assert.equal(readCandidate(root, "L-2").status, "proposed");
  assert.equal(readFileSync(join(root, GAME_MEMORY), "utf8"), before);
  // --keep-on-fail is the opt-in to the old behaviour, and the verdict still says fail.
  runCli(["show", "L-2"], root);
  const k = runCli(["approve", "L-2", "--by", "architect", "--keep-on-fail"], root);
  assert.equal(k.verdict.status, "fail");
  assert.match(k.verdict.reason, /KEPT on a failing/);
  assert.equal(readCandidate(root, "L-2").status, "applied");
});

test("--root runs a verb against another project tree, from any cwd", () => {
  const root = project();
  addCandidate(
    root,
    {
      role: "civi",
      event: EVENT,
      lesson: "Name the pillar the feature serves.",
      evidence: "docs/GDD.md:12",
    },
    { now: NOW, id: "L-root-1" },
  );
  // The default root is the caller's; --root overrides it, so no `cd` is needed to read a store.
  assert.equal(runCli(["list"], root).text.includes("L-root-1"), true);
  assert.equal(runCli(["list", "--root", root]).text.includes("L-root-1"), true);
  assert.match(runCli(["show", "L-root-1", "--root", root]).text, /Name the pillar/);
});

// A06: a repeated singular flag became an array that String() comma-joined into the record.
test("a repeated singular flag is refused, never comma-joined", () => {
  const root = project();
  assert.throws(
    () =>
      runCli(
        [
          "add",
          "--role",
          "civi",
          "--event",
          EVENT,
          "--lesson",
          "Three verbs.",
          "--lesson",
          "Never four.",
          "--evidence",
          "docs/GDD.md:42",
        ],
        root,
      ),
    /--lesson was given more than once/,
  );
  assert.throws(() => runCli(["reject", "L-1", "--reason", "a", "--reason", "b"], root), {
    message: /--reason was given more than once/,
  });
});
