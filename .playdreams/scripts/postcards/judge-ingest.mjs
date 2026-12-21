import "../lib/script-run.mjs";
// Unblind judge scores and report per set (fixed vs held-out): median, min, worst N, calibration, gate.
//   node judge-ingest.mjs --config postcard.config.json --run <label> --judge-id <who> [--self] [--scores file]
// --self marks the builder's own scores: reported for information, never a gate result.
import fs from "node:fs";
import path from "node:path";
import { isEntrypoint } from "../entrypoint.mjs";
import { loadConfig } from "./lib/capture.mjs";
import { ingestScores } from "./lib/record.mjs";

// The CLI runs only as the process entry: an import (the post-update smoke-import gate) runs nothing.
async function main() {
  const A = {};
  for (let i = 2; i < process.argv.length; i++) {
    const a = process.argv[i];
    if (a.startsWith("--"))
      A[a.slice(2)] =
        process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[++i] : true;
  }
  if (!A.config || !A.run || !A["judge-id"]) {
    console.error(
      "usage: node judge-ingest.mjs --config postcard.config.json --run <label> --judge-id <who> [--self] [--scores file]",
    );
    process.exit(2);
  }
  const cfg = loadConfig(A.config);
  const runDir = path.join(cfg.outDir, A.run);
  const keyDoc = JSON.parse(fs.readFileSync(path.join(runDir, "judge-key.json"), "utf8"));
  const scores = JSON.parse(
    fs.readFileSync(A.scores ?? path.join(runDir, "judge-pack", "scores.json"), "utf8"),
  );
  const flagsFile = path.join(runDir, "flags.json");
  const flags = fs.existsSync(flagsFile) ? JSON.parse(fs.readFileSync(flagsFile, "utf8")) : {};
  const res = ingestScores({
    scores,
    key: keyDoc.key,
    gate: cfg.gate,
    judge: { id: A["judge-id"], kind: A.self ? "self" : keyDoc.judge, consent: keyDoc.consent },
    flags,
  });
  fs.writeFileSync(path.join(runDir, "scores.json"), JSON.stringify(res, null, 2));
  const L = [
    `# Postcard scores (${A.run})`,
    "",
    `judge: ${A["judge-id"]} (${res.judge.kind}); calibrated: ${res.calibrated ?? "no anchors"}`,
    "",
  ];
  for (const [s, v] of Object.entries(res.sets))
    L.push(
      `- **${s}**: n ${v.n}, median ${v.median}, min ${v.min}, mean ${v.mean}${v.below != null ? `, below cutoff ${v.below}` : ""} -> ${res.verdicts[s]}`,
    );
  L.push("", `## Worst ${res.worst.length} (fix these first next session)`, "");
  for (const w of res.worst)
    L.push(
      `- ${w.id} (${w.set}, ${w.stratum}): ${w.score} - ${w.notes}${w.flags?.flagged ? ` [auto flags: ${w.flags.reasons.join(", ")}]` : ""}`,
    );
  const auto = res.frames.filter((f) => f.flags?.flagged);
  if (auto.length)
    L.push(
      "",
      "## Auto-flagged frames",
      "",
      ...auto.map((f) => `- ${f.id}: ${f.flags.reasons.join(", ")} (judge ${f.score})`),
    );
  if (res.notes.length) L.push("", "## Notes", "", ...res.notes.map((n) => `- ${n}`));
  fs.writeFileSync(path.join(runDir, "report.md"), L.join("\n"));
  console.log(L.join("\n"));
}

if (isEntrypoint(import.meta.url)) await main();
