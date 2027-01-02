// What an older harness left behind: a lesson or finding candidate is never applied, shown, routed or
// decided by a CLI verb; an applied one can be rolled back; `agent-lessons` lists it, read-only.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { approve } from "./lesson-apply.mjs";
import { parseVia } from "./lesson-approve.mjs";
import { pendingCandidates, readCandidate, readCandidates } from "./lesson-events.mjs";
import { rollbackPath } from "./lesson-rollback.mjs";
import { VERBS } from "./lesson-verbs.mjs";
import { NEUTRAL, older, project, put, staged } from "./lib/agent-lesson.fixtures.test.mjs";
import { onStop, pendingNonAgent } from "./lib/agent-lesson-hooks.mjs";
import { addEntry, readMemory } from "./lib/agent-memory.mjs";
import { ENGINEERING_LOG, HARNESS_INSIGHTS } from "./paths.mjs";

const OUTBOX = ".playdreams/var/knowledge/outbox.jsonl";
const LINE = `lesson: [method universal] ${NEUTRAL}`;

test("an older lesson candidate is never applied, and no CLI verb decides it", () => {
  const root = project();
  const log = "# Engineering Log\n\n## 1. Old\n\nkept\n";
  put(root, ENGINEERING_LOG, log);
  const { id } = older(root, LINE, { status: "proposed" });
  assert.throws(() => approve(root, id, { by: "user" }), /came from an agent/);
  assert.throws(() => parseVia("auto"), /companion/);
  for (const v of Object.keys(VERBS)) {
    try {
      VERBS[v](root, { id, flags: { by: "user", reason: "x", authored: "x", via: "auto" } });
    } catch {
      /* a refusal is the expected answer */
    }
    assert.equal(readCandidate(root, id)?.status, "proposed", v);
  }
  assert.equal(readFileSync(join(root, ENGINEERING_LOG), "utf8"), log);
  assert.equal(existsSync(join(root, OUTBOX)), false);
});

test("an older staged finding is not pending, and a Stop neither routes it nor files an insight", async () => {
  const root = project();
  const { id } = older(root, LINE, { status: "proposed", kind: "agent-finding" });
  assert.deepEqual(pendingCandidates(root), []);
  assert.equal(pendingNonAgent(root), false);
  await onStop({ cwd: root, session_id: "s1", last_assistant_message: "Done." }, { root });
  assert.equal(readCandidate(root, id).status, "proposed");
  assert.equal(existsSync(join(root, HARNESS_INSIGHTS)), false);
  assert.equal(existsSync(join(root, OUTBOX)), false);
});

test("rolling back an older applied lesson switches its memory entry off and leaves the log", () => {
  const root = staged();
  const [c] = readCandidates(root);
  const log = `# Engineering Log\n\n## Lesson\n\n> ${NEUTRAL}\n`;
  put(root, ENGINEERING_LOG, log);
  const blob = { id: c.id, destination: ENGINEERING_LOG, preImage: null, postHash: "x" };
  const rel = rollbackPath(root, c.id).slice(root.length + 1);
  put(root, rel, JSON.stringify(blob));
  const entry = { role: "engineering", kind: "failed", rule: NEUTRAL };
  const proof = { type: "feature-done", ref: "feature:f-1" };
  addEntry(root, { ...entry, proof, origin: `lesson:${c.id}` });
  VERBS.rollback(root, { id: c.id, flags: { by: "user" } });
  assert.equal(readCandidate(root, c.id).status, "rolled-back");
  assert.equal(readMemory(root, "engineering")[0].status, "off");
  assert.equal(readFileSync(join(root, ENGINEERING_LOG), "utf8"), log);
});

test("agent-lessons lists role, status, proof, flags and text, and changes no file", () => {
  const root = staged();
  const snap = () =>
    readdirSync(root, { recursive: true })
      .map((f) => `${f}:${statSync(join(root, f)).mtimeMs}:${statSync(join(root, f)).size}`)
      .sort()
      .join("\n");
  const before = snap();
  let lines = [];
  for (let i = 0; i < 5; i++) lines = VERBS["agent-lessons"](root, { flags: {} }).lines;
  assert.equal(snap(), before);
  assert.match(lines[0], /engineering {2}applied {2}proof=unproven/);
  assert.ok(lines[0].includes(NEUTRAL));
});
