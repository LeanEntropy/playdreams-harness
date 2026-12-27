// run-fidelity — play the game and decide its DECLARED behavioural invariants.
//
//   node run-fidelity.mjs <projectDir> [--engine godot] [--declaration <path>] [--out <path>]
//
// WHAT THIS IS FOR, AND WHAT IT IS NOT. The runtime gates in this tree prove the game RUNS:
// `run-smoke.mjs` (Godot boot-smoke) scans for runtime errors and a progression line,
// `unity-playmode-smoke` reads the console, `run-web-smoke.mjs` asserts a console-clean boot. A
// game can clear all of them and still play wrong — in the R&D run this came from, a flat board, a
// lobbing shot, z-fighting and a badly-lit stack all passed every gate and were found by a human.
//
// This gate STANDS BESIDE those three rather than extending one, for two reasons that are not
// stylistic:
//
//   * Their zero state and this one's are opposite colours. "No runtime errors" is a legitimate
//     PASS over a project that declares nothing; "no invariants asserted" is UNVERIFIABLE by the
//     shared contract. Folding the two into one gate forces one of them into the wrong colour —
//     either boot-smoke starts reporting unverifiable on every project without a declaration, or
//     the invariant half learns to pass on an empty set, which is the whole defect family.
//   * It DEPENDS on them anyway. A play-through that logged a runtime error is not evidence about
//     behaviour, so this runner reuses boot-smoke's own error scan and refuses to interpret
//     measurements from a run that errored. Sequence, not merge.
//
// HONEST CEILING — READ IT BEFORE QUOTING THIS FILE. Of the four defects above, this machinery
// catches ONE outright (the lobbing shot), and only because somebody declared "the shot flies
// direct" as an invariant — which, in the real incident, happened AFTER a human found the bug. The
// depth defect is catchable only in combination with a measurement ledger holding a real expected
// depth. Z-fighting is NOT catchable here at all (a scalar play-through sees no flicker, and a
// still frame at the wrong instant is clean) — the cheap remedy for that one is the separate static
// `camera-depth-lint.mjs`. The shading defect is not catchable either: the failing quantity had
// never been extracted, so nothing existed to compare against. This makes an invariant DECLARABLE
// AND ENFORCED. It does not invent the invariant.
//
// ENGINE COVERAGE. The declaration, the `[FIDELITY]` line protocol, the evaluator and the verdict
// are engine-agnostic. The LAUNCHER is not, and only Godot is implemented here. Unity and web
// declarations are accepted, validated, and then reported `unverifiable` naming the missing
// launcher — never skipped, and never passed.

import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path, { dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  FIDELITY_LINE_EXAMPLE,
  parseMeasurements,
  probeSpecFor,
  validateDeclaration,
} from "./fidelity-contract.mjs";
import { evaluate, fidelityVerdict, UNIT } from "./fidelity-evaluate.mjs";
import { spawn } from "./lib/env-child.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { DEFAULT_IMPORT_TIMEOUT_MS, importFailure, runGodotImport } from "./lib/godot-import.mjs";
import { guardRunnerCli } from "./lib/runner-cli.mjs";
import { timeLimits } from "./lib/time-limits.mjs";
import { FIDELITY_INVARIANTS, FIDELITY_RESULT } from "./paths.mjs";
import { scanForErrors } from "./run-smoke.mjs";
import { absent, report, unverifiable, verdict } from "./verdict.mjs";

export const DEFAULT_TIMEOUT_MS = 3 * timeLimits().startMs; // it plays the game, not only starts it
// Engines whose declaration shape is defined but whose launcher is not written yet. Named
// explicitly so a Unity project gets a reason, not silence.
export const CONTRACT_ONLY_ENGINES = Object.freeze({
  unity:
    "the Unity launcher is not implemented — a PlayMode probe emitting the same [FIDELITY] lines to the Editor log would satisfy this runner unchanged",
  web: "the web launcher is not implemented — a Playwright probe forwarding the same [FIDELITY] lines from console.log would satisfy this runner unchanged",
});

// Pure: the Godot argv for a probe spec. A `scene` runs the project's scene; a `script` runs a
// SceneTree script. Exactly one is required — a spec naming both is ambiguous and is refused.
export function godotProbeArgs(projectDir, spec) {
  const args = ["--headless", "--path", projectDir];
  if (spec.scene) args.push(spec.scene);
  else args.push("--script", spec.script);
  for (const a of spec.args ?? []) args.push(String(a));
  return args;
}

// Pure: is a probe spec usable? Returns an error string or null.
export function probeSpecError(spec) {
  if (!spec) return null;
  const has = ["scene", "script"].filter((k) => typeof spec[k] === "string" && spec[k].trim());
  if (has.length === 0) return "the probe spec names neither `scene` nor `script`";
  if (has.length === 2) return "the probe spec names both `scene` and `script` — name exactly one";
  if (spec.args != null && !Array.isArray(spec.args))
    return "the probe spec's `args` must be an array";
  return null;
}

// Run the Godot probe. Resolves { status, ok, output }.
// status: "ran" | "timeout" | "godot_missing" | "import_unverifiable". The --import warmup is the
// shared lib/godot-import.mjs pass: its own budget, and an incomplete import stops the run.
export function runGodotProbe({
  godotBin,
  projectDir,
  spec,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  importTimeoutMs = DEFAULT_IMPORT_TIMEOUT_MS,
  spawnFn = spawn,
}) {
  return new Promise((resolve) => {
    runGodotImport({ godotBin, projectDir, spawnFn, timeoutMs: importTimeoutMs }).then((imp) => {
      if (!imp.ok) {
        resolve({ ...importFailure(imp), output: "", error: imp.reason });
        return;
      }
      let child;
      try {
        child = spawnFn(godotBin, godotProbeArgs(projectDir, spec));
      } catch (e) {
        resolve({ status: "godot_missing", ok: false, output: "", error: String(e) });
        return;
      }
      let out = "";
      let settled = false;
      const done = (r) => {
        if (settled) return;
        settled = true;
        clearTimeout(t);
        try {
          child.kill();
        } catch {
          /* already gone */
        }
        resolve(r);
      };
      const t = setTimeout(() => done({ status: "timeout", ok: false, output: out }), timeoutMs);
      child.on("error", (e) =>
        done({ status: "godot_missing", ok: false, output: "", error: String(e) }),
      );
      child.stdout?.on("data", (d) => {
        out += d.toString();
      });
      child.stderr?.on("data", (d) => {
        out += d.toString();
      });
      child.on("close", (code) => done({ status: "ran", ok: true, exitCode: code, output: out }));
    });
  });
}

// Pure: turn a probe run + a validated declaration into the run record and its verdict. Separated
// from the spawning so the whole decision surface is testable without an engine on the box.
export function decideRun({ run, invariants }) {
  if (!run.ok) {
    // No engine, or an import that never completed: the probe never ran over a playable project.
    // A time limit says nothing about the game either.
    const noToolchain = ["godot_missing", "import_unverifiable", "timeout"].includes(run.status);
    return {
      evaluation: null,
      verdict: noToolchain
        ? unverifiable(
            `the fidelity probe could not run: ${run.status} — ${run.note ?? (run.status === "timeout" ? "it did not finish in time" : "no engine binary on this box")}, so no invariant was asserted`,
            { of: invariants.length, unit: UNIT },
          )
        : verdict({
            status: "fail",
            checked: 0,
            of: invariants.length,
            unit: UNIT,
            reason: `the fidelity probe failed: ${run.status}`,
          }),
    };
  }
  // A play-through that logged a runtime error is not evidence about behaviour. This is boot-smoke's
  // own scan, imported rather than re-implemented, so the two gates can never disagree about what a
  // runtime error looks like.
  const errors = scanForErrors(run.output);
  if (errors.length) {
    return {
      evaluation: null,
      errors,
      verdict: verdict({
        status: "fail",
        checked: 0,
        of: invariants.length,
        unit: UNIT,
        reason: `the play-through logged ${errors.length} runtime error(s), so its measurements are not evidence: ${errors[0]}`,
      }),
    };
  }
  const measurements = parseMeasurements(run.output);
  const evaluation = evaluate(invariants, measurements);
  return { evaluation, errors: [], verdict: fidelityVerdict(evaluation) };
}

// ── CLI ──────────────────────────────────────────────────────────────────────

export function parseArgs(argv) {
  const out = { projectDir: null, engine: null, declaration: null, outPath: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--engine") out.engine = argv[++i];
    else if (a === "--declaration") out.declaration = argv[++i];
    else if (a === "--out") out.outPath = argv[++i];
    else if (a === "--import-timeout-ms")
      i++; // read by the runner-cli guard
    else if (!a.startsWith("--") && out.projectDir == null) out.projectDir = a;
  }
  return out;
}

function readEngine(projectDir) {
  try {
    const cfg = JSON.parse(
      readFileSync(path.join(projectDir, ".playdreams", "config.json"), "utf8"),
    );
    return typeof cfg.engine === "string" ? cfg.engine : null;
  } catch {
    return null;
  }
}

const FIDELITY_USAGE =
  "usage: run-fidelity.mjs <projectDir> [--engine <e>] [--declaration <p>] [--out <p>] [--import-timeout-ms N]";

function main() {
  // help / unknown flag exit here, before env loading or any spawn (I195)
  const cli = guardRunnerCli(process.argv.slice(2), {
    usage: FIDELITY_USAGE,
    values: ["engine", "declaration", "out"],
    importTimeout: true,
  });
  const args = parseArgs(process.argv.slice(2));
  if (!args.projectDir) {
    console.error(FIDELITY_USAGE);
    process.exit(1);
    return;
  }
  const projectDir = path.resolve(args.projectDir);
  const declPath = args.declaration
    ? path.resolve(args.declaration)
    : path.join(projectDir, FIDELITY_INVARIANTS);
  const finish = (v, record = {}) => {
    const outPath = args.outPath
      ? path.resolve(args.outPath)
      : path.join(projectDir, FIDELITY_RESULT);
    try {
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, `${JSON.stringify({ verdict: v, ...record }, null, 2)}\n`);
    } catch {
      /* the verdict is the deliverable; a scratch write failing must not change it */
    }
    process.exit(report("run-fidelity", v));
  };

  if (!existsSync(declPath)) {
    // An EXPLICIT --declaration that is not there is the caller's error (absent, 3). An absent
    // DEFAULT declaration is the ordinary state of a project that has declared no invariants yet,
    // and that is unverifiable (2) — never a pass, and never a hard error either.
    finish(
      args.declaration
        ? absent(`the declaration named on the command line does not exist: ${declPath}`, {
            of: null,
            unit: UNIT,
          })
        : unverifiable(
            `no behavioural invariants are declared (${FIDELITY_INVARIANTS} is absent) — nothing about how this game PLAYS is asserted by any gate`,
            { of: 0, unit: UNIT },
          ),
    );
    return;
  }
  let decl;
  try {
    decl = JSON.parse(readFileSync(declPath, "utf8"));
  } catch (e) {
    finish(
      verdict({
        status: "fail",
        checked: 0,
        of: null,
        unit: UNIT,
        reason: `the declaration is not valid JSON: ${e.message}`,
      }),
    );
    return;
  }
  const validation = validateDeclaration(decl);
  if (!validation.ok) {
    finish(
      verdict({
        status: "fail",
        checked: 0,
        of: null,
        unit: UNIT,
        reason: `the declaration is invalid (${validation.errors.length} error(s)): ${validation.errors.join("; ")}`,
      }),
    );
    return;
  }
  const invariants = validation.invariants;
  const engine = args.engine || readEngine(projectDir) || "godot";
  if (engine !== "godot") {
    const why = CONTRACT_ONLY_ENGINES[engine] || `unknown engine ${JSON.stringify(engine)}`;
    finish(
      unverifiable(
        `${invariants.length} invariant(s) are declared but none could be asserted: ${why}. The probe must emit \`${FIDELITY_LINE_EXAMPLE}\`.`,
        { of: invariants.length, unit: UNIT },
      ),
    );
    return;
  }
  const spec = probeSpecFor(decl, engine);
  const specErr = spec
    ? probeSpecError(spec)
    : `the declaration has no \`probe.${engine}\` block naming the scene or script that plays the game`;
  if (specErr) {
    finish(
      unverifiable(
        `${invariants.length} invariant(s) are declared but no probe can be launched: ${specErr}`,
        { of: invariants.length, unit: UNIT },
      ),
    );
    return;
  }
  loadEnvOrExit(path.resolve(dirname(fileURLToPath(import.meta.url)), "..", ".."));
  runGodotProbe({
    godotBin: process.env.GODOT_BIN || "godot",
    projectDir,
    spec,
    timeoutMs: Number(spec.timeoutMs) > 0 ? Number(spec.timeoutMs) : DEFAULT_TIMEOUT_MS,
    importTimeoutMs: cli.importTimeoutMs ?? undefined,
  }).then((run) => {
    const d = decideRun({ run, invariants });
    finish(d.verdict, {
      engine,
      declaration: declPath,
      probeStatus: run.status,
      runtimeErrors: d.errors ?? [],
      evaluation: d.evaluation,
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
