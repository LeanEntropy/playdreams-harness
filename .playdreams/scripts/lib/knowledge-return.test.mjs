// Wave R4 (reconcile on update and on apply) and R7 (tell the user once): every state of the table,
// idempotent, never throws; the automatic apply maps a lesson whose shared record already arrived.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readCandidates } from "../lesson-events.mjs";
import { LESSONS_DIR } from "../paths.mjs";
import { apply, put } from "./agent-lesson.fixtures.test.mjs";
import { agentLessonCounts } from "./agent-lesson-report.mjs";
import { MARKS } from "./agent-lesson-store.mjs";
import {
  EDITED,
  jenProject,
  lesson,
  patch,
  record,
  ship,
} from "./knowledge-return.fixtures.test.mjs";
import {
  knowledgeReturnLine,
  reconcileForInstall,
  reconcileShared,
  SHARED_MAP,
} from "./knowledge-return.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const EXPORTED = ".playdreams/var/knowledge/exported.jsonl";
const ID = "fk-jen-limited-palette-readable";
const map = (root) => JSON.parse(readFileSync(join(root, SHARED_MAP), "utf8"));
const refuse = (category) => (root, c) =>
  ship(root, [], [{ fingerprint: c.fingerprint, category }]);
const lineage = (c, over = {}) => record(c, { fromFingerprints: [c.fingerprint], ...over });

// One fixture per state: how the release (and the project) looks, and what reconcile records.
const CASES = [
  ["local-only", (root) => patch(root, { kb: { sendable: false } }), {}],
  ["pending-send", () => {}, {}],
  [
    "sent",
    (root, c) => put(root, EXPORTED, `${JSON.stringify({ fingerprint: c.fingerprint })}\n`),
    {},
  ],
  ["admitted", (root, c) => ship(root, [lineage(c)]), { recordId: ID }],
  ["admitted-edited", (root, c) => ship(root, [lineage(c, { claim: EDITED })]), { recordId: ID }],
  [
    "merged",
    (root, c) =>
      ship(root, [
        record(c, { claim: EDITED, fromFingerprints: ["0123456789abcdef", c.fingerprint] }),
      ]),
    { recordId: ID },
  ],
  [
    "superseded",
    (root, c) =>
      ship(root, [
        lineage(c, { status: "retired" }),
        record(c, { id: "fk-jen-palette-v2", claim: EDITED, status: "retired", supersedes: ID }),
        record(c, {
          id: "fk-jen-palette-v3",
          claim: `${EDITED} Check on a device.`,
          supersedes: "fk-jen-palette-v2",
        }),
      ]),
    { recordId: "fk-jen-palette-v3" },
  ],
  ["retired", (root, c) => ship(root, [lineage(c, { status: "retired" })]), { recordId: ID }],
  ["rejected", refuse("not-general"), { category: "not-general" }],
  ["rejected", refuse("already-covered"), { category: "already-covered" }],
  [
    "moved",
    (root, c) => {
      refuse("not-general")(root, c);
      put(root, MARKS, `${JSON.stringify({ mark: "moved", id: c.id })}\n`);
    },
    { category: "not-general" },
  ],
  ["withdrawn", refuse("wrong"), { category: "wrong" }],
  ["withdrawn", refuse("unsafe"), { category: "unsafe" }],
];

test("reconcile records every state of the table on the candidate and in the map", async () => {
  for (const [state, setup, extra] of CASES) {
    const root = await jenProject();
    setup(root, lesson(root));
    const report = reconcileShared(root);
    const c = lesson(root);
    const cat = extra.category ? { category: extra.category } : {};
    const want = { state, recordId: extra.recordId ?? null, ...cat };
    assert.deepEqual(map(root)[c.id], want, `${state} ${extra.category ?? ""}`);
    assert.equal(c.shared.state, state);
    assert.equal(report.states[state], 1, state);
  }
});

test("a rerun writes nothing: candidate and map byte-identical", async () => {
  const root = await jenProject();
  ship(root, [lineage(lesson(root))]);
  reconcileShared(root);
  const file = join(root, LESSONS_DIR, `${lesson(root).id}.json`);
  const snap = () => [readFileSync(file, "utf8"), readFileSync(join(root, SHARED_MAP), "utf8")];
  const before = snap();
  const again = reconcileShared(root);
  assert.deepEqual(snap(), before);
  assert.deepEqual(again.changed, {}, "no transition the second time");
});

test("corrupt inputs are skipped and counted, never thrown; no candidates -> no map", async () => {
  const root = await jenProject();
  writeFileSync(join(root, LESSONS_DIR, "L-20261026-bad.json"), "{torn");
  ship(root, [lineage(lesson(root))]);
  writeFileSync(join(root, ".playdreams/knowledge/jen/universal/all.jsonl"), "{edited\n");
  const r = reconcileShared(root);
  assert.equal(r.skipped, 2, "the torn candidate and the edited store file");
  assert.equal(lesson(root).shared.state, "pending-send");
  const empty = makeTempDir("pd-return-empty-");
  assert.deepEqual(reconcileShared(empty).states, {});
  assert.equal(existsSync(join(empty, SHARED_MAP)), false);
});

test("the install report carries counts per state and category, and the line once", async () => {
  const root = await jenProject();
  refuse("not-general")(root, lesson(root));
  const r = reconcileForInstall(root);
  assert.deepEqual([r.states, r.rejected], [{ rejected: 1 }, { "not-general": 1 }]);
  assert.equal(r.line, "[knowledge] 1 rejected as not general");
  assert.equal(reconcileForInstall(root).line, null, "said once: the next update is silent");
  const k = agentLessonCounts(root);
  assert.deepEqual([k.byShared, k.rejected], [{ rejected: 1 }, { "not-general": 1 }]);
});

test("the update line lists only non-zero counts", () => {
  const changed = { admitted: 1, "admitted-edited": 1, rejected: 1, withdrawn: 1 };
  assert.equal(
    knowledgeReturnLine({ changed, changedRejected: { "not-general": 1 } }),
    "[knowledge] 2 lesson(s) from this project are now in the harness KB; 1 rejected as not general; 1 withdrawn",
  );
  const only = { changed: { rejected: 2 }, changedRejected: { "not-general": 2 } };
  assert.equal(knowledgeReturnLine(only), "[knowledge] 2 rejected as not general");
  assert.equal(knowledgeReturnLine({ changed: {}, changedRejected: {} }), null);
});

test("staged across an update: the apply maps it at once, and it is never sent", async () => {
  for (const [state, over] of [
    ["admitted", {}],
    ["admitted-edited", { claim: EDITED }],
  ]) {
    const root = await jenProject({ applied: false });
    const c = lesson(root);
    ship(root, [lineage(c, over)]);
    const [r] = await apply(root);
    assert.deepEqual([r.result, r.shared, r.sent], ["applied", state, undefined]);
    assert.equal(map(root)[c.id].state, state);
    assert.equal(lesson(root).kb.sendable, false);
    assert.deepEqual(lesson(root).kb.reasons, ["decided by the owner"]);
    assert.deepEqual(await apply(root), [], "nothing left: no retry, no send");
    assert.equal(readCandidates(root).length, 1);
  }
});
