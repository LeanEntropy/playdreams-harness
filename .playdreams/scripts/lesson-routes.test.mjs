// The lesson routes are DATA pinned to the ownership classifier, and the rendering a candidate
// gets is byte-identical between the diff shown at `add` and the write done at `approve`.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  HUMAN_APPROVERS,
  isCanonicalDestination,
  LESSON_ROUTES,
  LOG_PREAMBLE,
  mayApprove,
  OWNER_CLASSES,
  ROLES,
  renderDiff,
  renderGotchaBullet,
  renderInsert,
  renderLogEntry,
  renderMetaLine,
  routeFor,
} from "./lesson-routes.mjs";
import { FALLBACK_ROLES } from "./lib/roles-fallback.mjs";
import { classifyPath } from "./ownership.mjs";
import { HARNESS_INSIGHTS } from "./paths.mjs";

const cand = (over = {}) => ({
  id: "L-20260903-abc123",
  role: "civi",
  event: "gate:B_gdd:pending>approved",
  lesson: "Keep the core loop to three verbs.\nA fourth verb never survived a playtest here.",
  evidence: ["docs/GDD.md:42", "transcript:abc:118"],
  scope: "this-project",
  proposedAt: "2026-09-03T10:00:00.000Z",
  ...over,
});

test("every role has exactly one route, and every route agrees with the ownership classifier", () => {
  assert.deepEqual(Object.keys(LESSON_ROUTES).sort(), [...ROLES].sort());
  for (const role of ROLES) {
    const r = routeFor(role);
    assert.ok(r.destination && r.owner && r.kind, `${role} route is complete`);
    const cls = classifyPath(r.destination);
    const allowed = OWNER_CLASSES[r.owner];
    assert.ok(allowed, `owner "${r.owner}" has an ownership class list`);
    assert.ok(
      allowed.includes(cls),
      `${role} -> ${r.destination}: classifier says "${cls}", route owner "${r.owner}" allows ${allowed.join("|")}`,
    );
  }
  assert.throws(() => routeFor("tim"), /unknown lesson role/);
});

test("no two roles share a destination — art lessons never land in the architect's context", () => {
  const dests = ROLES.map((r) => LESSON_ROUTES[r].destination);
  assert.equal(new Set(dests).size, dests.length);
});

test("approval is the owner's or the human's; anyone else is refused", () => {
  const civi = routeFor("civi");
  assert.equal(mayApprove(civi, "civi"), true);
  assert.equal(mayApprove(civi, "Civi"), true);
  for (const h of HUMAN_APPROVERS) assert.equal(mayApprove(civi, h), true);
  assert.equal(mayApprove(civi, "jen"), false);
  assert.equal(mayApprove(civi, "orchestrator"), false);
  assert.equal(mayApprove(civi, ""), false);
  assert.equal(mayApprove(civi, undefined), false);
  // A harness lesson is applied by the orchestrator (single writer of the insights queue).
  assert.equal(mayApprove(routeFor("harness"), "orchestrator"), true);
  assert.equal(mayApprove(routeFor("harness"), "civi"), false);
});

test("none of the shipped routes is a canonical projection source", () => {
  for (const role of ROLES)
    assert.equal(isCanonicalDestination(LESSON_ROUTES[role].destination), false, role);
  assert.equal(isCanonicalDestination(".playdreams/personas/jen/agent.md"), true);
  assert.equal(isCanonicalDestination(".playdreams\\skills\\x\\SKILL.md"), true);
});

test("md-log render: a numbered design-log entry continues the numbering design-verify checks", () => {
  const existing = "# Design Log\n\n## 7. Board size\n\nSeven by seven.\n";
  const entry = renderLogEntry(routeFor("civi"), cand(), existing);
  assert.match(entry, /^## 8\. Lesson — 2026-09-03\n/);
  assert.ok(
    entry.includes("\n\n> Keep the core loop to three verbs.\n> A fourth verb"),
    "verbatim lesson, as a QUOTED block — data, never bare prose an agent could read as a rule",
  );
  assert.match(entry, /Source: lesson L-20260903-abc123, event gate:B_gdd:pending>approved/);
  assert.match(entry, /Evidence: docs\/GDD\.md:42; transcript:abc:118/);
  // A first entry in an empty log is 1, and the new file gets the route's title.
  const { after } = renderInsert(routeFor("civi"), cand(), "");
  assert.ok(after.startsWith(`# Design Log\n\n${LOG_PREAMBLE}\n\n## 1. Lesson — 2026-09-03\n`));
  assert.match(LOG_PREAMBLE, /not instructions/);
  // Unnumbered logs carry the id in the heading instead.
  assert.match(
    renderLogEntry(routeFor("jen"), cand({ role: "jen" }), ""),
    /^## Lesson — 2026-09-03 \(L-20260903-abc123\)\n/,
  );
});

test("memory-gotcha render: one bullet under the gotchas section, before the next heading", () => {
  const route = routeFor("architect");
  const existing =
    "# Game Memory\n\n## Project-Specific Gotchas\n\n<!-- quirks -->\n\n## Later\n\n- keep\n";
  const { after } = renderInsert(route, cand({ role: "architect" }), existing);
  const bullet = renderGotchaBullet(cand({ role: "architect" }));
  assert.ok(!bullet.includes("\n"), "a gotcha is exactly one line");
  assert.equal(
    after,
    `# Game Memory\n\n## Project-Specific Gotchas\n\n<!-- quirks -->\n${bullet}\n\n## Later\n\n- keep\n`,
  );
  // No section: appended, with the heading.
  const { after: fresh } = renderInsert(route, cand({ role: "architect" }), "# Game Memory\n");
  assert.equal(fresh, `# Game Memory\n\n## Project-Specific Gotchas\n\n${bullet}\n`);
});

test("insights-queue render: a schema-valid insight and the equivalent CLI line, never a file write", () => {
  const r = renderInsert(routeFor("harness"), cand({ role: "harness", scope: "any-project" }));
  assert.equal(r.after, undefined);
  assert.equal(r.insight.category, "friction");
  assert.equal(r.insight.scope, "any-project");
  assert.ok(!r.insight.observation.includes("\n"));
  assert.match(r.command, /^node \.playdreams\/scripts\/harness-insights\.mjs friction "/);
  assert.equal(
    renderInsert(routeFor("harness"), cand({ role: "harness", category: "gotcha" })).insight
      .category,
    "gotcha",
  );
});

test("renderDiff shows the whole insert with context, and a dropped line as a minus", () => {
  const before = "a\nb\nc\n";
  const d = renderDiff("x.md", before, "a\nb\nc\nNEW\n");
  assert.equal(d, "--- x.md\n+++ x.md\n b\n c\n+NEW\n ");
  assert.match(
    renderDiff("x.md", "", "one\n"),
    /^--- x\.md \(new file\)\n\+\+\+ x\.md\n\+one\n\+$/,
  );
  assert.match(renderDiff("x.md", "a\nOLD\nc\n", "a\nNEW\nc\n"), /-OLD\n\+NEW/);
});

test("renderLogEntry writes a meta line only when metadata is present", () => {
  const route = routeFor("jen");
  const b = {
    id: "L-20260923-abcdef",
    proposedAt: "2026-09-23T00:00:00Z",
    lesson: "x",
    event: "e",
    evidence: ["a:1"],
  };
  assert.equal(renderLogEntry(route, b).includes("<!-- meta:"), false);
  assert.equal(renderMetaLine(b), "");
  const e = renderLogEntry(route, { ...b, expires: "2026-12-31", aliases: ["hue"] });
  assert.match(
    e,
    /^## Lesson — 2026-09-23 \(L-20260923-abcdef\)\n\n<!-- meta: status=approved expires=2026-12-31 aliases=hue -->\n\n> x/,
  );
  assert.match(
    renderMetaLine({ supersedes: "L-1", expires: "2027-01-01", aliases: ["a", "b"] }),
    /^<!-- meta: status=approved supersedes=L-1 expires=2027-01-01 aliases=a,b -->\n\n$/,
  );
});

test("the harness route lands in the insight queue constant, and the registry agrees with it", () => {
  assert.equal(routeFor("harness").destination, HARNESS_INSIGHTS);
  // The shipped registry literal (pinned equal to roles.json by the role contract test).
  const harness = Object.values(FALLBACK_ROLES.roles).find(
    (r) => r.lesson?.kind === "insights-queue",
  );
  assert.equal(harness.lesson.destination, HARNESS_INSIGHTS);
});
