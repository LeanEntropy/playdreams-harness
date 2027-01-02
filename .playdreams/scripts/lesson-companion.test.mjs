// THE HUMAN-VERIFIED PATH: publish pending lessons as Companion pages, a browser click lands a
// reply, and `approve --via companion:<replyId>` verifies that reply is THIS candidate's,
// on THIS candidate's page, and an approval — before anything is written.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { appendReply } from "./decision-companion.mjs";
import { lessonPageSlug } from "./lesson-companion.mjs";
import { readAudit, readCandidate } from "./lesson-events.mjs";
import { base, NOW, preview, project, telemetry } from "./lesson-propose.fixtures.test.mjs";
import { addCandidate, runCli } from "./lesson-propose.mjs";
import { approvalsBySource } from "./lesson-report.mjs";
import { COMPANION_DIR, COMPANION_REPLIES } from "./paths.mjs";

const reply = (root, r) => appendReply(r, join(root, COMPANION_REPLIES), NOW).id;
const page = (root, slug) =>
  JSON.parse(readFileSync(join(root, COMPANION_DIR, "pages", `${slug}.page.json`), "utf8"));

test("publish: one page per pending lesson, in the owner's filename partition, with one bound question", () => {
  const root = project();
  assert.equal(runCli(["publish"], root).verdict.status, "unverifiable", "nothing pending");
  addCandidate(root, base(), { now: NOW, id: "L-c1" });
  addCandidate(root, base({ role: "jen", lesson: "Warm the palette." }), { now: NOW, id: "L-c2" });
  const out = runCli(["publish"], root);
  assert.equal(out.verdict.status, "pass");
  assert.equal(out.verdict.checked, 2);
  assert.match(
    out.text,
    /published L-c1 -> .*design-lesson-l-c1\.page\.json \(question lesson:L-c1\)/,
  );
  assert.match(out.text, /published L-c2 -> .*art-lesson-l-c2\.page\.json/);
  assert.match(out.text, /STOP here — nothing is approved by publishing/);
  const p = page(root, lessonPageSlug(readCandidate(root, "L-c1")));
  assert.equal(p.author, "civi");
  assert.equal(p.status, "review");
  const qs = p.blocks.filter((b) => b.type === "question");
  assert.deepEqual(
    qs.map((q) => [q.id, q.kind, q.options]),
    [["lesson:L-c1", "choice", ["approve", "reject"]]],
  );
  const doc = p.blocks.find((b) => b.type === "document").md;
  assert.match(
    doc,
    /```\n--- \.playdreams\/var\/civi\/memory\.jsonl \(new file\)/,
    "the diff, fenced",
  );
  assert.match(p.blocks[0].md, /> Three verbs, never four\./, "the lesson, quoted");
  const c = readCandidate(root, "L-c1");
  assert.equal(c.companion.slug, "design-lesson-l-c1");
  assert.equal(c.companion.questionId, "lesson:L-c1");
  assert.match(c.previewHash, /^[0-9a-f]{40}$/, "publishing IS the shown diff");
  assert.equal(c.status, "proposed", "nothing approved");
});

test("approve --via: the reply must exist, stand, be an approval, and answer THIS candidate on ITS page", () => {
  const root = project();
  addCandidate(root, base(), { now: NOW, id: "L-c1" });
  addCandidate(root, base({ lesson: "Another." }), { now: NOW, id: "L-c2" });
  const cli = (args) => runCli(args, root);
  // Never published: there is no page a reply could belong to.
  assert.throws(() => cli(["approve", "L-c1", "--via", "companion:nope"]), /no such reply stands/);
  cli(["publish"]);
  assert.throws(
    () => cli(["approve", "L-c1", "--via", "nonsense"]),
    /--via must be companion:<replyId>/,
  );
  const scope = "page:design-lesson-l-c1";
  const wrongPage = reply(root, {
    scope: "page:design-lesson-l-c2",
    ref: "lesson:L-c1",
    verdict: "approve",
  });
  assert.throws(
    () => cli(["approve", "L-c1", "--via", `companion:${wrongPage}`]),
    /belongs to page:design-lesson-l-c2, not page:design-lesson-l-c1/,
  );
  const promoteQ = reply(root, { scope, ref: "lesson:L-c1:promote", verdict: "approve" });
  assert.throws(
    () => cli(["approve", "L-c1", "--via", `companion:${promoteQ}`]),
    /answers "lesson:L-c1:promote", not the approve question/,
  );
  const rejected = reply(root, { scope, ref: "lesson:L-c1", verdict: "reject", comment: "no" });
  assert.throws(
    () => cli(["approve", "L-c1", "--via", `companion:${rejected}`]),
    /verdict "reject" is not an approval/,
  );
  const withdrawn = reply(root, { scope, ref: "lesson:L-c1", verdict: "approve" });
  reply(root, { scope, ref: "lesson:L-c1", amends: withdrawn, withdrawn: true });
  assert.throws(
    () => cli(["approve", "L-c1", "--via", `companion:${withdrawn}`]),
    /no such reply stands/,
  );
  const other = reply(root, {
    scope: "page:design-lesson-l-c2",
    ref: "lesson:L-c2",
    verdict: "approve",
  });
  assert.throws(() => cli(["approve", "L-c1", "--via", `companion:${other}`]), /belongs to/);
  assert.equal(readCandidate(root, "L-c1").status, "proposed", "every refusal wrote nothing");
  assert.equal(existsSync(join(root, ".playdreams/var/civi/memory.jsonl")), false);

  const ok = reply(root, {
    scope,
    ref: "lesson:L-c1",
    verdict: "approve",
    comment: "yes, ship it",
  });
  const out = cli(["approve", "L-c1", "--via", `companion:${ok}`]);
  assert.match(out.text, /applied L-c1 -> .*memory\.jsonl \(source: companion;/);
  const c = readCandidate(root, "L-c1");
  assert.equal(c.status, "applied");
  assert.equal(c.appliedBy, "user");
  assert.deepEqual(
    [c.approval.source, c.approval.by, c.approval.replyId],
    ["companion", "user", ok],
  );
  assert.match(c.approval.at, /^\d{4}-\d{2}-\d{2}T/);
  const applied = readAudit(root).find((a) => a.action === "applied");
  assert.equal(applied.source, "companion");
  assert.equal(applied.replyId, ok);
  const rows = telemetry(root);
  assert.equal(rows.find((e) => e.action === "approved").source, "companion");
  assert.deepEqual(approvalsBySource(rows), { cli: 0, companion: 1 });
  // The same reply id used twice is a no-op (already applied), not a second write.
  assert.match(cli(["approve", "L-c1", "--via", `companion:${ok}`]).text, /already applied/);
});

test("a published candidate is still approvable on the CLI — recorded as the weaker source", () => {
  const root = project();
  addCandidate(root, base(), { now: NOW, id: "L-c1" });
  runCli(["publish", "L-c1"], root);
  const out = runCli(["approve", "L-c1", "--by", "civi"], root);
  assert.match(out.text, /source: cli/);
  assert.equal(readCandidate(root, "L-c1").approval.source, "cli");
  // `show` after `publish` re-records the same hash — the page and the terminal show one diff.
  addCandidate(root, base({ lesson: "Two." }), { now: NOW, id: "L-c2" });
  runCli(["publish", "L-c2"], root);
  const h1 = readCandidate(root, "L-c2").previewHash;
  preview(root, "L-c2");
  assert.equal(readCandidate(root, "L-c2").previewHash, h1);
});
