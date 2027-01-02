// THE ONLY MODULE UNDER .playdreams/{scripts,hooks,engines} THAT IMPORTS node:child_process
// (env-spawn-guard.test.mjs enforces it). Every other module imports spawn/spawnSync/execFile/
// execFileSync/execSync/fork from HERE, and these wrappers hand the child an environment with every
// registered secret, every publisher key, every name the publisher file declares, and all their
// deprecated aliases removed — unless the call site keeps a name (`keepEnv`) or runs a harness node
// script that re-resolves config itself (`harnessChild: true`). The scrub applies whether or not a
// publisher file is declared (OD3, deviation D4). Non-secret variables (PATH, SystemRoot, GODOT_BIN)
// always pass: Windows tools fail on a stripped environment.
// The scrub set is the UNION of the registry, an explicit `scrub` (the resolver's result.scrub) and
// the PUBLISHER_KEYS_MARKER names carried in the env being passed down — no module-global state, so a
// caller that forgets the explicit set still loses every publisher-file key (fail-closed).
import * as cp from "node:child_process";
import { basename } from "node:path";
import { promisify } from "node:util";
import { ALIASES, markerNames, registryScrubNames } from "./env-keys.mjs";
import { resolvePosixCommand, winLaunch } from "./win-cmd.mjs";
import { systemTool } from "./windows-tools.mjs";

export const scrubNames = (result) => new Set([...registryScrubNames(), ...(result?.scrub ?? [])]);

const FOLD = process.platform === "win32";
const up = (k) => (FOLD ? k.toUpperCase() : k);

function keeper(keep) {
  const exact = new Set();
  const prefixes = [];
  for (const k of keep) {
    if (k.endsWith("*")) prefixes.push(up(k.slice(0, -1)));
    else exact.add(up(k));
  }
  return (name) => exact.has(name) || prefixes.some((p) => name.startsWith(p));
}

// Codex runs commands as another Windows user and tells git through these variables that the project's
// folder is safe, with backslashes. Not every git recognises that spelling (seen: 2.45.2).
function fixSafeDirectories(env) {
  for (const k of Object.keys(env)) {
    const n = /^GIT_CONFIG_KEY_(\d+)$/.exec(k)?.[1];
    const value = `GIT_CONFIG_VALUE_${n}`;
    if (n && env[k] === "safe.directory" && env[value])
      env[value] = env[value].replaceAll("\\", "/");
  }
}

export function childEnv({
  keep = [],
  base = process.env,
  extra = {},
  result,
  scrub = [],
  legacyNames = false,
} = {}) {
  const out = { ...base, ...extra }; // merge FIRST: `extra` can never reintroduce a scrubbed key
  const names = new Set([...scrubNames(result), ...scrub, ...markerNames(out)].map(up));
  const kept = keeper(keep);
  for (const k of Object.keys(out)) if (names.has(up(k)) && !kept(up(k))) delete out[k];
  if (legacyNames)
    for (const [old, canon] of Object.entries(ALIASES))
      if (out[canon] !== undefined && out[old] === undefined) out[old] = out[canon];
  if (FOLD) fixSafeDirectories(out);
  return out;
}

const isNode = (cmd) => cmd === process.execPath || /^node(\.exe)?$/i.test(basename(String(cmd)));

function withEnv(cmd, opts = {}, { forkNode = false } = {}) {
  const { keepEnv = [], legacyNames = false, harnessChild = false, scrub, ...rest } = opts ?? {};
  if (harnessChild) {
    if (!forkNode && !isNode(cmd))
      throw new TypeError(`harnessChild is only for node running a harness script, not "${cmd}"`);
    return { windowsHide: true, ...rest }; // the child re-resolves config itself (lib/env-layers.mjs)
  }
  const base = rest.env ?? process.env;
  // windowsHide by default: a child of a console-less parent otherwise gets a VISIBLE console
  // window on Windows (spawn-windows-hide.test.mjs). A caller may still pass its own value.
  return { windowsHide: true, ...rest, env: childEnv({ keep: keepEnv, base, scrub, legacyNames }) };
}
// (cmd, args?, options?) — `args` may be omitted, exactly as in node:child_process.
const split = (a, b) => (Array.isArray(a) ? [a, b] : [[], a]);

export function spawn(cmd, args, opts) {
  const [a, o] = split(args, opts);
  return cp.spawn(cmd, a, withEnv(cmd, o));
}
export function spawnSync(cmd, args, opts) {
  const [a, o] = split(args, opts);
  return cp.spawnSync(cmd, a, withEnv(cmd, o));
}
// PATH-resolved commands WITHOUT a shell (never `shell: true`): on Windows a .cmd/.bat shim runs
// through lib/win-cmd.mjs's fixed, escaped cmd.exe line and nothing resolves from the cwd; on POSIX
// the command spawns directly. A command not on PATH fails as ENOENT without spawning anything.
function launchOf(cmd, args, opts) {
  const env = opts?.env ?? process.env;
  const cwd = [opts?.cwd, process.cwd()].filter(Boolean); // a PATH hit inside either is refused
  if (process.platform !== "win32")
    return { file: resolvePosixCommand(cmd, { env, cwd }), args, options: {} };
  return winLaunch(cmd, args, { env, cwd });
}
const notFound = (cmd) =>
  Object.assign(new Error(`spawn ${cmd} ENOENT (not on PATH)`), { code: "ENOENT", path: cmd });

export function spawnSyncCmd(cmd, args = [], opts = {}) {
  const l = launchOf(cmd, args, opts);
  if (!l.file)
    return {
      pid: 0,
      status: null,
      signal: null,
      stdout: "",
      stderr: "",
      output: [],
      error: notFound(cmd),
    };
  return spawnSync(l.file, l.args, { ...opts, ...l.options, shell: false });
}
export function spawnCmd(cmd, args = [], opts = {}) {
  const l = launchOf(cmd, args, opts);
  if (!l.file) throw notFound(cmd);
  return spawn(l.file, l.args, { ...opts, ...l.options, shell: false });
}
// A PATH-resolved command DETACHED so it outlives this process (dev servers). POSIX: a plain
// detached spawn (own process group, so `kill(-pid)` reaches the tree). Windows: `detached` means
// DETACHED_PROCESS — no console — and on build 26300 a node.exe started by a console-less cmd.exe
// hangs before running a line (npm's script shell is cmd.exe, so `npm run` never got going). So a
// detached node launcher runs the command NON-detached with windowsHide: the child gets its own
// hidden console, and the launcher stays alive until it exits (its own exit code is unused), so `taskkill /T <pid>` and liveness
// checks on the returned pid still cover the whole tree. stdio/env/cwd pass through the launcher.
const WIN_LAUNCHER =
  // The spec is the last argument. Bracket access: the dotted spelling is scripts-index-build's
  // CLI signal, and this is a library.
  "const{spawn}=require('node:child_process');const s=JSON.parse(process['argv'].at(-1));" +
  "const c=spawn(s.file,s.args,{...s.options,stdio:'inherit',windowsHide:true});" +
  "c.on('error',(e)=>console.error(e.message));";
export function spawnCmdDetached(cmd, args = [], opts = {}) {
  if (process.platform !== "win32") return spawnCmd(cmd, args, { ...opts, detached: true });
  const l = launchOf(cmd, args, opts);
  if (!l.file) throw notFound(cmd);
  const spec = JSON.stringify({ file: l.file, args: l.args, options: l.options });
  return spawn(process.execPath, ["-e", WIN_LAUNCHER, spec], {
    ...opts,
    detached: true,
    windowsHide: true,
    shell: false,
  });
}
/**
 * The same for Windows when this program itself was started by PowerShell, as Codex does it: a normal
 * child also gets PowerShell's own output, and Codex waits for as long as the server holds that open.
 * Start-Process hands nothing on. Output goes to `logPath`. Returns what the callers use of a child.
 */
export function spawnCmdApart(cmd, args, { logPath, cwd, ...opts }) {
  const l = launchOf(cmd, args, { cwd, ...opts });
  if (!l.file) throw notFound(cmd);
  const spec = JSON.stringify({ file: l.file, args: l.args, options: { ...l.options, cwd } });
  const code =
    `const s=${spec};const fd=require('node:fs').openSync(${JSON.stringify(logPath)},'a');` +
    "require('node:child_process').spawn(s.file,s.args,{...s.options,stdio:['ignore',fd,fd],windowsHide:true})" +
    ".on('error',(e)=>require('node:fs').writeSync(fd,e.message));";
  const packed = Buffer.from(code).toString("base64");
  const start =
    "$ErrorActionPreference = 'Stop'; (Start-Process -PassThru -WindowStyle Hidden " +
    `-FilePath '${process.execPath.replaceAll("'", "''")}' ` +
    `-ArgumentList '-e "eval(Buffer.from(''${packed}'',''base64'').toString())"').Id`;
  const { file } = systemTool("powershell");
  const r = spawnSync(file, ["-NoProfile", "-NonInteractive", "-Command", start], {
    ...opts,
    encoding: "utf8",
    windowsHide: true,
  });
  const pid = Number(String(r.stdout).trim());
  if (!pid) throw new Error(`could not start ${cmd}: ${String(r.stderr).trim().slice(0, 300)}`);
  const alive = () => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  return {
    pid,
    signalCode: null,
    get exitCode() {
      return alive() ? null : 1;
    },
    once() {},
    unref() {},
  };
}
export function execFileSyncCmd(cmd, args = [], opts = {}) {
  const l = launchOf(cmd, args, opts);
  if (!l.file) throw notFound(cmd);
  return execFileSync(l.file, l.args, { ...opts, ...l.options, shell: false });
}

export function execFileSync(file, args, opts) {
  const [a, o] = split(args, opts);
  return cp.execFileSync(file, a, withEnv(file, o));
}
export function execFile(file, ...rest) {
  const cb = typeof rest.at(-1) === "function" ? rest.pop() : undefined;
  const [a, o] = split(rest[0], rest[1]);
  return cb ? cp.execFile(file, a, withEnv(file, o), cb) : cp.execFile(file, a, withEnv(file, o));
}
execFile[promisify.custom] = (file, args, opts) => {
  const [a, o] = split(args, opts);
  return promisify(cp.execFile)(file, a, withEnv(file, o));
};
// A shell command string: `harnessChild` is not accepted here (the command is not inspectable).
export function execSync(command, opts = {}) {
  if (opts?.harnessChild) throw new TypeError("harnessChild is not supported by execSync");
  return cp.execSync(command, withEnv(command, opts));
}
export function fork(modulePath, args, opts) {
  const [a, o] = split(args, opts);
  return cp.fork(modulePath, a, withEnv(process.execPath, o, { forkNode: true }));
}
