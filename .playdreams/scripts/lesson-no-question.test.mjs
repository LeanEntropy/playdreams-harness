// @policy-exempt: behaviour test of lesson routing
// PROJECTS NEVER ASK THEIR USERS ABOUT LESSONS. In a game project every lesson reaches the harness
// owner automatically and nothing is put in front of the project's user: a persona lesson is a
// `lesson:` line (staged and applied by code), a harness or architect lesson goes straight to the
// harness owner's insight queue, a skill gap stays in the project as an offer to its user (the one
// question a project asks), and a candidate an older harness left
// pending (and its Companion page) is routed the same way at Stop. Outside the dev repo — a marker a
// project cannot carry with one file (lib/dev-repo.mjs) — publish, approve, promote and close refuse,
// at the verb AND at the publish boundary itself.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { publishCandidates } from "./lesson-companion.mjs";
import { readCandidate, readCandidates } from "./lesson-events.mjs";
import { base, NOW, project } from "./lesson-propose.fixtures.test.mjs";
import { addCandidate, runCli } from "./lesson-propose.mjs";
import { routePending } from "./lib/lesson-route-owner.mjs";
import { personaIds } from "./lib/roles.mjs";
import { HARNESS_INSIGHTS } from "./paths.mjs";
import { addGapCandidate } from "./skill-gap.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ADD = [
  "--event",
  "gate:B_gdd:pending>approved",
  "--lesson",
  "Three verbs.",
  "--evidence",
  "docs/GDD.md:1",
];
/** A plain game project: a package.json of its own, so the dev-repo marker fails. */
function gameProject() {
  const root = project();
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "my-game" }));
  return root;
}
const insights = (root) =>
  existsSync(join(root, HARNESS_INSIGHTS))
    ? readFileSync(join(root, HARNESS_INSIGHTS), "utf8").trim().split("\n").filter(Boolean)
    : [];

test("outside the dev repo every deciding verb refuses, for every role", () => {
  const root = gameProject();
  for (const role of personaIds())
    assert.throws(() => runCli(["add", "--role", role, ...ADD], root), /lesson:.*line/);
  addCandidate(root, base(), { now: NOW, id: "L-x" });
  addCandidate(root, base({ role: "harness" }), { now: NOW, id: "L-h" });
  for (const argv of [
    ["publish"],
    ["publish", "L-h"],
    ["approve", "L-x", "--by", "user"],
    ["approve", "L-h", "--by", "user"],
    ["promote", "L-x", "--by", "user"],
  ])
    assert.throws(() => runCli(argv, root), /never asks/, argv.join(" "));
  assert.throws(() => publishCandidates(root), /never asks/, "the publish boundary itself");
});

test("a harness or architect lesson added in a project goes straight to the insight queue", async () => {
  const root = gameProject();
  assert.match((await runCli(["add", "--role", "harness", ...ADD], root)).text, /routed/);
  assert.match((await runCli(["add", "--role", "architect", ...ADD], root)).text, /routed/);
  assert.equal(insights(root).length, 2);
  assert.ok(readCandidates(root).every((c) => c.status === "routed"));
});

test("pending candidates an older harness left behind are routed, pages retired; a gap stays", async () => {
  const root = gameProject();
  addCandidate(root, base({ role: "harness" }), { now: NOW, id: "L-h" });
  addCandidate(root, base(), { now: NOW, id: "L-c" });
  const page = join(root, ".playdreams/var/companion/pages/design-lesson-l-c.page.json");
  mkdirSync(dirname(page), { recursive: true });
  writeFileSync(page, "{}");
  const c = readCandidate(root, "L-c");
  writeFileSync(
    join(root, ".playdreams/var/lessons/L-c.json"),
    JSON.stringify({ ...c, companion: { slug: "design-lesson-l-c" } }),
  );
  const gap = addGapCandidate(root, {
    role: "architect",
    queryKey: "grid hex layout",
    proposedName: "hex-grid-layout",
    evidence: [{ ts: "2026-11-01T00:00:00Z", miss: true }],
  }).candidate;
  const r = await routePending(root, { now: NOW });
  assert.deepEqual(r.routed.sort(), ["L-c", "L-h"]);
  assert.equal(readCandidate(root, gap.id).status, "proposed", "a gap is offered, never routed");
  assert.equal(existsSync(page), false, "the Companion question is gone");
  assert.equal(insights(root).length, 1, "the harness lesson only; the gap files no insight");
  assert.equal(readCandidate(root, "L-c").status, "routed");
});

test("inside the dev repo the owner's verbs still run", () => {
  const root = project();
  assert.match(runCli(["add", "--role", "civi", ...ADD], root).text, /proposed/);
});

test("/learn shows the user nothing to approve; the doctrine forbids the question", () => {
  const learn = readFileSync(join(REPO, ".claude/commands/learn.md"), "utf8");
  assert.doesNotMatch(
    learn,
    /lesson-propose\.mjs (?:publish|promote|add|approve)|--via companion|knowledge-nominate|show the user/,
  );
  assert.match(learn, /lesson: \[/);
  const doctrine = readFileSync(join(REPO, ".playdreams/harness-doctrine.md"), "utf8");
  assert.match(doctrine, /Never ask the user about lessons/);
});
