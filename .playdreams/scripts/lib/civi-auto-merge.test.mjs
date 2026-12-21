// Civi's automatic design-log merge: SubagentStop merges only for Civi; the start hook point
// (ownership.mjs --set-track/--claim-track civi) and the SubagentStop wiring are pinned to source.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { appendLaneEntry, pendingEntries } from "../design-log-lanes.mjs";
import { DESIGN_LOG } from "../paths.mjs";
import { mergeOnCiviStop, stoppingAgentType } from "./civi-auto-merge.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

// A stopping subagent's payload whose runtime sidecar names `agentType`.
function stopPayload(dir, agentType) {
  const sub = join(dir, "session", "subagents");
  mkdirSync(sub, { recursive: true });
  writeFileSync(join(sub, "agent-abc123.meta.json"), JSON.stringify({ agentType }));
  return { agent_id: "abc123", transcript_path: join(dir, "session.jsonl") };
}

test("a stopping Civi merges the lanes; any other agent leaves them pending", () => {
  const root = makeTempDir("pd-civi-merge-");
  appendLaneEntry("lane-a", { title: "Decision", body: "from a lane" }, { root });
  assert.equal(mergeOnCiviStop(stopPayload(root, "jen"), { root }), null);
  assert.equal(pendingEntries(root).length, 1);
  assert.equal(stoppingAgentType(stopPayload(root, "Civi")), "civi");
  assert.match(mergeOnCiviStop(stopPayload(root, "civi"), { root }), /merged 1 lane entry/);
  assert.match(readFileSync(join(root, DESIGN_LOG), "utf8"), /## 1\. Decision/);
  assert.equal(mergeOnCiviStop({ agent_type: "civi" }, { root }), null, "nothing left: quiet");
});

test("the start and stop hook points are wired to the merge", () => {
  const own = readFileSync(join(HERE, "..", "ownership.mjs"), "utf8");
  assert.match(
    own,
    /--claim-track"\) && val === "civi"\)\s*\n\s*import\("\.\/lib\/civi-auto-merge\.mjs"\)/,
  );
  assert.match(own, /m\.mergeOnCiviStart\(\)/);
  const grant = readFileSync(join(HERE, "..", "..", "hooks", "ownership-grant.mjs"), "utf8");
  assert.match(grant, /runStopDuties\(payload, \{ root: grantRoot\(\),/);
  const duties = readFileSync(join(HERE, "..", "..", "hooks", "lib", "stop-duties.mjs"), "utf8");
  assert.match(duties, /mergeOnCiviStop\(payload, \{ root \}\)/);
});
