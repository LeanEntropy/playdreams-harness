#!/usr/bin/env node
// run-save-probe — measure `savePersistedWithinRun` (opt-in; the default smoke is unchanged).
// Saves through the game's declared hook in one Godot process, loads through its declared reader in
// a SECOND process on the same isolated user://, and compares state digests (lib/save-probe.mjs).
// Records the tri-state into .playdreams/var/state/isolation-validation.json.
// Exit: 0 = true (persisted), 1 = false (reconstructed a different state), 2 = null (unverifiable).
// --views (A34): instead, open and close each declared read-only view (persistence.readOnlyViews) in
// one isolated process and assert the domain-state digest never changes (lib/view-probe.mjs).
// Exit: 0 = unchanged, 1 = a view mutated the state (named), 2 = unverifiable. Nothing recorded.
import "./lib/script-run.mjs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { readConfig, resolveGameRoot } from "./game-dir.mjs";
import { loadEnvInto } from "./lib/env-layers.mjs";
import { createIsolatedUserDir } from "./lib/isolated-user-dir.mjs";
import { recordIsolationValidation } from "./lib/isolation-validation.mjs";
import { guardRunnerCli } from "./lib/runner-cli.mjs";
import { readSaveProbeConfig, runSaveProbe } from "./lib/save-probe.mjs";
import { readViewProbeConfig, runViewProbe } from "./lib/view-probe.mjs";
import { repoRoot as repoRootFrom } from "./paths.mjs";
import { EXIT } from "./verdict.mjs";

export const SAVE_PROBE_CLI_SPEC = {
  usage:
    "usage: run-save-probe.mjs [--views] [--timeout-ms N] [--import-timeout-ms N]\n" +
    '  needs .playdreams/config.json "persistence": { "saveProbe": { "target", "snapshot", "save", "load", "mutate"? } }\n' +
    '  --views needs "persistence": { "readOnlyViews": { "open", "close", "views": [..], "target"?, "snapshot"?, "viewTarget"? } }',
  booleans: ["views"],
  timeout: true,
  importTimeout: true,
};

/** Pure: which probe this argv runs. */
export const probeMode = (argv) => (argv.includes("--views") ? "views" : "save");

// Pure: the tri-state -> exit code. Only a measured true passes.
export function saveProbeExit(value) {
  if (value === true) return EXIT.pass;
  if (value === false) return EXIT.fail;
  return EXIT.unverifiable;
}

// Record the measured value (smoke/capture verdicts are left as recorded).
export function recordSaveProbe(r, { repoRoot, projectDir, record = recordIsolationValidation }) {
  if (!r.isolation) return null;
  return record(repoRoot, { isolation: r.isolation, project: path.basename(projectDir) });
}

export async function main(argv = process.argv.slice(2)) {
  const cli = guardRunnerCli(argv, SAVE_PROBE_CLI_SPEC); // help / unknown flag exit before any spawn
  const repoRoot = repoRootFrom(import.meta.url);
  loadEnvInto(repoRoot);
  const projectDir = resolveGameRoot(repoRoot);
  if (probeMode(argv) === "views") return mainViews(cli, repoRoot, projectDir);
  const cfg = readSaveProbeConfig(readConfig(repoRoot));
  if (!cfg.ok) {
    // No declared hooks: nothing measured, nothing recorded (null stays null).
    console.log(
      JSON.stringify({
        status: "no_hooks",
        ok: false,
        savePersistedWithinRun: null,
        reason: cfg.reason,
      }),
    );
    process.exit(EXIT.unverifiable);
    return;
  }
  const r = await runSaveProbe({
    godotBin: process.env.GODOT_BIN || "godot",
    projectDir,
    probe: cfg.probe,
    userDirFn: createIsolatedUserDir,
    ...(cli.timeoutMs ? { timeoutMs: cli.timeoutMs } : {}),
    ...(cli.importTimeoutMs ? { importTimeoutMs: cli.importTimeoutMs } : {}),
  });
  const w = recordSaveProbe(r, { repoRoot, projectDir });
  if (w && !w.ok) console.error(`[run-save-probe] WARNING: could not record: ${w.error}`);
  console.error(
    `[run-save-probe] savePersistedWithinRun=${r.savePersistedWithinRun} — ${r.reason}`,
  );
  console.log(JSON.stringify(r));
  process.exit(saveProbeExit(r.savePersistedWithinRun));
}

async function mainViews(cli, repoRoot, projectDir) {
  const cfg = readViewProbeConfig(readConfig(repoRoot));
  const r = cfg.ok
    ? await runViewProbe({
        godotBin: process.env.GODOT_BIN || "godot",
        projectDir,
        probe: cfg.probe,
        userDirFn: createIsolatedUserDir,
        ...(cli.timeoutMs ? { timeoutMs: cli.timeoutMs } : {}),
        ...(cli.importTimeoutMs ? { importTimeoutMs: cli.importTimeoutMs } : {}),
      })
    : { status: "no_views", ok: false, invariant: null, reason: cfg.reason };
  console.error(`[run-save-probe] read-only views invariant=${r.invariant} — ${r.reason}`);
  console.log(JSON.stringify(r));
  process.exit(saveProbeExit(r.invariant));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
