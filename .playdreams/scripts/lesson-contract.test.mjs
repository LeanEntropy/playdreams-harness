// Every lesson writer is told the same contract: its example `lesson:` (with ev=), `used:` and
// `wrong:` lines parse with the real grammar, it names the three writer checks, and it never tells
// the session to ask the user about a lesson.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parseAgentLines } from "./lib/agent-lesson-line.mjs";
import { claimRefusals } from "./lib/field-knowledge-nomination.mjs";
import { personaProblem } from "./lib/persona-compose.mjs";
import { parseNote } from "./lib/research-note.mjs";
import { loadRoles, personaIds } from "./lib/roles.mjs";
import { repoRoot } from "./paths.mjs";
import { buildInMemory } from "./projection-build.mjs";

const ROOT = repoRoot(import.meta.url);
const made = buildInMemory({ root: ROOT, engines: null });
const textOf = (rel) => made.get(rel) ?? readFileSync(join(ROOT, rel), "utf8");
const FILES = [
  // The composed roles, base fragments included.
  ...personaIds().map((id) => `.agents/skills/${id}/role.md`),
  ".playdreams/agent-extensions/_dev-story-harness-wrapper.md",
  ".playdreams/agent-extensions/_lessons.md",
  ".playdreams/commands/orchestrator.md",
];

for (const rel of FILES)
  test(`${rel}: example lines parse and the checks are named`, () => {
    const text = textOf(rel);
    const { lessons, marks } = parseAgentLines(text);
    assert.ok(
      lessons.some((l) => l.ev),
      "an example lesson with ev= parses",
    );
    assert.ok(
      marks.some((m) => m.mark === "used"),
      "a used: example parses",
    );
    assert.ok(
      marks.some((m) => m.mark === "wrong" && m.reason),
      "a wrong: example parses",
    );
    for (const check of ["Proof", "Where", "New"])
      assert.ok(text.includes(`**${check}**`), `names the ${check} check`);
    // Nobody in a project is asked about a lesson: no writer is told to ask or relay a question.
    assert.ok(!/AskUserQuestion/.test(lessonText(text)), "no AskUserQuestion for lessons");
    assert.ok(!/asks? the user/i.test(lessonText(text)), "never tells the session to ask the user");
    assert.ok(/nobody (?:in the project )?is asked/i.test(text), "says nobody is asked");
  });

/** The text from the lesson contract on (a persona file also asks the user about other things). */
function lessonText(text) {
  const i = text.search(/\*\*Lessons\*\*|## Agent-proposed lessons/);
  return i < 0 ? text : text.slice(i, i + 2500);
}

// 6.4 / 6.8 — research notes: each writer carries an example note header that parses with the real
// header grammar (a `finding:` line included) and names the Sourced check.
for (const rel of FILES.filter((f) => !f.endsWith("orchestrator.md")))
  test(`${rel}: the example research note header parses and Sourced is named`, () => {
    const text = textOf(rel).replace(/\r\n/g, "\n");
    const lines = text.split("\n");
    const start = lines.findIndex((l) => /^\s*question: /.test(l));
    assert.ok(start >= 0, "an example note header");
    const end = lines.findIndex((l, i) => i > start && /^\s*finding: /.test(l));
    assert.ok(end > start, "the example carries a finding: line");
    const { header, errors } = parseNote(lines.slice(start, end + 1).join("\n"));
    assert.deepEqual(errors, []);
    assert.ok(header.finding?.claim, "the finding parses");
    assert.deepEqual(claimRefusals(header.finding.claim), [], "the example finding would travel");
    assert.ok(text.includes("**Sourced**"), "names the Sourced check");
  });

// The required-fragment check (plan Task 3.6): each persona's role layer includes every fragment
// the registry requires of it exactly once — the lessons and research contract arrive through
// them — and a role layer missing {{> lessons-rules}} fails to compose.
for (const id of personaIds()) {
  const rel = `.playdreams/personas/${id}/agent.md`;
  test(`${id}: the role layer includes each required fragment exactly once`, () => {
    const text = readFileSync(join(ROOT, rel), "utf8");
    const required = loadRoles().roles[id].base?.required ?? [];
    assert.ok(required.includes("lessons-rules") && required.includes("research-rules"));
    for (const name of required)
      assert.equal(text.split(`{{> ${name}}}`).length - 1, 1, `${rel}: {{> ${name}}}`);
    assert.equal(personaProblem({ root: ROOT, rel, text }), null);
  });
}

// Task 7.5: every shipped persona carries the one AGENT MEMORY sentence and the one insight bullet,
// and the registry requires both (v1.193.1), so a role body that drops one fails to compose.
for (const id of personaIds())
  test(`${id}: the registry requires {{> memory}} and {{> insights}}; the body has each once`, () => {
    const text = readFileSync(join(ROOT, `.playdreams/personas/${id}/agent.md`), "utf8");
    const required = loadRoles().roles[id].base?.required ?? [];
    for (const name of ["memory", "insights"]) {
      assert.ok(required.includes(name), `${id}: base.required lists ${name}`);
      assert.equal(text.split(`{{> ${name}}}`).length - 1, 1, `${id}: {{> ${name}}}`);
    }
  });

test("a role layer missing {{> lessons-rules}} fails the contract", () => {
  const rel = ".playdreams/personas/civi/agent.md";
  const text = readFileSync(join(ROOT, rel), "utf8").replace("{{> lessons-rules}}", "Lessons.");
  assert.match(
    personaProblem({ root: ROOT, rel, text }),
    /required fragment \{\{> lessons-rules\}\}/,
  );
});

// The wording matches the behaviour: proven agent lessons go to the project memory; manual candidates are approve-only. "Nothing is ever applied" was false.
test("_lessons.md names both channels and never claims nothing is applied", () => {
  const text = readFileSync(join(ROOT, ".playdreams/agent-extensions/_lessons.md"), "utf8");
  assert.ok(!/Nothing is ever applied/i.test(text), "the false claim is gone");
  assert.match(text, /project memory\*\* at once/, "a proven agent lesson is stored at once");
  assert.match(text, /approve-only/, "manual candidates are approve-only");
});
