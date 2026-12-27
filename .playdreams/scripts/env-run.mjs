#!/usr/bin/env node
// env-run — run any command with the harness's resolved config (project .env, .env.local, the main
// checkout's pair, the publisher file, the OS env). For tools the harness does not launch itself:
// Unity batchmode builds, a hand-run fastlane, a Claude Code session that needs the HTTP MCP tokens.
//   node .playdreams/scripts/env-run.mjs [--root <dir>] [--web] [--only K1,K2] -- <command> [args…]
// default  every resolved key, deprecated names back-filled (the explicit "everything" path)
// --only   every registered secret and publisher key REMOVED — even ones already in the OS env —
//          except the listed keys; non-secret variables pass
// --web    nothing secret passes; the client-exposure pre-check runs first; a `build` or a `build:*`
//          script stops only for a password or key inside the page, before it or in the folder it wrote
// Writes nothing to stdout itself and exits with the child's code. A broken publisher file exits
// through the verdict contract (3 missing, 1 otherwise) before anything runs.
import "./lib/script-run.mjs";
import nodePath from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "./lib/env-child.mjs";
import { clientGuard } from "./lib/env-client-guard.mjs";
import { EnvConfigError, resolveEnv } from "./lib/env-layers.mjs";
import { mainCheckoutRootFs } from "./lib/env-worktree.mjs";
import { buildScript, scanBuiltOutput } from "./lib/web-build-output.mjs";
import { guardedBuild } from "./lib/web-secrets.mjs";
import { resolvePosixCommand, winLaunch } from "./lib/win-cmd.mjs";
import { absent, report, verdict } from "./verdict.mjs";

const TOOL = "env-run";

export function parseRunArgs(argv) {
  const o = { root: process.cwd(), web: false, only: null };
  let i = 0;
  for (; i < argv.length && argv[i] !== "--"; i++) {
    if (argv[i] === "--root") o.root = nodePath.resolve(argv[++i] ?? ".");
    else if (argv[i] === "--web") o.web = true;
    else if (argv[i] === "--only")
      o.only = String(argv[++i] ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    else throw new Error(`unexpected argument "${argv[i]}" (options go before --)`);
  }
  const [command, ...args] = argv.slice(i + 1);
  if (!command) throw new Error("nothing to run (expected: … -- <command> [args…])");
  return { ...o, command, args };
}

export function runEnv({ argv, spawnFn = spawnSync, osEnv = process.env } = {}) {
  let o;
  try {
    o = parseRunArgs(argv);
  } catch (e) {
    return report(TOOL, verdict({ status: "fail", reason: e.message }));
  }
  // --web resolves harness config from the WORKSPACE root: the prototype's .env* belong to Vite.
  const configRoot = o.web ? (mainCheckoutRootFs(o.root, undefined, () => {}) ?? o.root) : o.root;
  let result;
  try {
    result = resolveEnv({ root: configRoot, osEnv });
  } catch (e) {
    if (!(e instanceof EnvConfigError)) throw e;
    return report(
      TOOL,
      e.status === "absent" ? absent(e.message) : verdict({ status: "fail", reason: e.message }),
    );
  }
  let keepEnv = ["*"];
  let legacyNames = true;
  if (o.only) [keepEnv, legacyNames] = [o.only, false];
  const script = buildScript(o.command, o.args);
  const building = o.web && script !== null;
  if (building) [keepEnv, legacyNames] = [[], false];
  else if (o.web) {
    const g = clientGuard(o.root, { resolve: () => result });
    if (!g.ok) return report(TOOL, verdict({ status: "fail", reason: g.error }));
    [keepEnv, legacyNames] = [[], false];
  }
  // Never shell: true. A Windows .cmd/.bat shim (npm, claude) goes through a fixed cmd.exe line with
  // every argument escaped (lib/win-cmd.mjs); everything else spawns directly.
  const runCwd = [o.web ? o.root : null, process.cwd()].filter(Boolean);
  const l =
    process.platform === "win32"
      ? winLaunch(o.command, o.args, { env: result.env, cwd: runCwd })
      : {
          file: resolvePosixCommand(o.command, { env: result.env, cwd: runCwd }),
          args: o.args,
          options: {},
        };
  if (!l.file)
    return report(TOOL, verdict({ status: "fail", reason: `${o.command}: not found on PATH` }));
  const launch = () =>
    spawnFn(l.file, l.args, {
      ...l.options,
      stdio: "inherit",
      shell: false,
      env: result.env,
      scrub: result.scrub, // names this publisher file declares, not only the registry
      keepEnv,
      legacyNames,
      ...(o.web ? { cwd: o.root } : {}),
    }).status ?? 1;
  if (!building) return launch();

  const warn = (text) => console.error(`[env-run] WARNING: ${text}`);
  const built = guardedBuild(o.root, {
    script,
    args: o.args,
    guard: (dir, opts) => clientGuard(dir, { ...opts, resolve: () => result }),
    warn,
    result,
    run() {
      const since = Date.now();
      const code = launch();
      if (code) return { ok: false, code };
      const s = scanBuiltOutput(o.root, { result, since, script, args: o.args });
      if (s.status !== "pass") warn(s.line);
      return { ok: true, code, stray: s.stray };
    },
  });
  if (built.code === undefined)
    return report(TOOL, verdict({ status: "fail", reason: built.output }));
  return built.code;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href)
  process.exit(runEnv({ argv: process.argv.slice(2) }));
