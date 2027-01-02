import "./lib/script-run.mjs";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bridgePortEnv } from "./lib/bridge-port-derive.mjs";
import { projectBridge } from "./lib/editor-bridge.mjs";
import { activePortSpec } from "./lib/editor-bridge-port.mjs";
import { spawn, spawnCmd } from "./lib/env-child.mjs";
import { missingKeyMessage } from "./lib/env-keys.mjs";
import { resolveEnv } from "./lib/env-layers.mjs";
import { readConfig } from "./lib/game-dir-config.mjs";
import { resolveInstalled } from "./lib/local-pkg.mjs";
import { recordLaunch } from "./lib/mcp-external.mjs";
import { captureLease } from "./lib/proc-lease.mjs";
import { launchHealth } from "./lib/tool-health.mjs";

// MCP env shim. Resolves ${VAR}-style config for a stdio MCP server from the harness's SINGLE
// config file (the root .env) and injects it into the server's environment, then execs the server.
//
// WHY THIS EXISTS — an architectural contradiction it is the only fix for:
//   * Harness doctrine (and .env.example) says all runtime config lives in the ONE root `.env`.
//   * But an MCP client expands `${VAR}` in .mcp.json ONLY from a REAL OS env var. It never reads
//     `.env`. So the harness told you to put FIGMA_PAT in `.env`, then launched a server that
//     cannot see `.env` — figma-developer-mcp hard-exits ("Either FIGMA_API_KEY or
//     FIGMA_OAUTH_TOKEN is required") and the Godot editor bridge silently receives an EMPTY GODOT_PATH.
// Launching THROUGH this shim closes the gap: `.env` becomes the single source of truth it always
// claimed to be, with no `setx` and no second config file.
//
// STDIO IS THE MCP PROTOCOL CHANNEL. This process sits directly in it, so it writes NOTHING to
// stdout — a single stray byte corrupts the JSON-RPC stream. Diagnostics go to stderr only; the
// child's stdio is inherited (passed straight through, not piped), so the protocol is untouched.

const isBlank = (v) => v === undefined || v === null || v === "";

// Parse `[--pkg <pkg>[:<bin>]] --map DEST=SRC ... -- <command> [args...]`. DEST is the env var the
// SERVER reads; SRC is the var the USER sets in .env. With --pkg the server is the package's bin,
// resolved through lib/local-pkg.mjs in the project-owned .playdreams/mcp-external tree and run as
// `process.execPath <entry>` — then everything after `--` is the SERVER's arguments, and `--` is
// optional. Throws on a malformed invocation rather than launching a server with half its config.
export function parseArgs(argv) {
  const maps = [];
  let pkg = null;
  let bin = null;
  let i = 0;
  for (; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      i++;
      break;
    }
    if (a === "--pkg") {
      const v = argv[++i];
      if (!v || v.startsWith("--")) throw new Error("--pkg needs <pkg>[:<bin>]");
      const at = v.indexOf(":");
      [pkg, bin] = at < 0 ? [v, null] : [v.slice(0, at), v.slice(at + 1) || null];
      continue;
    }
    if (a !== "--map") throw new Error(`unexpected argument "${a}" (expected --pkg, --map or --)`);
    const pair = argv[++i];
    if (!pair?.includes("=")) throw new Error(`--map needs DEST=SRC, got "${pair ?? ""}"`);
    const at = pair.indexOf("=");
    const dest = pair.slice(0, at).trim();
    const src = pair.slice(at + 1).trim();
    if (!dest || !src) throw new Error(`--map needs DEST=SRC, got "${pair}"`);
    maps.push({ dest, src });
  }
  if (pkg) return { maps, pkg, bin, command: null, args: argv.slice(i) };
  const [command, ...args] = argv.slice(i);
  if (!command) throw new Error("no command to launch (expected: ... -- <command> [args...])");
  return { maps, pkg: null, bin: null, command, args };
}

// The --pkg target: the EXISTING install lib/local-pkg.mjs resolveInstalled finds — the active
// mcp-external tree, the old mcp-servers copy (migration unfinished), a global npm install, or a
// bare PATH command — each hop contained. Only the validated realpath entry is launched (a `path`
// hit runs its command). One stderr line names any source other than mcp-external. Throws with
// the fix (and any rejected hop) when nothing usable is installed.
export function resolvePkgCommand(
  { pkg, bin, args },
  root,
  { stderr = process.stderr, env = process.env } = {},
) {
  const { hit, rejected } = resolveInstalled(pkg, bin, { root, env });
  const why = rejected.length ? ` (${rejected.join("; ")})` : "";
  if (!hit)
    throw new Error(
      `${pkg} is not installed (not local, not global, not on PATH) — run: node .playdreams/scripts/tool-currency.mjs install${why}`,
    );
  const label = {
    legacy: `${pkg} ${hit.version}: not in .playdreams/mcp-external yet — FALLBACK to the old .playdreams/mcp-servers copy. Run: node .playdreams/scripts/tool-currency.mjs install`,
    global: `${pkg} ${hit.version}: using the global install (${hit.dir})`,
    path: `${pkg}: using ${hit.command} from PATH (version unknown)`,
  }[hit.from];
  if (label) stderr.write(`[mcp-env] ${label}${why}\n`);
  // Plan E2: unsafe (a known version under a security floor) refuses before any spawn; broken (a
  // lookup heuristic) is one stderr line and the server still starts. stdout stays untouched.
  const h = launchHealth(pkg, hit);
  if (h.refuse) throw new Error(h.refuse);
  if (h.warn) stderr.write(`[mcp-env] ${h.warn}\n`);
  if (hit.from === "path") return { command: hit.command, args, hit, viaCmd: true };
  return { command: process.execPath, args: [hit.entry, ...args], hit };
}

// Pure resolution. PRECEDENCE: the project's LOCAL `.env` WINS — a per-project value overrides a
// global OS env var, so running many projects on one machine isolates config by construction. Order
// per mapping: (1) `.env[src]` if set → it wins; (2) else `osEnv[src]` (a global fallback); (3) else
// an OS-set DEST is left for the server to read directly; (4) else missing. Empty-string counts as
// blank/MISSING (an empty PAT is not a value; that is exactly the silent no-op we are eradicating).
// Returns { env: {DEST: value}, missing: [{dest, src}] } — never the values themselves in `missing`.
export function resolveMappings(maps, osEnv = {}, fileEnv = {}) {
  const env = {};
  const missing = [];
  for (const { dest, src } of maps) {
    if (!isBlank(fileEnv[src]))
      env[dest] = fileEnv[src]; // 1. LOCAL .env wins
    else if (!isBlank(osEnv[src]))
      env[dest] = osEnv[src]; // 2. OS env src — global fallback
    else if (!isBlank(osEnv[dest]))
      continue; // 3. server reads the OS-set DEST directly
    else missing.push({ dest, src }); // 4. nowhere → report it (never invented)
  }
  return { env, missing };
}

// One clear stderr line per unresolved var, naming the var and WHERE to set it. Never the value.
// A missing var is NOT fatal here: the server is allowed to fail its own way (with its own message),
// but it must never fail SILENTLY — that is the whole point.
export function missingWarning({ dest, src }, root) {
  return `[mcp-env] ${missingKeyMessage(src, { root })} — ${dest} will be unset and this MCP server will likely fail to start. A real OS env var of the same name also works as a global fallback, but a project value overrides it.`;
}

// The opt-in bridge port (lib/bridge-port-derive.mjs): when `pkg` is the active editor bridge's
// server, config sets `editorBridgePort` and no adapter port key is in the OS env, the server gets
// the adapter's first port key — the same key and port godot-editor.mjs gives the editor. Else {}.
function bridgeServerPortEnv(root, pkg, osEnv) {
  try {
    if (projectBridge(root).adapter?.tool?.pkg !== pkg) return {};
    return bridgePortEnv({
      env: osEnv,
      config: readConfig(root),
      projectRoot: root,
      spec: activePortSpec(root),
    });
  } catch {
    return {}; // never stops a server
  }
}

// FILE-layer values only — project .env, .env.local, the main checkout's pair and the publisher
// file — never the OS env, so OS-vs-file precedence stays an explicit decision in resolveMappings.
// A declared-but-broken publisher file THROWS (EnvConfigError): launch() lets it reach the entry
// guard, which writes one stderr line and exits 1 BEFORE any server is spawned.
export function readDotEnv(root, resolver = resolveEnv) {
  return resolver({ root, osEnv: {} }).env;
}
// The same resolution, whole: the launcher needs its scrub set as well as the values.
const resolveFiles = (root, resolver = resolveEnv) => resolver({ root, osEnv: {} });

export function launch({
  argv,
  root,
  osEnv = process.env,
  stderr = process.stderr,
  spawnFn = spawn,
  spawnCmdFn = spawnCmd,
  leaseFn = captureLease,
} = {}) {
  const parsed = parseArgs(argv);
  const { maps } = parsed;
  const resolved = parsed.pkg ? resolvePkgCommand(parsed, root, { stderr, env: osEnv }) : null;
  const { command, args } = resolved ?? parsed;
  const files = resolveFiles(root);
  const { env, missing } = resolveMappings(maps, osEnv, files.env);
  for (const m of missing) stderr.write(`${missingWarning(m, root)}\n`);
  const portEnv = parsed.pkg ? bridgeServerPortEnv(root, parsed.pkg, osEnv) : {};

  // A bare PATH command (a Volta/pnpm shim) goes through env-child's .cmd-safe spawnCmd.
  const child = (resolved?.viaCmd ? spawnCmdFn : spawnFn)(command, args, {
    cwd: root,
    env: { ...osEnv, ...env, ...portEnv },
    // The server receives exactly the vars it was mapped; every other secret is scrubbed.
    keepEnv: [...maps.map((m) => m.dest), ...Object.keys(portEnv)],
    scrub: files.scrub,
    // inherit: the child's stdio ARE our stdio. The JSON-RPC stream flows client <-> server with
    // this process never touching a byte of it.
    stdio: "inherit",
    shell: false,
  });
  // A start from the project-owned tree is what lets the mcp-external migration finish. Best-effort:
  // a record that cannot be written never stops a server.
  if (resolved)
    try {
      recordLaunch(root, {
        pkg: parsed.pkg,
        version: resolved.hit.version,
        from: resolved.hit.from,
        tree: resolved.hit.dir,
      });
    } catch {
      /* unwritable var/ — the server still runs */
    }

  // Owned-process lease (lib/proc-lease.mjs) so cleanup can tell this server from a stranger. The
  // identity read is asynchronous — the server is already running — and its output is piped into
  // this process, never onto the protocol stdout. A lease that cannot be written never stops it.
  leaseFn(child, {
    root,
    kind: "mcp-server",
    id: `${parsed.pkg ?? basename(String(command))}-${child?.pid}`,
    meta: { pkg: parsed.pkg ?? null },
  }).catch(() => {});

  // Forward the signals a client uses to stop a server, so the child dies with us, not after us.
  const forward = (sig) => child.kill(sig);
  for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => forward(sig));

  child.on("error", (e) => {
    stderr.write(`[mcp-env] failed to launch ${command}: ${e.message}\n`);
    process.exit(1);
  });
  // Propagate the child's fate: its exit code, or a generic 128 when a signal killed it (the exact
  // signo is not reconstructed — no caller distinguishes them, and the client only needs "died").
  child.on("exit", (code, signal) => process.exit(signal ? 128 : (code ?? 1)));
  return child;
}

// The entry's error path as a function, so a test can drive it with a fixture root. A declared-but-
// broken publisher file lands here: ONE stderr line, exit 1, nothing spawned, stdout untouched.
export function runLauncher({ argv, root, stderr = process.stderr }) {
  try {
    return launch({ argv, root, stderr });
  } catch (e) {
    stderr.write(`[mcp-env] ${e.message}\n`);
    process.exit(1);
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href)
  runLauncher({
    argv: process.argv.slice(2),
    root: resolve(dirname(fileURLToPath(import.meta.url)), "..", ".."),
  });
