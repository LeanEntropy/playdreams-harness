// Run-scoped temp directories for the test suite. Every test temp dir is allocated inside ONE
// per-process run root, and that root is removed on process exit — so a test cannot leak an OS
// temp directory even when its author forgets to clean up. Structural replacement for the
// `mkdtempSync(join(tmpdir(), "prefix-"))` + hand-written `rmSync` pattern.
//
//   import { makeTempDir } from "./lib/test-tmp.mjs";
//   const dir = makeTempDir("my-feature-");   // removed automatically when the process exits
//
// Enforced by test-tmp.test.mjs: no `*.test.mjs` may call `mkdtempSync` against `tmpdir()`.
//
// THE OTHER TRAP THIS FILE OWNS: `NODE_TEST_CONTEXT`. Node's test runner stamps it on every test
// process, a spawned child INHERITS it, and a child running `node --test` then reports through the
// parent's protocol and EXITS 0 even when its tests fail — a green suite hiding a red one. It has
// been rediscovered and hand-fixed three separate times; `spawnEnvForTests()` is the one place it
// gets stripped. Use it for any child process a test spawns.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";

// Overridable so a caller (the meta-test) can allocate under a token it alone can have created,
// which is what makes a before/after scan of a SHARED os.tmpdir() a sound assertion.
export const runRootPrefix = () => process.env.PD_TEST_TMP_PREFIX || "pd-test-";

let runRoot = null;

/** Best-effort removal: cleanup must never turn a passing test run into a failing one. */
function discard(dir) {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // A child process still holding a handle (Windows EBUSY) is the only realistic cause, and a
    // leftover directory is not worth failing a suite over.
  }
}

function ensureRunRoot() {
  if (runRoot) return runRoot;
  runRoot = mkdtempSync(join(tmpdir(), runRootPrefix()));
  const root = runRoot;
  process.on("exit", () => discard(root));
  // `exit` does not fire on a signal, and node --test kills workers on interrupt.
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) {
    process.on(sig, () => {
      discard(root);
      process.exit(sig === "SIGINT" ? 130 : 143);
    });
  }
  return root;
}

/**
 * Allocate a temp directory for a test. `prefix` keeps the leaf name the call site already used,
 * so paths stay recognisable in failure output; only the parent changes.
 */
export function makeTempDir(prefix = "pd-") {
  return mkdtempSync(join(ensureRunRoot(), prefix));
}

/**
 * A copy of `env` safe to hand a spawned child: `NODE_TEST_CONTEXT` removed. See the header —
 * without this a child `node --test` exits 0 on failing tests. `PLAYDREAMS_TEST_CHILD` marks the
 * child instead, so a harness CLI it runs records no script-run row into the real repo's log.
 */
export function spawnEnvForTests(env = process.env) {
  const out = { ...env, PLAYDREAMS_TEST_CHILD: "1" };
  delete out.NODE_TEST_CONTEXT;
  return out;
}

/**
 * A GIT_DIR that answers `git rev-parse HEAD` with one fixed commit. For tests that install from this
 * checkout: the installer writes down its commit, and with the real one no two commits test the same.
 */
export function fixedGitDir() {
  const dir = makeTempDir("fixed-git-");
  for (const d of ["objects", "refs"]) mkdirSync(join(dir, d));
  writeFileSync(join(dir, "HEAD"), `${"5".repeat(40)}\n`);
  return dir;
}

/**
 * `env` for a spawned child that must see NO installed Godot (spawnEnvForTests applied): PATH is
 * `dir` plus node's own directory (so a child can still spawn `node`), the Unity Hub roots point at
 * `dir`, and GODOT_BIN / GODOT_EDITOR_PATH / UNITY_EDITOR are unset.
 * Windows re-injects ProgramFiles into every child, so a spawned Unity Hub lookup is NOT isolated
 * there: test Hub discovery in-process with an injected env.
 */
export function engineFreeEnv(dir, env = process.env) {
  const out = spawnEnvForTests(env);
  const hidden = /^(path|godot_bin|godot_editor_path|unity_editor|programfiles|appdata|home)$/i;
  for (const k of Object.keys(out)) if (hidden.test(k)) delete out[k];
  const PATH = [dir, dirname(process.execPath)].join(delimiter);
  return { ...out, PATH, ProgramFiles: dir, APPDATA: dir, HOME: dir };
}

/**
 * Give a temp repo an explicit spend budget (.playdreams/config.json costLedger), as a user must
 * before paid generation runs (no budget is BUDGET_NOT_SET). The default only sets the run cap at
 * its default value, so the other defaults behave as before. An existing config keeps its other
 * keys, and an existing costLedger is left alone.
 */
export function writeTestBudget(repo, costLedger = { perRunUsd: 5 }) {
  const cfg = join(repo, ".playdreams", "config.json");
  const prior = existsSync(cfg) ? JSON.parse(readFileSync(cfg, "utf8")) : {};
  if (prior.costLedger) return;
  mkdirSync(join(repo, ".playdreams"), { recursive: true });
  writeFileSync(cfg, JSON.stringify({ ...prior, costLedger }));
}

/** The run root for this process, or null when no temp dir has been allocated yet. */
export function currentRunRoot() {
  return runRoot;
}

/** Remove the run root now. Optional — exit does this anyway; useful for an explicit teardown. */
export function cleanupRunRoot() {
  if (!runRoot) return;
  discard(runRoot);
  runRoot = null;
}
