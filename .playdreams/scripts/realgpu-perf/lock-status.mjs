import "../lib/script-run.mjs";
// Read-only diagnosis of the machine-wide GPU lock: who holds it, how old the heartbeat is, the
// queue, and what to do. Never removes the lock and never kills a process.
//   node .playdreams/scripts/realgpu-perf/lock-status.mjs [--lock <path>]
// Exit (verdict.mjs): 0 free, 1 held (or stale with a dead holder), 2 a live holder with a stale
// heartbeat (hung or a reused pid: a human decides, nothing is taken over).
import { fileURLToPath } from "node:url";
import { report, unverifiable, verdict } from "../verdict.mjs";
import { diagnoseLock } from "./lib/lock.mjs";

const TOOL = "realgpu-lock";

/** Pure: the verdict for a lock diagnosis. */
export function lockVerdict(d) {
  const one = { checked: 1, of: 1, unit: "GPU lock(s)" };
  if (d.state === "free") return verdict({ status: "pass", ...one, detail: "free" });
  if (d.state === "stale-alive")
    return unverifiable("a live holder with a stale heartbeat: diagnose it, never kill it", one);
  return verdict({ status: "fail", ...one, reason: `lock ${d.state}` });
}

function main(argv) {
  const i = argv.indexOf("--lock");
  const d = diagnoseLock(i >= 0 ? argv[i + 1] : undefined);
  console.log(JSON.stringify(d, null, 2));
  return report(TOOL, lockVerdict(d));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1])
  process.exitCode = main(process.argv.slice(2));
