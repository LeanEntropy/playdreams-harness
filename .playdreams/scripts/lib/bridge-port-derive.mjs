// Opt-in per-project editor-bridge port, generic over bridge adapters (their `port` data: env keys
// in read order, default). Concurrent sessions on different projects stop colliding on one default
// port without anyone hand-setting an OS variable.
//
// CONFIG (.playdreams/config.json, read only): `editorBridgePort: "derived" | <number>`.
//   "derived" — a stable port in 17000–17999 hashed from the project path.
//   <number>  — that port (the fix when two projects derive the same one).
//   absent    — the adapter's default, exactly as before.
// PRECEDENCE: a set adapter env key in the OS env > config > default.
//
// NO SILENT ALTERNATE. Two projects can derive the same port; nothing picks another automatically
// (a hand-opened editor could not follow it). The port is checked first: free, or held by THIS
// project's editor, proceeds; held by anything else refuses with the fix. An editor counts as this
// project's only when its listener's command line names this project's game dir (`--path`); off
// Windows the owner cannot be read and the verdict stays `unknown`.
import { createHash } from "node:crypto";
import { posix, win32 } from "node:path";

export const DERIVED_BASE = 17000;
export const DERIVED_SPAN = 1000;
export const COLLISION_FIX = "set editorBridgePort to a number";

const validPort = (raw) => {
  if (raw == null || String(raw).trim() === "") return null;
  const n = Number.parseInt(String(raw), 10);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null;
};
const isSet = (v) => v != null && String(v).trim() !== "";

/** One spelling per path: absolute, forward slashes, no trailing slash, case-folded on Windows. */
export function normalizeProjectPath(p, platform = process.platform) {
  const abs = (platform === "win32" ? win32 : posix).resolve(String(p));
  const fwd = abs.replace(/\\/g, "/").replace(/\/+$/, "") || "/";
  return platform === "win32" ? fwd.toLowerCase() : fwd;
}

/** The stable derived port for a project path, in 17000–17999. */
export function derivedBridgePort(projectRoot, { platform = process.platform } = {}) {
  const h = createHash("sha256").update(normalizeProjectPath(projectRoot, platform)).digest();
  return DERIVED_BASE + (h.readUInt32BE(0) % DERIVED_SPAN);
}

/**
 * The port the bridge uses, and where it came from: `env:<KEY>` | `derived` | `config` | `default`.
 * `derive` is injectable so a test can force two projects onto one port.
 */
export function bridgePortFor({
  env = process.env,
  config = null,
  projectRoot = ".",
  spec,
  derive = derivedBridgePort,
} = {}) {
  for (const key of spec?.env ?? []) {
    const p = validPort(env?.[key]);
    if (p != null) return { port: p, source: `env:${key}` };
  }
  const setting = config?.editorBridgePort;
  if (setting === "derived") return { port: derive(projectRoot), source: "derived" };
  const fixed =
    typeof setting === "number" || typeof setting === "string" ? validPort(setting) : null;
  if (fixed != null && String(setting).trim() === String(fixed))
    return { port: fixed, source: "config" };
  return { port: spec?.default ?? null, source: "default" };
}

/**
 * The env a launcher adds so both ends of the bridge agree: `{ [spec.env[0]]: port }`, only when no
 * adapter key is set in the OS env and config opts in; otherwise `{}` (the default stays untouched).
 */
export function bridgePortEnv({ env = process.env, config, projectRoot, spec, derive } = {}) {
  const key = spec?.env?.[0];
  if (!key || spec.env.some((k) => isSet(env?.[k]))) return {};
  const r = bridgePortFor({ env: {}, config, projectRoot, spec, derive });
  return r.source === "default" ? {} : { [key]: String(r.port) };
}

// `--path <dir>`, `--path "<dir>"` or `--path=<dir>` from a command line.
const PATH_ARG = /--path(?:=|\s+)(?:"([^"]+)"|'([^']+)'|(\S+))/;
export function commandLinePath(cmd) {
  const m = PATH_ARG.exec(String(cmd ?? ""));
  return m ? (m[1] ?? m[2] ?? m[3]) : null;
}

/**
 * Whose editor holds the port. probe = { listening, ownerAlive, owningPid, ownerCmd } | { unknown }.
 *   free — nobody listens · ours — the owner's command line names this game dir · collision — a
 *   readable owner that is anyone else · unverifiable — a listener whose owner cannot be read ·
 *   unknown — no probe on this OS.
 */
export function editorPortVerdict(
  probe = {},
  gameDir,
  { platform = process.platform, projectRoot } = {},
) {
  if (platform !== "win32" || probe.unknown) return "unknown";
  if (!probe.listening) return "free";
  if (probe.ownerAlive === false || !isSet(probe.ownerCmd)) return "unverifiable";
  const named = commandLinePath(probe.ownerCmd);
  if (named)
    return normalizeProjectPath(named, platform) === normalizeProjectPath(gameDir, platform)
      ? "ours"
      : "collision";
  // A bridge whose SERVER binds the port (the editor addon connects as a client) is this project's
  // when the listener is the adapter's server process running from inside this project's tree.
  if (probe.ownerIsBridge && projectRoot) {
    const cmd = String(probe.ownerCmd).replace(/\\/g, "/").toLowerCase();
    if (cmd.includes(`${normalizeProjectPath(projectRoot, platform).toLowerCase()}/`))
      return "ours";
  }
  return "collision";
}

/** Proceed or refuse, with the message a user acts on. `ready` only for a verified own editor. */
export function portDecision(verdict, { port, source, label = "the editor bridge" } = {}) {
  const at = `port ${port} (${source})`;
  if (verdict === "free") return { proceed: true, ready: false, message: `${at} is free.` };
  if (verdict === "ours")
    return { proceed: true, ready: true, message: `${at} is held by this project's editor.` };
  if (verdict === "unknown")
    return {
      proceed: true,
      ready: false,
      message: `${at}: the owner cannot be checked on this OS — not reported ready.`,
    };
  if (verdict === "unverifiable")
    return {
      proceed: false,
      ready: false,
      message: `${at} is held by a process whose identity cannot be read — not ${label} of this project as far as anyone can tell. Close it, or ${COLLISION_FIX}.`,
    };
  return {
    proceed: false,
    ready: false,
    message: `${at} is held by another program or another project's editor. Fix: ${COLLISION_FIX} in .playdreams/config.json (editorBridgePort).`,
  };
}
