#!/usr/bin/env node
// footage-rules-run — derive candidate game rules from a reference clip.
//
//   node .playdreams/scripts/footage-rules-run.mjs --video <path> [--out <json>] [--retrace]
//
// Two stages, both cached: the state trace (ffmpeg + per-frame measurement, the slow
// part) and the inference over it (instant, so the rule battery can be re-run without
// touching the video). RAW VIDEO NEVER REACHES AN AGENT CONTEXT — this prints
// verdicts and counts.
//
// It reports three outcomes and keeps them apart: SUPPORTED, CONTRADICTED, and
// UNDECIDABLE-with-a-reason. The last one is the point. A clip that never shows a
// situation cannot settle a rule about it, and saying so is the correct output.
import "./lib/script-run.mjs";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { inferRules } from "./footage-rule-battery.mjs";
import { DEFAULT_TRACE_OUT, traceState } from "./footage-trace.mjs";
import { REFERENCE_DIR } from "./paths.mjs";

export const RULES_OUT = `${REFERENCE_DIR}/inferred-rules.json`;
const LAYOUT = `${REFERENCE_DIR}/reference-layout.json`;
const WORK = `${REFERENCE_DIR}/state-work`;

export function parseArgs(argv) {
  const out = { trace: DEFAULT_TRACE_OUT, out: RULES_OUT, work: WORK, layout: LAYOUT };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--retrace") out.retrace = true;
    else if (a.startsWith("--")) {
      const key = a.slice(2);
      const val = argv[++i];
      if (val === undefined) throw new Error(`--${key} needs a value`);
      out[key] = val;
    } else throw new Error(`unexpected argument: ${a}`);
  }
  return out;
}

export function formatReport(result) {
  const lines = [];
  const c = result.calibration;
  lines.push(
    `calibration: ${c.settledStates} settled states, ${c.transitions} transitions over ${c.episodes} episodes; likeness threshold ${c.likenessThreshold} (separation ${c.likenessSeparation})`,
  );
  for (const r of result.rules) {
    lines.push(`\n[${r.verdict.toUpperCase()}] ${r.statement}`);
    lines.push(
      `  confirming ${r.confirm}, contradicting ${r.contradict}${r.confidence !== undefined ? `, confidence ${r.confidence}` : ""}`,
    );
    if (r.reason) lines.push(`  reason: ${r.reason}`);
  }
  const beat = result.cadence.filter((x) => x.verdict !== "no steady beat");
  lines.push(
    `\ntime-driven elements: ${beat.length ? beat.map((b) => `${b.id} every ${b.meanIntervalS}s`).join(", ") : "none found"}`,
  );
  return lines.join("\n");
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  let trace = null;
  if (!args.retrace && existsSync(args.trace)) trace = JSON.parse(readFileSync(args.trace, "utf8"));
  if (!trace) {
    if (!args.video) {
      console.error("no cached trace; pass --video <path> to build one");
      return 1;
    }
    if (!existsSync(args.layout)) {
      console.error(`reference layout not found: ${args.layout}`);
      return 1;
    }
    const layout = JSON.parse(readFileSync(args.layout, "utf8"));
    trace = await traceState({
      video: args.video,
      layout,
      workDir: args.work,
      out: args.trace,
    });
    if (!trace.ok) {
      console.error(`trace failed: ${trace.reason}`);
      return 1;
    }
  }
  const result = inferRules(trace);
  if (!result.ok) {
    console.error(`inference failed: ${result.reason}`);
    return 1;
  }
  writeFileSync(args.out, JSON.stringify(result, null, 2));
  console.log(formatReport(result));
  console.log(`\nwrote ${args.out}`);
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`.replace(/\\/g, "/"))
  main().then((code) => process.exit(code));
