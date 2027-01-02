// conformance-run — Gate 1 of plan v2 §11 I4: drive a BUILD through the trace's golden scenarios,
// turn what it exposed into an observed run, and decide it with conformance-compare.mjs.
//
// Two sources, and the difference between them is the whole gate:
//   --artifact <aab> --serial <s>   the PACKAGED, signed build on a real device. binding:"artifact".
//                                   The probe prints its result to logcat (see probe-markers.mjs —
//                                   a release build is not debuggable, so no file can be pulled).
//   --project <dir>                 a headless replay of the SOURCE project. binding:"source".
//
// A source-bound run produces the same per-claim table and is genuinely useful while iterating, but
// it is NOT evidence about the artifact and this module refuses to let it satisfy the artifact-bound
// gate — the same discipline placeholder-verify.mjs applies to a source-bound asset manifest. A
// conformance pass on a different build is not evidence about this one.
//
// Exit: 0 pass · 1 fail · 2 unverifiable (missing device, wrong artifact, source-bound run).
import "./lib/script-run.mjs";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  bindingVerdict,
  buildObservations,
  gateConformance,
  observationFor,
  traceGate,
} from "./conformance-gate.mjs";
import { adbPathFor } from "./device-perf.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { runGodotImport } from "./lib/godot-import.mjs";
import { guardRunnerCli } from "./lib/runner-cli.mjs";
import { timeLimits } from "./lib/time-limits.mjs";
import { latestMarker } from "./probe-markers.mjs";
import { readContract } from "./release-contract.mjs";
import { recordConformanceGate, sha256File } from "./release-verify-record.mjs";
import { validateTrace } from "./trace-validate.mjs";
import { EXIT } from "./verdict.mjs";

export const PROBE_GD = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "godot",
  "conformance_probe.gd",
);
export const CONFORMANCE_MARKER = "conformance";
// The contract this file introduced now lives in `verdict.mjs` and is shared by every gate in the
// tree. Re-exported here so existing callers keep ONE import site.
// The pure adapter + gate live in conformance-gate.mjs (house 300-line limit); re-exported here so
// every existing caller keeps ONE import site.
export { bindingVerdict, buildObservations, EXIT, gateConformance, observationFor, traceGate };

// ── impure: the two sources ──────────────────────────────────────────────────

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...opts });
  return {
    code: r.status ?? 1,
    stdout: r.stdout || "",
    stderr: r.stderr || "",
    timedOut: r.error?.code === "ETIMEDOUT",
  };
}

// Source-bound: a headless Godot replay of the project. Honest about what it is — the returned run
// carries binding:"source" and the gate refuses it for the artifact question. The warmup is the shared
// lib/godot-import.mjs pass (own budget, completeness check): an incomplete import is unverifiable.
export async function runHeadlessReplay({
  project,
  godotBin = process.env.GODOT_BIN || "godot",
  scenarios = [],
  exec = run,
  importFn = runGodotImport,
  importTimeoutMs,
} = {}) {
  const outPath = path.join(project, "conformance-run.json");
  const imp = await importFn({ godotBin, projectDir: project, timeoutMs: importTimeoutMs });
  if (!imp.ok)
    return {
      ok: false,
      binding: "source",
      reason: `the headless import did not complete: ${imp.reason}`,
    };
  const r = exec(
    godotBin,
    [
      "--headless",
      "--path",
      project,
      "--script",
      PROBE_GD,
      `--out=${outPath}`,
      ...(scenarios.length ? [`--scenarios=${scenarios.join(",")}`] : []),
    ],
    { timeout: timeLimits().startMs },
  );
  if (!existsSync(outPath))
    return {
      ok: false,
      binding: "source",
      reason: `the headless probe ${r.timedOut ? "did not finish in time" : "wrote no result"} (${(r.stderr || r.stdout).trim().split(/\r?\n/).slice(-3).join(" | ")})`,
    };
  const raw = JSON.parse(readFileSync(outPath, "utf8"));
  return { ok: true, binding: "source", project, ...raw };
}

// Artifact-bound: read the probe's result out of the packaged build's logcat. The install + launch
// is local-launch-smoke.mjs's job; this reads what the running build printed.
// `runId` is the per-launch nonce local-launch-smoke passed into the launched activity. Requiring it
// is what stops a stale invocation, another process, or any log writer from having its payload
// stapled to the current artifact hash (2026-08-03 review, finding #3). HONEST SCOPE: the run id is
// unauthenticated — it detects STALE and ACCIDENTAL evidence, not a determined local forger, and a
// keyed MAC is impossible without a verifier-held secret inside the shipped build.
export function readDeviceRun({
  adb = "adb",
  serial,
  artifactHash,
  runId = null,
  pid = null,
  exec = run,
} = {}) {
  const A = (args) => exec(adb, serial ? ["-s", serial, ...args] : args);
  const args = ["logcat", "-b", "main", "-d", "-v", "raw"];
  if (pid) args.push(`--pid=${pid}`);
  const log = A(args).stdout ?? "";
  const found = latestMarker(log, CONFORMANCE_MARKER, { runId, requireRunId: true });
  if (!found.ok)
    return {
      ok: false,
      binding: "none",
      reason: `no conformance payload in logcat for run ${runId ?? "(none supplied)"} — ${found.reason}`,
    };
  return {
    ok: true,
    binding: "artifact",
    artifactHash,
    deviceSerial: serial,
    runId,
    ...found.payload,
  };
}

// ── CLI ──────────────────────────────────────────────────────────────────────
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  // help / unknown flag exit here, before env loading or any spawn (I195)
  const cli = guardRunnerCli(argv, {
    usage:
      "usage: conformance-run.mjs --reference <trace.json>\n" +
      "         --project <dir>                       source-bound headless replay\n" +
      "       | --artifact <aab> [--serial <s>] [--adb <p>] [--artifact-hash <h>] [--run-id <id>] [--pid <n>]\n" +
      "  --import-timeout-ms N: the --project warmup import's own budget (default 600 s)",
    importTimeout: true,
    values: ["reference", "project", "artifact", "artifact-hash", "adb", "serial", "run-id", "pid"],
  });
  loadEnvOrExit(process.cwd());
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const refPath = flag("reference");
  if (!refPath) {
    console.error(
      "usage: conformance-run.mjs --reference <trace.json>\n" +
        "         --project <dir>                       source-bound headless replay (never artifact evidence)\n" +
        "       | --artifact <aab> [--serial <s>]       artifact-bound, read from the packaged build on a device",
    );
    process.exit(2);
  }
  const reference = JSON.parse(readFileSync(refPath, "utf8"));
  const project = flag("project");
  const artifact = flag("artifact");
  // The digest the placeholder gate and the launch smoke bound to — computed from the artifact
  // itself, so "the same build" is a fact about bytes rather than a claim in a flag.
  const artifactHash = artifact
    ? sha256File(path.resolve(artifact))
    : (flag("artifact-hash") ?? null);
  const contract = readContract();
  const observed = project
    ? await runHeadlessReplay({
        project: path.resolve(project),
        importTimeoutMs: cli.importTimeoutMs ?? undefined,
      })
    : readDeviceRun({
        adb: flag("adb") ?? adbPathFor(),
        serial: flag("serial"),
        artifactHash,
        runId: flag("run-id"),
        pid: flag("pid"),
      });
  if (!observed.ok) {
    console.error(`[conformance-run] UNVERIFIABLE: ${observed.reason}`);
    if (artifactHash)
      try {
        recordConformanceGate({
          artifactHash,
          status: "unverifiable",
          binding: observed.binding ?? "none",
          reason: observed.reason,
        });
      } catch (e) {
        console.error(`[conformance-run] WARN: could not record: ${String(e?.message ?? e)}`);
      }
    process.exit(EXIT.unverifiable);
  }
  const built = buildObservations(reference, observed.scenarios ?? {});
  const runDoc = { ...observed, ...built };
  const verdict = gateConformance({
    reference,
    run: runDoc,
    expectedArtifactHash: artifactHash,
    // The trace is validated HERE, inside the runner, so no caller can grade against an unvalidated
    // trace by forgetting a separate step (2026-08-03 review, finding #7).
    validate: (t) => validateTrace(t, null),
    contract,
  });
  console.log(JSON.stringify({ ...verdict, run: runDoc }, null, 2));
  if (artifactHash)
    try {
      recordConformanceGate({
        artifactHash,
        ok: verdict.ok,
        status: verdict.status,
        binding: verdict.binding,
        coverage: verdict.compare?.coverage,
        counts: verdict.compare?.counts,
        blocking: verdict.compare?.blocking,
        // Everything the release policy needs to prove this verdict is about the approved contract.
        ...verdict.digests,
        scenariosObserved: runDoc.scenariosObserved,
        runId: runDoc.runId,
        reason: verdict.reason,
        deviceSerial: flag("serial"),
      });
    } catch (e) {
      console.error(`[conformance-run] WARN: could not record: ${String(e?.message ?? e)}`);
    }
  process.exit(EXIT[verdict.status] ?? 2);
}
