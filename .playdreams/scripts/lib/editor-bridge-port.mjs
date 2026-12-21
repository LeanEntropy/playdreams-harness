// editor-bridge-port — the bridge-port preflight (OPTIONAL, NEVER a gate), generic over the active
// editor-bridge adapter's `port` data: { env: [keys in the order the bridge reads them], default,
// processMatch: [process-name/command-line fragments that identify the bridge] }. A bridge that
// binds one port with no multi-instance coordination makes a 2nd session hit EADDRINUSE; this tells
// the user whether the port is free, held by another live bridge (reuse), stale, or foreign.

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  bridgePortFor,
  editorPortVerdict,
  normalizeProjectPath,
  portDecision,
} from "./bridge-port-derive.mjs";
import { projectBridge } from "./editor-bridge.mjs";
import { spawnSync as nodeSpawnSync } from "./env-child.mjs";
import { readConfig, resolveGameRoot } from "./game-dir-config.mjs";
import { leaseForPid } from "./proc-lease.mjs";

const HERE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** The active bridge's port spec (+ label), or null when the project has no bridge port to check. */
export function activePortSpec(root) {
  const { adapter } = projectBridge(root || undefined);
  const p = adapter?.port;
  if (!p || !Number.isInteger(p.default)) return null;
  return {
    id: adapter.id,
    label: adapter.label ?? adapter.id,
    env: Array.isArray(p.env) ? p.env.map(String) : [],
    default: p.default,
    processMatch: Array.isArray(p.processMatch) ? p.processMatch.map(String) : [adapter.id],
  };
}

// The port the bridge will actually use: first valid (1..65535 integer) env key, else the config
// opt-in (`editorBridgePort`, lib/bridge-port-derive.mjs), else its default. No config → as before.
export function resolveBridgePort(
  env = process.env,
  spec = activePortSpec(),
  config = null,
  projectRoot = HERE_ROOT,
) {
  return bridgePortFor({ env, config, projectRoot, spec }).port;
}

// Pure classifier: turn a port-probe record into an automatic verdict + remedy.
// probe = { listening, ownerAlive, ownerIsBridge, owningPid, error } | { unknown:true }
//   free    — nobody listening → the server will bind cleanly.
//   reuse   — a live bridge process owns it → another session has the bridge; reuse, don't kill.
//   stale   — a listener whose owning process is gone → safe to clean, then restart.
//   foreign — another process owns it → don't touch; move the bridge to a different port.
//   unknown — couldn't probe (non-win32, no tooling) → no automatic verdict.
export function classifyBridgePort(probe = {}, spec = activePortSpec()) {
  const label = spec?.label ?? "the editor bridge";
  const portEnv = spec?.env?.[0] ?? "the bridge's port env var";
  if (probe.unknown)
    return {
      verdict: "unknown",
      action: "manual",
      message:
        "Port probe unavailable on this OS — check the bridge port by hand if a collision is suspected.",
    };
  if (!probe.listening)
    return {
      verdict: "free",
      action: "none",
      message: `Bridge port is free — ${label} will bind it cleanly.`,
    };
  if (probe.ownerAlive === false) {
    // ownerLeased: a harness lease names that pid (lib/proc-lease.mjs) — the dead owner was ours.
    const whose =
      probe.ownerLeased === true
        ? "one this harness started"
        : probe.ownerLeased === false
          ? "not one this harness started"
          : "unknown whether this harness started it";
    return {
      verdict: "stale",
      action: "clean",
      ownerWasOurs: probe.ownerLeased ?? null,
      message: `Bridge port held by a dead/unknown owner (pid ${probe.owningPid ?? "?"}; ${whose}). Safe to clean, then restart Claude Code so this session binds the port.`,
    };
  }
  if (probe.ownerIsBridge)
    return {
      verdict: "reuse",
      action: "none",
      message: `Bridge port owned by a live ${label} instance (pid ${probe.owningPid ?? "?"}). Another session holds the bridge — reuse it; do NOT kill it.`,
    };
  return {
    verdict: "foreign",
    action: "reassign",
    message: `Bridge port owned by a process that is not ${label} (pid ${probe.owningPid ?? "?"}). Leave it; set a real OS ${portEnv} to a free port (inherited by BOTH the editor and Claude Code) and restart.`,
  };
}

// Thin runner: probe `port` on win32 via PowerShell Get-NetTCPConnection; elsewhere → unknown.
// Returns the probe record consumed by classifyBridgePort. Never throws — degrades to unknown.
export function probeBridgePort(
  port,
  { platform = process.platform, runner = defaultProbeRunner, match = [] } = {},
) {
  if (platform !== "win32" || !Number.isInteger(port)) return { unknown: true };
  try {
    return runner(port, match);
  } catch (e) {
    return { unknown: true, error: e?.message ?? String(e) };
  }
}

// Adapter data reaches a PowerShell command line: keep only plain name fragments, never quotes.
const SAFE = /^[A-Za-z0-9._-]+$/;
export function defaultProbeRunner(port, match = []) {
  const frags = match.filter((m) => SAFE.test(m));
  const test = frags.length
    ? frags.map((m) => `($p.ProcessName -match '${m}') -or ($cmd -match '${m}')`).join(" -or ")
    : "$false";
  const ps = [
    `$c = Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1;`,
    `if (-not $c) { '{"listening":false}' | Write-Output; exit 0 }`,
    `$p = Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue;`,
    `if (-not $p) { '{"listening":true,"ownerAlive":false,"owningPid":' + $c.OwningProcess + '}' | Write-Output; exit 0 }`,
    `$cmd = (Get-CimInstance Win32_Process -Filter ("ProcessId=" + $p.Id) -ErrorAction SilentlyContinue).CommandLine;`,
    `$isBr = ${test};`,
    `$o = @{ listening=$true; ownerAlive=$true; owningPid=$p.Id; ownerIsBridge=[bool]$isBr; ownerName=$p.ProcessName; ownerCmd=$cmd };`,
    `$o | ConvertTo-Json -Compress | Write-Output`,
  ].join(" ");
  const res = nodeSpawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", ps], {
    encoding: "utf8",
    timeout: 8000,
    windowsHide: true,
  });
  if (res.error || res.status !== 0)
    return { unknown: true, error: res.error?.message ?? `exit ${res.status}` };
  const line = String(res.stdout || "")
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .pop();
  if (!line) return { unknown: true, error: "no probe output" };
  return JSON.parse(line);
}

// Resolve the port, probe it, classify it. `spec` null (no bridge, or one without a port) → null.
export function bridgePreflight({
  env = process.env,
  platform = process.platform,
  runner,
  spec = activePortSpec(),
  root = HERE_ROOT,
  leaseLookup = leaseForPid,
  config = readConfig(root),
  derive,
} = {}) {
  if (!spec) return null;
  const { port, source } = bridgePortFor({ env, config, projectRoot: root, spec, derive });
  const probe = probeBridgePort(port, {
    platform,
    match: spec.processMatch,
    ...(runner ? { runner } : {}),
  });
  if (probe.listening && probe.ownerAlive === false && Number.isInteger(probe.owningPid))
    try {
      probe.ownerLeased = !!leaseLookup(root, probe.owningPid);
    } catch {
      /* unreadable leases: leave it unknown */
    }
  const base = { port, source, spec, probe, ...classifyBridgePort(probe, spec) };
  if (source !== "derived" && source !== "config") return base; // not opted in: unchanged
  // Opted in: the port is checked against THIS project's editor before anything binds it.
  const gameDir = normalizeProjectPath(resolveGameRoot(root), platform);
  const editor = editorPortVerdict(probe, gameDir, { platform, projectRoot: root });
  const d = portDecision(editor, { port, source, label: spec.label });
  if (d.proceed) return { ...base, editor, ready: d.ready };
  return { ...base, editor, ready: false, verdict: editor, action: "reassign", message: d.message };
}
