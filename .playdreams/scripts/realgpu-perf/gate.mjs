import "../lib/script-run.mjs";
// Re-evaluate a real-GPU perf session (all attempts, incomplete ones included) and write gate.json.
//   node .playdreams/scripts/realgpu-perf/gate.mjs --config <abs perf-gate.config.json> --tier <name> --session <label>
// Exit (verdict.mjs): 0 PASS, 1 FAIL, 2 PENDING (unverifiable), 3 INVALID (absent: no valid attempt).
// Guide: .playdreams/engines/web/agent-extensions/_realgpu-perf.md
import fs from "node:fs";
import path from "node:path";
import { isEntrypoint } from "../entrypoint.mjs";
import { absent, report } from "../verdict.mjs";
import { loadConfig, tierBudgets } from "./lib/config.mjs";
import { evaluateSession, formatGate, gateVerdict } from "./lib/gate.mjs";
import { readAttempts } from "./lib/manifest.mjs";

const TOOL = "realgpu-gate";
// The CLI runs only as the process entry: an import (the post-update smoke-import gate) runs nothing.
async function main() {
  const A = Object.fromEntries(
    process.argv.slice(2).reduce((acc, a, i, arr) => {
      if (a.startsWith("--"))
        acc.push([a.slice(2), arr[i + 1] && !arr[i + 1].startsWith("--") ? arr[i + 1] : true]);
      return acc;
    }, []),
  );
  if (!A.config || !A.tier || !A.session)
    process.exit(
      report(
        TOOL,
        absent("usage: gate.mjs --config <perf-gate.config.json> --tier <name> --session <label>"),
      ),
    );
  const cfg = loadConfig(A.config);
  const sessionDir = path.join(cfg.outDir, A.session);
  const { attempts, malformed } = readAttempts(sessionDir);
  const results = new Map();
  for (const a of attempts)
    if (a.result)
      try {
        results.set(a.id, JSON.parse(fs.readFileSync(path.join(sessionDir, a.result), "utf8")));
      } catch {}
  const gate = evaluateSession({
    attempts,
    results,
    tier: A.tier,
    requiredViews: cfg.views.map((v) => v.id),
    phases: cfg.phases,
    thresholds: cfg.thresholds,
    budgetsFor: (phase) => tierBudgets(cfg, A.tier, phase),
  });
  if (malformed) gate.pending.push(`manifest-malformed-lines:${malformed}`);
  fs.writeFileSync(path.join(sessionDir, "gate.json"), JSON.stringify(gate, null, 2));
  console.log(formatGate(gate));
  process.exitCode = report(TOOL, gateVerdict(gate));
}

if (isEntrypoint(import.meta.url)) await main();
