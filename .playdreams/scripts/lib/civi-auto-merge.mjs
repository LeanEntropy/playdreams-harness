// CIVI'S AUTOMATIC DESIGN-LOG MERGE at the two hook points that already run a process when Civi
// starts or wraps up — no new process, no new hook:
//   - start: `ownership.mjs --set-track civi` (adopting /civi) and `--claim-track civi` (a dispatched
//     Civi asserting its track) — ownership.mjs calls autoMerge() in that same CLI process;
//   - wrap-up: SubagentStop (hooks/ownership-grant.mjs, one process per subagent end already) calls
//     mergeOnCiviStop(), which merges only when the stopping subagent IS Civi.
// Both are never-throw: a lane merge must not fail a hook. design-log-lanes.mjs holds the merge.
import { autoMerge } from "../design-log-lanes.mjs";
import { subagentMeta } from "./agent-lesson-hooks.mjs";

/** The stopping subagent's type: the runtime sidecar first, the payload's agent_type second. */
export function stoppingAgentType(payload, fsLike) {
  const meta = subagentMeta(payload, fsLike) ?? {};
  return String(
    meta.customAgentType ?? meta.spawnedAgentType ?? meta.agentType ?? payload?.agent_type ?? "",
  ).toLowerCase();
}

/** Civi start (ownership.mjs --set-track/--claim-track civi): merge, print the line if any. */
export function mergeOnCiviStart(root) {
  const line = autoMerge(root);
  if (line) console.log(line);
  return line;
}

/** SubagentStop: merge every lane into the design log when the subagent that stopped is Civi. */
export function mergeOnCiviStop(payload, { root, fsLike } = {}) {
  try {
    return stoppingAgentType(payload, fsLike) === "civi" ? autoMerge(root) : null;
  } catch {
    return null;
  }
}
