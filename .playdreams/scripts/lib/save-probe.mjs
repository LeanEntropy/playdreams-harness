// save-probe — the measured `savePersistedWithinRun` (lib/isolation-validation.mjs). Field feedback:
// saves existed on disk but did not reconstruct on reload, and "file exists" was read as persisted.
// So nothing here looks at files. Two SEPARATE Godot processes share ONE isolated user:// root:
//   A (phase=save): boot, digest the state (fresh), mutate (optional), digest the state to save, save.
//   B (phase=load): boot, load through the game's reader, digest the reconstructed state.
// The game declares the hooks in .playdreams/config.json:
//   "persistence": { "saveProbe": { "target": "/root/SaveManager" | "res://tests/save_hooks.gd",
//     "snapshot": "<method -> plain data>", "save": "<method>", "load": "<method>",
//     "mutate": "<optional method: put the state somewhere a fresh boot is not>" } }
// Verdict (never true without two clean, current-run digests that match):
//   true  — B's digest equals A's saved digest, and A's saved digest differs from a fresh boot's
//   false — B ran cleanly and reconstructed a DIFFERENT state
//   null  — no hooks declared, a step could not run, a runtime error, another run's (stale) digest
//           file, or a saved state indistinguishable from a fresh boot (a lost save would match).
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_IMPORT_TIMEOUT_MS, importFailure, runGodotImport } from "./godot-import.mjs";
import { withIsolatedUser } from "./isolated-user-dir.mjs";
import { newRunId } from "./perf-screen.mjs";
import { spawnSmokeChild, superviseChild } from "./smoke-child.mjs";
import { timeLimits } from "./time-limits.mjs";

export const SAVE_PROBE_GD = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "godot",
  "save_probe.gd",
);
export const DEFAULT_PHASE_TIMEOUT_MS = timeLimits().startMs;
const METHOD_RE = /^[A-Za-z_]\w*$/;
const TARGET_RE = /^(res:\/\/\S+\.gd|\/root\/\S+)$/;
const RUNTIME_ERROR_RE = /^(SCRIPT ERROR|ERROR|USER ERROR)\b/;

// Pure: the declared hooks, or why there are none. Absent/malformed is never a probe.
export function readSaveProbeConfig(config) {
  const p = config?.persistence?.saveProbe;
  if (p == null)
    return { ok: false, reason: "no persistence.saveProbe in .playdreams/config.json" };
  if (typeof p !== "object") return { ok: false, reason: "persistence.saveProbe is not an object" };
  if (typeof p.target !== "string" || !TARGET_RE.test(p.target))
    return { ok: false, reason: "saveProbe.target must be res://<file>.gd or /root/<Node>" };
  for (const k of ["snapshot", "save", "load"])
    if (typeof p[k] !== "string" || !METHOD_RE.test(p[k]))
      return { ok: false, reason: `saveProbe.${k} must be a method name` };
  if (p.mutate != null && (typeof p.mutate !== "string" || !METHOD_RE.test(p.mutate)))
    return { ok: false, reason: "saveProbe.mutate must be a method name" };
  const { target, snapshot, save, load, mutate } = p;
  return { ok: true, probe: { target, snapshot, save, load, ...(mutate ? { mutate } : {}) } };
}

// Pure: one phase's argv; the probe's own args follow a bare `--`.
export function saveProbeArgs({
  projectDir,
  probeGd = SAVE_PROBE_GD,
  phase,
  runId,
  outPath,
  probe,
}) {
  const args = ["--headless", "--path", projectDir, "--script", probeGd, "--"];
  args.push(
    `--phase=${phase}`,
    `--run-id=${runId}`,
    `--out=${outPath}`,
    `--target=${probe.target}`,
  );
  for (const k of ["snapshot", "save", "load", "mutate"])
    if (probe[k]) args.push(`--${k}=${probe[k]}`);
  return args;
}

// Pure: decide one phase from its exit, output and digest file. Only a clean exit with THIS run's
// digest for THIS phase is usable; everything else carries a reason and no digest.
export function readPhaseResult({ phase, runId, outPath, code, output, existsFn, readFileFn }) {
  const errors = String(output ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => RUNTIME_ERROR_RE.test(l));
  const fail = (reason) => ({ phase, ok: false, reason, errors });
  if (!existsFn(outPath)) return fail(`no digest file (exit ${code})`);
  let r;
  try {
    r = JSON.parse(readFileFn(outPath));
  } catch {
    return fail("unreadable digest file");
  }
  if (r?.runId !== runId || r?.phase !== phase) return fail("stale digest file (another run)");
  if (r.error) return fail(`probe error: ${r.error}`);
  if (code !== 0) return fail(`probe exited ${code}`);
  if (errors.length) return fail(`runtime error: ${errors[0]}`);
  if (typeof r.digest !== "string" || !r.digest) return fail("no digest in file");
  if (phase === "save" && (typeof r.freshDigest !== "string" || !r.freshDigest))
    return fail("no fresh-boot digest in file");
  return {
    phase,
    ok: true,
    digest: r.digest,
    ...(r.freshDigest ? { freshDigest: r.freshDigest } : {}),
  };
}

// Pure: the tri-state from the two phases. `file exists` is never an input.
export function saveProbeVerdict(a, b) {
  if (!a?.ok)
    return { savePersistedWithinRun: null, reason: `save phase: ${a?.reason ?? "did not run"}` };
  if (a.digest === a.freshDigest)
    return {
      savePersistedWithinRun: null,
      reason:
        "the saved state equals a fresh boot's, so a lost save would read back identical — declare saveProbe.mutate",
    };
  if (!b?.ok)
    return { savePersistedWithinRun: null, reason: `load phase: ${b?.reason ?? "did not run"}` };
  if (b.digest === a.digest)
    return {
      savePersistedWithinRun: true,
      reason: "a separate process reconstructed the saved state",
    };
  return {
    savePersistedWithinRun: false,
    reason: "a separate process loaded a state that differs from the one saved",
  };
}

function runPhase({
  godotBin,
  projectDir,
  probeGd,
  phase,
  runId,
  dir,
  probe,
  spawnFn,
  timeoutMs,
  existsFn,
  readFileFn,
}) {
  const outPath = path.join(dir, `save-probe-${phase}.json`);
  let child;
  try {
    child = spawnFn(godotBin, saveProbeArgs({ projectDir, probeGd, phase, runId, outPath, probe }));
  } catch (e) {
    return Promise.resolve({ phase, ok: false, reason: `godot_missing: ${e}` });
  }
  return superviseChild(child, {
    timeoutMs,
    onClose: (code, output) =>
      readPhaseResult({ phase, runId, outPath, code: code ?? 1, output, existsFn, readFileFn }),
  }).then((r) =>
    r.status ? { phase, ok: false, reason: r.status, ...(r.tail ? { tail: r.tail } : {}) } : r,
  );
}

// Run A then B on one isolated user:// root (always isolated: that root IS the run's scope).
// Resolves { status, ok, savePersistedWithinRun, reason, phases, isolation }.
export async function runSaveProbe({
  godotBin,
  projectDir,
  probe,
  runId = newRunId(),
  probeGd = SAVE_PROBE_GD,
  timeoutMs = DEFAULT_PHASE_TIMEOUT_MS,
  importTimeoutMs = DEFAULT_IMPORT_TIMEOUT_MS,
  userDirFn,
  spawnFn: spawnFnRaw = spawnSmokeChild,
  existsFn = existsSync,
  readFileFn = (p) => readFileSync(p, "utf8"),
}) {
  const { spawnFn, finalize, dir } = withIsolatedUser(userDirFn, spawnFnRaw);
  const run = (async () => {
    if (!dir)
      return {
        status: "no_isolation",
        savePersistedWithinRun: null,
        reason: "no isolated user dir",
      };
    const imp = await runGodotImport({ godotBin, projectDir, spawnFn, timeoutMs: importTimeoutMs });
    if (!imp.ok) return { ...importFailure(imp), savePersistedWithinRun: null, reason: imp.reason };
    const common = {
      godotBin,
      projectDir,
      probeGd,
      runId,
      dir,
      probe,
      spawnFn,
      timeoutMs,
      existsFn,
      readFileFn,
    };
    const a = await runPhase({ ...common, phase: "save" });
    const b =
      a.ok && a.digest !== a.freshDigest ? await runPhase({ ...common, phase: "load" }) : null;
    return { status: "ran", runId, ...saveProbeVerdict(a, b), phases: { save: a, load: b } };
  })();
  const r = await finalize(run);
  r.ok = r.savePersistedWithinRun === true;
  // finalize stamps isolation with savePersistedWithinRun null (unmeasured); this run measured it.
  if (r.isolation) r.isolation.savePersistedWithinRun = r.savePersistedWithinRun;
  return r;
}
