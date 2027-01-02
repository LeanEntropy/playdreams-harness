#!/usr/bin/env node
// controls-witness-godot — the GODOT producer for the engine-neutral controls witness (D10, Task
// 1.12). It answers the one question pressing Play cannot: did a REAL input reaching the game move a
// gameplay CONSEQUENCE. For each witness in the game's play-witness.json it launches the game through
// run-capture's verbatim flag forwarding with `--witness=<json>`, the Screenshot autoload injects the
// input as real input and prints the game's own state at the declared path before/after, and this
// module judges the delta with the shared `witnessVerdict`. The record it writes into
// feature-verify.json's `controlsWitness` section is what the route's completion row verifies.
//
// The Task 1.11 spike proved: injected key/click reach the InputMap off-screen (headless and
// windowed); a bad `expect.path` reads back null and Godot cannot tell it from a real null — so a
// null observed is an UNRESOLVED consequence here, never a pass.
//   node .playdreams/scripts/controls-witness-godot.mjs --run --record   # refuses a non-Godot engine (exit 2)
import "./lib/script-run.mjs";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  ProvenanceError,
  readFeatureId,
  stampFreshness,
  stampProvenance,
  writeVerifyRecord,
} from "./feature-verify-record.mjs";
import { gameDirRel, readConfig, resolveProjectEngine } from "./game-dir.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { timeLimits } from "./lib/time-limits.mjs";
import { repoRoot } from "./paths.mjs";
import { loadWitnesses, witnessRecord, witnessVerdict } from "./play-witness.mjs";
import { runCapture } from "./run-capture.mjs";
import { sourceRevision } from "./source-fingerprint.mjs";
import { EXIT } from "./verdict.mjs";

const ROOT = repoRoot(import.meta.url);

// Parse the autoload's two markers. `null` (never `{}`) when either is missing — an unfinished run
// (the game crashed or quit before printing `after`) is never a pass.
export function parseWitnessOutput(text) {
  const grab = (kind) => {
    const m = String(text ?? "").match(new RegExp(`\\[WITNESS\\]\\s+${kind}=(.+)`));
    if (!m) return undefined;
    try {
      return JSON.parse(m[1].trim());
    } catch {
      return undefined;
    }
  };
  const before = grab("before");
  const after = grab("after");
  if (before === undefined || after === undefined) return null;
  return { before, after };
}

// witnessVerdict PLUS the spike's null guard: a path that did not resolve reads back null, which the
// contract must treat as an unresolved consequence (`ok:false`), even for `eq` where `null === null`
// would otherwise pass. A real consequence has a concrete value; `false`/`0`/`""` are not null.
export function judgeWitness(witness, parsed) {
  const v = witnessVerdict({ before: parsed.before, after: parsed.after, expect: witness.expect });
  if (v.observed === null || v.observed === undefined)
    return { ok: false, observed: v.observed ?? null, unresolved: true };
  return { ok: v.ok === true, observed: v.observed };
}

// One launch per witness through `captureFn` (run-capture by default), reading the `[WITNESS]` lines
// from its stdout. A run that timed out / could not start / printed no markers makes the whole suite
// `unverifiable` — an honest "could not judge", never a silent pass.
export async function controlsWitnessGodot({
  projectDir,
  godotBin,
  scene,
  witnesses,
  captureFn = runCapture,
  timeoutMs = timeLimits().startMs,
}) {
  const results = [];
  let status = "ok";
  for (const w of witnesses) {
    const cap = await captureFn({
      godotBin,
      projectDir,
      scene,
      label: `witness-${w.id}`,
      extraArgs: [`--witness=${JSON.stringify(w)}`],
      timeoutMs,
    });
    if (["timeout", "godot_missing", "error"].includes(cap?.status)) {
      status = "unverifiable";
      results.push({ id: w.id, ok: false, observed: null, reason: cap.status });
      continue;
    }
    const parsed = parseWitnessOutput(cap?.stdout ?? "");
    if (!parsed) {
      status = "unverifiable";
      results.push({
        id: w.id,
        ok: false,
        observed: null,
        reason: "no [WITNESS] before/after in output",
      });
      continue;
    }
    const j = judgeWitness(w, parsed);
    results.push({
      id: w.id,
      ok: j.ok,
      observed: j.observed,
      before: parsed.before,
      after: parsed.after,
    });
  }
  return { status, results };
}

// The project's main scene, so the witness boots the REAL entry and waits for it to become playable.
function mainScene(projectDir) {
  const pg = join(projectDir, "project.godot");
  if (!existsSync(pg)) return null;
  const m = readFileSync(pg, "utf8").match(/run\/main_scene\s*=\s*"([^"]+)"/);
  return m ? m[1] : null;
}

export async function main(argv = process.argv.slice(2)) {
  const engine = resolveProjectEngine(ROOT);
  if (engine !== "godot") {
    console.error(
      `[X] controls-witness-godot: engine is ${engine ?? "(unresolved)"}, not godot — refusing`,
    );
    process.exit(EXIT.unverifiable);
  }
  const gameDir = gameDirRel(readConfig(ROOT));
  const projectDir = join(ROOT, gameDir);
  const w = loadWitnesses(projectDir);
  if (w.status !== "ok") {
    console.error(
      `[X] controls-witness-godot: no usable play-witness.json — ${w.errors?.join("; ") ?? w.status}`,
    );
    process.exit(EXIT.fail);
  }
  const godotBin = process.env.GODOT_BIN;
  if (!godotBin) {
    console.error("[X] controls-witness-godot: GODOT_BIN is not set");
    process.exit(EXIT.fail);
  }
  const sceneArg = argv.indexOf("--scene");
  const scene = sceneArg !== -1 ? argv[sceneArg + 1] : mainScene(projectDir);
  if (!scene) {
    console.error(
      "[X] controls-witness-godot: no scene — pass --scene res://... or set run/main_scene",
    );
    process.exit(EXIT.fail);
  }
  let before = null;
  try {
    before = sourceRevision({ root: ROOT, engine, gameDir });
  } catch {
    /* unresolvable revision -> stampProvenance later reads it as stale (fail-open) */
  }
  const { status, results } = await controlsWitnessGodot({
    projectDir,
    godotBin,
    scene,
    witnesses: w.doc.witnesses,
  });
  let record = witnessRecord({ results, engine: "godot", producer: "controls-witness-godot" });
  if (status === "unverifiable") record = { ...record, status: "unverifiable", ok: false };
  record = stampFreshness(record, { featureId: readFeatureId(ROOT) });
  try {
    record = stampProvenance(record, { root: ROOT, engine, gameDir, before });
  } catch (e) {
    if (e instanceof ProvenanceError) {
      console.error(`[X] controls-witness-godot: ${e.message}`);
      process.exit(EXIT.fail);
    }
    throw e;
  }
  if (argv.includes("--record")) writeVerifyRecord("controlsWitness", record, { root: ROOT });
  console.log(
    `[${record.ok ? "V" : "X"}] controlsWitness: ${status} — ${results.map((r) => `${r.id}:${r.ok ? "pass" : "fail"}`).join(", ")}`,
  );
  process.exit(record.ok ? EXIT.pass : EXIT.fail);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  loadEnvOrExit(process.cwd());
  await main();
}
