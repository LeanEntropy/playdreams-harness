// Studio launcher: starts Claude Code with the playdreams channel loaded, so studio chat from the
// artist arrives live in the session (it still needs `studio.channelPush: true` in config.json).
//   node .playdreams/scripts/studio-launch.mjs [claude args...]
// Runs: claude --dangerously-load-development-channels server:playdreams [claude args...]
// with PLAYDREAMS_CHANNEL_FLAG=1 in claude's environment: the MCP server inherits it and treats push
// as live only then (it cannot see claude's own flags). Without the launcher, chat is pull.
// `claude` is resolved over PATH without a shell. On Windows, in order: a real claude.exe/.com; the
// npm .cmd shim's own target (lib/npm-shim-target.mjs), spawned with no cmd.exe in between; the shim
// through lib/win-cmd.mjs's fixed, escaped cmd.exe line. When all fail, or only a .ps1 exists, the
// launcher prints the exact command to run instead. POSIX spawns the resolved `claude` directly.
// Exits with claude's own code; the launcher's own failures (claude not found, spawn error) exit
// through the verdict contract (1).
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import { pathToFileURL } from "node:url";
import { spawn } from "./lib/env-child.mjs";
import { shimTarget } from "./lib/npm-shim-target.mjs";
import { resolvePosixCommand, resolveWinCommand, winLaunch } from "./lib/win-cmd.mjs";
import { report, verdict } from "./verdict.mjs";

const TOOL = "studio-launch";

const CHANNEL_ARGS = ["--dangerously-load-development-channels", "server:playdreams"];

/** The variable that tells the playdreams MCP server claude was started with the channel flag. */
export const CHANNEL_FLAG_ENV = "PLAYDREAMS_CHANNEL_FLAG";

/**
 * The argv handed to claude: the channel flag (unless `channel` is false), then everything the
 * user passed.
 */
export const launchArgv = (passthrough = [], { channel = true } = {}) => [
  ...(channel ? CHANNEL_ARGS : []),
  ...passthrough,
];

/**
 * Why the pass-through argv cannot follow the channel flag, or null. Claude Code's channel option
 * takes a list, so a leading plain word would be read as another channel, and a bare "--" would end
 * option parsing before the user's own flags.
 */
export function argvProblem(passthrough = []) {
  if (passthrough.includes("--")) return 'a bare "--" is not supported: pass the flags directly';
  const first = passthrough[0];
  if (first !== undefined && !String(first).startsWith("-"))
    return `"${first}" would be read as a channel name: put flags first, the prompt last`;
  return null;
}

/** Claude's environment: the caller's, plus the channel-flag marker. */
export const launchEnv = (env = process.env) => ({ ...env, [CHANNEL_FLAG_ENV]: "1" });

/** → { kind: "exe", file } | { kind: "shim", file } | null. A real executable always wins. */
export function resolveClaude({
  env = process.env,
  platform = process.platform,
  fs = nodeFs,
  cwd = process.cwd(),
} = {}) {
  if (platform !== "win32") {
    const file = resolvePosixCommand("claude", { env, fs, cwd });
    return file ? { kind: "exe", file } : null;
  }
  const opts = { env, fs, cwd };
  const exe = resolveWinCommand("claude.exe", opts) ?? resolveWinCommand("claude.com", opts);
  if (exe) return { kind: "exe", file: exe };
  const shim = resolveWinCommand("claude", opts) ?? resolveWinCommand("claude.ps1", opts);
  return shim ? { kind: "shim", file: shim } : null;
}

/**
 * The spawn attempts for a resolved claude, in order: [{ via, file, args, options }]. A real exe is
 * one attempt; a .cmd/.bat shim is its own target (when it is a well-formed npm shim) then the fixed
 * cmd.exe line; a .ps1 is none (it needs PowerShell, which the launcher never starts).
 */
export function launchPlan(hit, args, { env, fs = nodeFs, execPath = process.execPath } = {}) {
  if (hit.kind === "exe") return [{ via: "exe", file: hit.file, args, options: {} }];
  if (!/\.(cmd|bat)$/i.test(hit.file)) return [];
  const plan = [];
  const target = shimTarget(hit.file, fs, execPath);
  if (target)
    plan.push({
      via: "shim-target",
      file: target.file,
      args: [...(target.args ?? []), ...args],
      options: {},
    });
  // An absolute path: winLaunch re-checks it exists and never consults the cwd.
  const line = winLaunch(hit.file, args, { env, fs });
  if (line.file) plan.push({ via: "cmd", file: line.file, args: line.args, options: line.options });
  return plan;
}

const quote = (a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : JSON.stringify(a));

/** Resolve, then spawn claude (stdio inherited) and resolve with its exit code. */
export async function runLauncher({
  argv = process.argv.slice(2),
  env = process.env,
  platform = process.platform,
  fs = nodeFs,
  cwd = process.cwd(),
  execPath = process.execPath,
  spawnImpl = spawn,
  log = (s) => console.error(s),
  channel = true,
  extraEnv = {},
  onChild = null,
} = {}) {
  const fail = (reason) => report(TOOL, verdict({ status: "fail", reason }), { log, error: log });
  const bad = channel ? argvProblem(argv) : null;
  if (bad) return fail(bad);
  const args = launchArgv(argv, { channel });
  const printCommand = () => log(`  claude ${args.map(quote).join(" ")}`);
  const hit = resolveClaude({ env, platform, fs, cwd });
  if (!hit) {
    const code = fail("claude not found on PATH. Install Claude Code, then run:");
    printCommand();
    return code;
  }
  const plan = launchPlan(hit, args, { env, fs, execPath });
  if (plan.length === 0) {
    log(`[studio-launch] only a PowerShell shim was found (${hit.file}); it is not started here.`);
    log("Run this yourself:");
    printCommand();
    return 0;
  }
  // The full environment passes through: this stands in for typing `claude` in the user's shell,
  // and Claude Code expands ${VAR} in .mcp.json from its own environment.
  const childEnv = { ...(channel ? launchEnv(env) : env), ...extraEnv };
  if (!channel) delete childEnv[CHANNEL_FLAG_ENV];
  const errors = [];
  for (const step of plan) {
    const out = await new Promise((resolve) => {
      let child;
      try {
        child = spawnImpl(step.file, step.args, {
          stdio: "inherit",
          env: childEnv,
          keepEnv: ["*"],
          ...step.options,
          shell: false,
        });
      } catch (e) {
        resolve({ error: e });
        return;
      }
      // Only a failure to START moves on to the next attempt: a claude that ran is never re-run.
      let settled = false;
      let started = false;
      child.on("spawn", () => {
        started = true;
        try {
          onChild?.(child);
        } catch {
          /* the caller's bookkeeping never stops claude */
        }
      });
      child.on("error", (e) => {
        if (!settled)
          resolve(started ? { code: fail(`claude failed: ${e.message}`) } : { error: e });
        settled = true;
      });
      child.on("exit", (code, signal) => {
        if (!settled) resolve({ code: code ?? (signal ? 1 : 0) });
        settled = true;
      });
    });
    if (!out.error) return out.code;
    errors.push(`${step.via} ${step.file}: ${out.error.message}`);
  }
  const code = fail(`could not start claude (${errors.join("; ")}). Run this yourself:`);
  printCommand();
  return code;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  runLauncher().then((code) => {
    process.exitCode = code;
  });
}
