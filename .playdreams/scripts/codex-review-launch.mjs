// Process layer for the external Codex review wrapper (codex-review.mjs) — argv construction, the
// platform sandbox branch, the detached launch, and liveness polling.
//
// TWO SILENT KILL PATHS this file exists to survive. (1) A subagent that backgrounds `codex` and
// then ends its turn loses the child before output lands. (2) The Bash tool's 10-minute ceiling
// kills the wrapper shell, orphaning `codex.exe` without a console, after which every child it
// spawns dies instantly with 0xC0000142. Both produce an empty review that exits 0. The answer is
// to launch DETACHED, write everything to files, and let the caller poll — never to hold the
// process open across a tool boundary.
import { closeSync, existsSync, openSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { backendState, PERMISSION_TEXT, pinnedArgs } from "./lib/codex-doctor.mjs";
import { isAlive, killPidTree } from "./lib/codex-proc.mjs";
import { execFileSync, spawn } from "./lib/env-child.mjs";
import { DEFAULT_CODEX_REVIEW_MODEL } from "./model-api-ids.mjs";

export { isAlive, killPidTree, PERMISSION_TEXT };

// Re-exported, never re-declared: the migration's old default is policy DATA (tool-compat.json
// models.codex), read through model-api-ids.mjs; no module may hold a model id as a literal
// (model-hardcode.test.mjs). What a review RUNS is the project's accepted selection
// (codex-review-run.mjs resolveModel), at its family's tier.
export const DEFAULT_MODEL = DEFAULT_CODEX_REVIEW_MODEL;

// The one secret a codex child may receive (lib/env-child.mjs scrubs every other one). A `codex
// login` box authenticates from codex's own store under the home directory, which the scrub never
// touches; an API-key box authenticates from OPENAI_API_KEY in the child's environment.
export const CODEX_KEEP = ["OPENAI_API_KEY"];

/**
 * Which sandbox posture applies here (codex integration plan §2.6).
 *
 * UNSANDBOXED EXECUTION IS NEVER IMPLICIT, ON ANY PLATFORM. Review approval is not permission to
 * run Codex with full access to the owner's machine, so the bypass flag is used ONLY when the
 * caller passes --allow-bypass — and the wrapper then prints PERMISSION_TEXT. Without the flag a
 * run needs a CONFIRMED sandbox, or it refuses before spending:
 * - Windows: no confirmed sandbox. The backend is disabled there (`experimental_windows_sandbox`/
 *   `elevated_windows_sandbox` are `removed`), so every sandboxed mode rejects local reads and Codex
 *   silently answers from the git remote instead. Until the staged Windows sandbox work proves a
 *   backend, a Windows run needs --allow-bypass.
 * - POSIX: `codex doctor` must name a KNOWN enabled backend (lib/codex-doctor.mjs). Disabled,
 *   unknown or unreadable refuses — platform is not capability detection, and a guessed sandbox
 *   costs one paid review that answers from the remote.
 */
export function readDoctor(bin = "codex") {
  try {
    return execFileSync(bin, ["doctor"], {
      encoding: "utf8",
      timeout: 60_000,
      keepEnv: CODEX_KEEP,
    });
  } catch (err) {
    return err?.stdout ? String(err.stdout) : null;
  }
}

/** Does this box's `codex doctor` report a KNOWN usable sandbox backend? null = could not tell. */
export function backendEnabled(doctorText) {
  const s = backendState(doctorText);
  return s === "enabled" ? true : s === "disabled" ? false : null;
}

const BYPASS = "--dangerously-bypass-approvals-and-sandbox";
const refusal = (why) => ({
  bypass: false,
  refuse:
    `${why} Without a confirmed sandbox the wrapper refuses before spending. Re-run with ` +
    `--allow-bypass only if an unsandboxed local review is acceptable here: ${PERMISSION_TEXT}`,
  reason: why,
});

export function sandboxPlan(platform = process.platform, { allowBypass = false, doctor } = {}) {
  if (allowBypass)
    return {
      bypass: true,
      flag: BYPASS,
      expectSandbox: null,
      forbidSandbox: "read-only",
      permission: PERMISSION_TEXT,
      reason: "--allow-bypass was passed explicitly",
    };
  if (platform === "win32")
    return refusal(
      "windows: codex has no confirmed sandbox backend; every sandboxed mode blocks local reads.",
    );
  const state = backendState(typeof doctor === "function" ? doctor() : doctor);
  if (state !== "enabled")
    return refusal(
      state === "disabled"
        ? "codex doctor reports the sandbox backend DISABLED on this box: `--sandbox read-only` would block every local read and the review would silently answer from the git remote."
        : state === "unknown"
          ? "codex doctor names a sandbox backend this harness does not recognise (treated as unknown, never enabled)."
          : "could not read a sandbox backend from `codex doctor`.",
    );
  return {
    bypass: false,
    flag: null,
    sandbox: "read-only",
    expectSandbox: "read-only",
    forbidSandbox: null,
    reason: "posix: codex doctor names a known sandbox backend; read-only is the safe posture",
  };
}

/**
 * The exact argv. `--model` is ALWAYS present: the unflagged default moves between CLI releases
 * (0.153.4 made it `gpt-6-astra`), so an omitted flag silently runs whatever the CLI bundles, at
 * that model's price (policy models.codex.pricing, dated). Reasoning effort is always
 * explicit, and the execution pins (lib/codex-doctor.mjs) follow when the resolved CLI is at least
 * the version they were confirmed on. The trailing `-` reads the prompt from stdin; a prompt
 * argument AND piped stdin would both be sent. A snapshot root is not a git repository, so a
 * snapshot review adds `--skip-git-repo-check` (`codex exec --help`, 0.164.0). A schema-mode run
 * adds `--output-schema <abs path>` (the -C root is the snapshot, so the path is absolute).
 */
export function buildArgv({
  model,
  plan,
  repoRoot,
  lastPath,
  reasoning = "high",
  cliVersion = null,
  snapshot = false,
  outputSchema = null,
}) {
  const argv = ["exec", "--model", model];
  if (plan.bypass) argv.push(plan.flag);
  else argv.push("--sandbox", plan.sandbox ?? "read-only");
  argv.push("-c", `model_reasoning_effort="${reasoning}"`, ...pinnedArgs(cliVersion));
  argv.push("--ephemeral", "--json", ...(snapshot ? ["--skip-git-repo-check"] : []));
  if (outputSchema) argv.push("--output-schema", outputSchema);
  argv.push("-C", repoRoot, "-o", lastPath, "-");
  return argv;
}

// Windows-only npm layout: from the directory holding a `codex` shim, where the REAL vendored
// executable sits. Pure so it is testable without an install present.
export function vendorExeCandidates(shimDir, arch = process.arch) {
  const triple = arch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc";
  const pkg = arch === "arm64" ? "codex-win32-arm64" : "codex-win32-x64";
  return [
    join(
      shimDir,
      "node_modules",
      "@openai",
      "codex",
      "node_modules",
      "@openai",
      pkg,
      "vendor",
      triple,
      "bin",
      "codex.exe",
    ),
    join(
      shimDir,
      "..",
      "node_modules",
      "@openai",
      "codex",
      "node_modules",
      "@openai",
      pkg,
      "vendor",
      triple,
      "bin",
      "codex.exe",
    ),
  ];
}

/**
 * Resolve the codex binary to launch. On Windows this is NOT cosmetic: the first `codex` on PATH
 * is a shebang shell script, and `Start-Process` rejects it with "%1 is not a valid Win32
 * application". Prefer the real vendored `.exe` (an npm shim has also been seen lagging the real
 * binary by a patch version), then a `.cmd`/`.exe` off `where`, then the bare name. The version
 * that ACTUALLY ran is confirmed afterwards from the session banner, never from `codex --version`.
 */
export function resolveBin(platform = process.platform, env = process.env) {
  if (env.CODEX_BIN) return env.CODEX_BIN;
  if (platform !== "win32") return "codex";
  let found = [];
  try {
    found = execFileSync("where.exe", ["codex"], { encoding: "utf8" })
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
  } catch {
    return "codex.cmd";
  }
  for (const p of found)
    for (const c of vendorExeCandidates(dirname(p))) if (existsSync(c)) return c;
  return found.find((p) => /\.(exe|cmd)$/i.test(p)) ?? "codex.cmd";
}

function psQuote(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

/**
 * Launch detached and return the pid. Windows goes through `Start-Process -WindowStyle Hidden`
 * (NOT -NoNewWindow): giving the child its own console is precisely what stops its grandchildren
 * dying with 0xC0000142 when the launching shell is later killed. POSIX uses a detached spawn with
 * file-backed stdio and unref(); the child leads its own process group, which is what lets
 * killPidTree (lib/codex-proc.mjs) take the whole tree at a deadline or on --cancel. `preArgs` go
 * before `argv` (the tests launch a node stub as `node stub.mjs exec …`; production passes none).
 */
export function launch({
  bin,
  argv,
  cwd,
  promptPath,
  outPath,
  errPath,
  preArgs = [],
  platform = process.platform,
}) {
  if (platform === "win32") {
    const args = [...preArgs, ...argv].map(psQuote).join(",");
    const script = [
      "$ErrorActionPreference='Stop';",
      `$p = Start-Process -FilePath ${psQuote(bin)} -ArgumentList @(${args})`,
      `  -WorkingDirectory ${psQuote(cwd)}`,
      `  -RedirectStandardInput ${psQuote(promptPath)}`,
      `  -RedirectStandardOutput ${psQuote(outPath)}`,
      `  -RedirectStandardError ${psQuote(errPath)}`,
      "  -WindowStyle Hidden -PassThru;",
      "$p.Id",
    ].join(" ");
    // PowerShell's stdio goes to a FILE, never a pipe: Start-Process with redirected streams
    // creates the child with handle inheritance on, so codex inherits every inheritable handle
    // PowerShell holds. Were its stdout our pipe, this call would block until codex EXITED (the
    // launch was not detached at all — found by codex-review-lifecycle.test.mjs).
    const launchLog = join(dirname(outPath), "launch.txt");
    const fd = openSync(launchLog, "w");
    try {
      execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
        stdio: ["ignore", fd, fd],
        keepEnv: CODEX_KEEP, // powershell hands its env to Start-Process
      });
    } catch (err) {
      throw new Error(
        `Start-Process failed: ${readFileSync(launchLog, "utf8").trim() || err.message}`,
      );
    } finally {
      closeSync(fd);
    }
    const pid = readFileSync(launchLog, "utf8");
    const id = Number(String(pid).trim().split(/\s+/).pop());
    if (!Number.isInteger(id) || id <= 0)
      throw new Error(`could not read a pid back from Start-Process: ${JSON.stringify(pid)}`);
    return id;
  }
  const stdin = openSync(promptPath, "r");
  const stdout = openSync(outPath, "a");
  const stderr = openSync(errPath, "a");
  const child = spawn(bin, [...preArgs, ...argv], {
    cwd,
    detached: true,
    stdio: [stdin, stdout, stderr],
    keepEnv: CODEX_KEEP,
  });
  child.unref();
  for (const fd of [stdin, stdout, stderr]) closeSync(fd);
  if (!child.pid) throw new Error("spawn returned no pid");
  return child.pid;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
