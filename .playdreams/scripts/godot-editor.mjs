import "./lib/script-run.mjs";
// Open the Godot editor on this project's game dir, on the project's editor-bridge port.
//
//   node .playdreams/scripts/godot-editor.mjs open
//
// Spawns `GODOT_BIN -e --path <gameDir>` detached and hidden, records an owned-process lease
// (lib/proc-lease.mjs, kind godot-editor) and prints JSON. When .playdreams/config.json sets
// `editorBridgePort` ("derived" or a number) and no bridge port key is in the OS env, the editor gets
// the active bridge adapter's first port key — the same key and port mcp-env-launch.mjs gives the
// bridge server, so both ends agree with no OS variable. The port is checked first: free, or held by
// this project's bridge/editor, proceeds; held by anything else refuses with the fix (set
// editorBridgePort to a number). Another Godot than the game's: `warning` says so. GODOT_BIN comes from the project .env (an OS var is the fallback).
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { versionFromBin } from "./engine-version.mjs";
import {
  bridgePortEnv,
  bridgePortFor,
  commandLinePath,
  editorPortVerdict,
  portDecision,
} from "./lib/bridge-port-derive.mjs";
import { activePortSpec, probeBridgePort } from "./lib/editor-bridge-port.mjs";
import { editorWarning, godotMismatch } from "./lib/engine-mismatch.mjs";
import { spawn } from "./lib/env-child.mjs";
import { resolveEnv } from "./lib/env-layers.mjs";
import { readConfig, resolveGameRoot } from "./lib/game-dir-config.mjs";
import { captureLease } from "./lib/proc-lease.mjs";
import { EXIT } from "./verdict.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const LEASE_KIND = "godot-editor";

const fileEnvOf = (root) => {
  try {
    return resolveEnv({ root, osEnv: {} }).env;
  } catch {
    return {};
  }
};

/** Open the editor. Resolves { ok, ... } — never throws; refusals carry `error`. */
export async function openEditor({
  root = ROOT,
  env = process.env,
  platform = process.platform,
  fileEnv = fileEnvOf(root),
  spawnFn = spawn,
  probe = probeBridgePort,
  leaseFn = captureLease,
  derive,
  versionFn = versionFromBin,
} = {}) {
  const config = readConfig(root);
  const gameDir = resolve(resolveGameRoot(root));
  const bin = fileEnv.GODOT_BIN || env.GODOT_BIN;
  if (!bin)
    return {
      ok: false,
      error: "GODOT_BIN is not set — add GODOT_BIN=<path to the Godot editor> to the project .env",
    };
  const installed = versionFn(bin)?.majorMinor;
  const warning = editorWarning(godotMismatch({ root, installed }));
  const spec = activePortSpec(root);
  let portEnv = {};
  let check = {};
  if (spec) {
    const { port, source } = bridgePortFor({ env, config, projectRoot: root, spec, derive });
    const p = probe(port, { platform, match: spec.processMatch });
    const verdict = editorPortVerdict(p, gameDir, { platform, projectRoot: root });
    const d = portDecision(verdict, { port, source, label: spec.label });
    check = { port, source, verdict, ready: d.ready, message: d.message };
    if (!d.proceed) return { ok: false, ...check, error: d.message };
    if (verdict === "ours" && commandLinePath(p.ownerCmd))
      return { ok: true, alreadyOpen: true, pid: p.owningPid, gameDir, ...check };
    portEnv = bridgePortEnv({ env, config, projectRoot: root, spec, derive });
  }
  let child;
  try {
    child = spawnFn(bin, ["-e", "--path", gameDir], {
      cwd: gameDir,
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: { ...env, ...portEnv },
      keepEnv: Object.keys(portEnv),
    });
  } catch (e) {
    return { ok: false, ...check, error: `could not start ${bin}: ${e?.message ?? e}` };
  }
  let startError = null;
  child.on?.("error", (e) => {
    startError = e; // a failed spawn has no pid; never an unhandled 'error'
  });
  if (!Number.isInteger(child.pid))
    return { ok: false, ...check, error: `could not start ${bin} (not found or not executable)` };
  const lease = await leaseFn(child, {
    root,
    kind: LEASE_KIND,
    id: `editor-${child.pid}`,
    group: platform !== "win32",
    meta: { gameDir, port: check.port ?? null, source: check.source ?? null },
  });
  child.unref?.();
  if (startError)
    return { ok: false, ...check, error: `could not start ${bin}: ${startError.message}` };
  return {
    ok: true,
    pid: child.pid,
    gameDir,
    env: portEnv,
    leased: !!lease?.written,
    ...check,
    ...(warning ? { warning } : {}),
  };
}

const USAGE = "usage: godot-editor.mjs open";

export async function main(argv, { out = console.log, err = console.error, ...opts } = {}) {
  if (argv[0] !== "open") {
    err(USAGE);
    return EXIT.unverifiable; // bad arguments: nothing was decided
  }
  const r = await openEditor(opts);
  (r.ok ? out : err)(JSON.stringify(r, null, 2));
  return r.ok ? EXIT.pass : EXIT.fail;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href)
  main(process.argv.slice(2)).then((code) => process.exit(code));
