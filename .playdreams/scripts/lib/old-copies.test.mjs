// @policy-test
// An update keeps a script the project edited. The names those old copies import from modules that
// changed must stay, and what they call must still work.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadRoles } from "./roles.mjs";
import { DELIVERY_LIMIT, fitDelivery, rulesBlock } from "./subagent-delivery.mjs";

// Module -> names that v1.224.0 scripts import from it and that no current script uses.
const KEPT = {
  "../field-knowledge.mjs": ["KNOWLEDGE_OUTBOX", "nominationBannerLine", "pendingNominations"],
  "../knowledge-nominate.mjs": ["runCli"],
  "../lesson-offer.mjs": ["applyStaged"],
  "../lesson-promote.mjs": ["promote", "checkLessonNomination", "KNOWLEDGE_ROLES"],
  "../lesson-verbs-approve.mjs": ["promoteVerb"],
  "./agent-lesson-outbound.mjs": ["checkSendable", "nominateCandidate"],
  "./knowledge-provenance.mjs": ["provenanceSet"],
  "./knowledge-return.mjs": ["reconcileForInstall"],
  "./knowledge-sweep.mjs": ["sweepKnowledge"],
  "./lesson-flags.mjs": ["flagsOf", "storeDuplicate"],
  "./research-finding-stage.mjs": ["stageFindings"],
  "./telemetry-knowledge.mjs": ["ackKnowledge", "knowledgeEntries"],
  "./telemetry-streams.mjs": ["prepareStreams"],
  "../design-log-lanes.mjs": ["LESSON_LANE", "mergeInto", "retractLaneEntry"],
  "../lesson-rollback.mjs": ["underLogLock"],
  "../lesson-routes.mjs": ["LOG_PREAMBLE", "renderLogEntry"],
  "../memory-replay.mjs": ["projectAgentMemory", "LOG_TAIL_BUDGET"],
  "./correction-nudge.mjs": ["lessonAdvice"],
  "./knowledge-outbox.mjs": ["appendUpgrade", "nominate"],
  "./lesson-silence.mjs": ["silenceLines", "WINDOW_MS"],
  "./subagent-delivery.mjs": ["rulesBlock"],
};

test("every name an old copy imports is still there", async () => {
  for (const [file, names] of Object.entries(KEPT)) {
    const m = await import(file);
    for (const n of names) assert.notEqual(m[n], undefined, `${file} ${n}`);
  }
});

test("the stand-ins of the removed lesson sending do nothing", async () => {
  const z = await import("./sharing-frozen.mjs");
  assert.equal(z.LESSONS_SHARING_ENABLED, false);
  assert.throws(() => z.nominate(".", {}), /no lesson is sent/);
  assert.deepEqual(z.knowledgeEntries("."), { entries: [], withheld: [] });
  assert.deepEqual(await z.applyStaged("."), []);
  assert.deepEqual(await z.ackKnowledge("."), { advance: null, acked: 0 });
  const code = readFileSync(new URL("./sharing-frozen.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(code, /^import|import\(|fetch\(/m, "it reaches no file and no network");
});

test("an old lesson-apply.mjs cannot write into a log", async () => {
  const { underLogLock } = await import("../lesson-rollback.mjs");
  assert.throws(() => underLogLock({ kind: "md-log" }, "x", () => assert.fail("ran")), /log/);
  assert.equal(
    underLogLock({ kind: "insights-queue" }, "x", () => 1),
    1,
  );
});

test("the old start hook still delivers memory; a failing memory never costs the brief", () => {
  assert.equal(rulesBlock(".", "jen"), "", "no rules here");
  const old = fitDelivery({ instructions: "BRIEF", memory: "BLOCK", rules: "", agent: "jen" });
  assert.deepEqual([old.text, old.memoryDelivered], ["BRIEF\n\nBLOCK", true]);
  const long = fitDelivery({
    instructions: "B".repeat(DELIVERY_LIMIT - 200),
    memory: "M".repeat(4000),
  });
  assert.equal(long.memoryDelivered, false);
  assert.ok(long.text.startsWith("BBB") && long.text.length <= DELIVERY_LIMIT);
  assert.equal(fitDelivery({ instructions: "BRIEF", memory: "" }).memoryDelivered, false);
  const memoryFor = () => {
    throw new Error("broken memory");
  };
  const d = fitDelivery({ instructions: "BRIEF", memoryFor, rules: "RULES", agent: "jen" });
  assert.deepEqual([d.text, d.memory], ["BRIEF\n\nRULES", null]);
});

test("every role with a log has a memory, whatever roles-derive.mjs the project kept", async () => {
  const { MEMORY_ROLES } = await import("./agent-memory.mjs");
  const logs = Object.entries(loadRoles().roles).filter(([, r]) => r.log);
  assert.deepEqual(
    Object.keys(MEMORY_ROLES),
    logs.map(([id]) => id),
  );
});
