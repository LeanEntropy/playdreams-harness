// @policy-test
// The structural guard for OS-temp leakage. Three layers:
//   1. the helper allocates under one run root and removes it on exit;
//   2. no `*.test.mjs` may allocate a temp dir directly in `os.tmpdir()` (static scan) — UNLESS the
//      file is leak-proven: direct os.tmpdir() use is allowed when the allocation is wrapped in a
//      guaranteed try/finally cleanup AND the file is in the layer-3 SAMPLE, so its non-leaking is
//      proven by an isolated run. Such a file is listed in STATIC_SCAN_EXEMPT with that reason;
//   3. really running tests leaves NO new entry in `os.tmpdir()` (end-to-end, redirected root).
//
// Layer 3 redirects TEMP/TMP for the child processes it spawns, so the assertion reads a root the
// child alone could have written. That is what makes it sound on a shared Windows box (the real
// %TEMP% is written by other agents concurrently) and what keeps it fast (the real %TEMP% here
// holds hundreds of thousands of entries and cannot be scanned).
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { currentRunRoot, makeTempDir, spawnEnvForTests } from "./test-tmp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HARNESS = path.resolve(HERE, "..", "..");
// Test files read process.cwd() expecting the repo root; children must be spawned from there.
const REPO_ROOT = path.resolve(HARNESS, "..");
const HELPER = path.join(HERE, "test-tmp.mjs");

// Real test files used for the end-to-end proof. Chosen for speed; each is a migrated leaker.
// Filtered by existence: not every harness test file ships into an installed project.
// verify-feature.test.mjs uses os.tmpdir() directly (with guaranteed try/finally cleanup); it is in
// this list so that cleanup is PROVEN — an isolated run of it must leave zero orphaned temp entries.
const SAMPLE = ["clip2-median", "corpus-record", "import-surface", "verify-feature"]
  .map((n) => path.join(HARNESS, "scripts", `${n}.test.mjs`))
  .filter((p) => existsSync(p));

// Files exempt from the static scan, each with the reason it cannot use the helper yet.
const STATIC_SCAN_EXEMPT = new Map([
  // This file quotes the forbidden pattern in its own failure message.
  [".playdreams/scripts/lib/test-tmp.test.mjs", "documents the forbidden pattern"],
  // Uses os.tmpdir() directly with a guaranteed try/finally cleanup; leak-proven by its inclusion in
  // the layer-3 SAMPLE, whose isolated run asserts zero orphaned temp entries.
  [
    ".playdreams/scripts/verify-feature.test.mjs",
    "uses os.tmpdir directly with guaranteed cleanup; leak-proven in the runtime sample",
  ],
]);

// Every root `npm test` globs: the shipped harness, plus the dev repo's own tests where present.
const SCAN_ROOTS = [HARNESS, path.join(REPO_ROOT, "harness-dev", "scripts")].filter(existsSync);
// Test files, plus the non-test fixtures they allocate through (engine-track-fixture.mjs, …).
const isScanned = (name) => name.endsWith(".test.mjs") || /fixture[^/\\]*\.mjs$/.test(name);

// Gitignored runtime state, never source: a Codex review snapshot under var/cache copies test files.
const VAR_DIR = path.join(HARNESS, "var");

/** Every scanned file under the roots. */
function testFiles(dirs = SCAN_ROOTS, out = []) {
  for (const dir of [dirs].flat()) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name !== "node_modules" && e.name !== ".git" && p !== VAR_DIR) testFiles(p, out);
      } else if (isScanned(e.name)) out.push(p);
    }
  }
  return out;
}

/** End of the call whose opening paren is at `open`. */
function callEnd(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "(") depth++;
    else if (src[i] === ")" && --depth === 0) return i;
  }
  return -1;
}

/**
 * Every `mkdtemp`/`mkdtempSync` argument list in `src`, including calls through an import alias
 * (`import { mkdtempSync as _mkdtemp }`), which is how player-driven.test.mjs once slipped past.
 */
function mkdtempArgs(src) {
  const aliases = [...src.matchAll(/\bmkdtemp(?:Sync)?\s+as\s+([\w$]+)/g)].map((m) => m[1]);
  const names = ["mkdtempSync", "mkdtemp", ...aliases].map((n) => n.replace(/\$/g, "\\$"));
  const callee = new RegExp(`(?<![\\w$])(?:${names.join("|")})\\s*\\(`, "g");
  const out = [];
  for (const m of src.matchAll(callee)) {
    const open = m.index + m[0].length - 1;
    const end = callEnd(src, open);
    if (end !== -1) out.push(src.slice(open + 1, end));
  }
  return out;
}

// `tmpdir()` under any spelling: `tmpdir()`, `os.tmpdir()`, or an alias such as `_tmpdir()`.
const TMPDIR_CALL = /[\w$]*tmpdir\s*\(\s*\)/i;

/** Run a node child with TEMP/TMP redirected at `root`; returns its status. */
function runIsolated(args, root, extraEnv = {}) {
  // NODE_TEST_CONTEXT must be REMOVED, not set to undefined: while it is present node refuses to
  // run test files from a --test child spawned inside a test ("run() is being called recursively").
  const env = spawnEnvForTests({
    ...process.env,
    TEMP: root,
    TMP: root,
    TMPDIR: root,
    ...extraEnv,
  });
  return spawnSync(process.execPath, args, {
    windowsHide: true,
    cwd: REPO_ROOT,
    encoding: "utf8",
    env,
  });
}

const entries = (dir) => readdirSync(dir).sort();

/** The LAST `# <name> <n>` summary line — child TAP nests, so the first match is not the total. */
function summaryCount(stdout, name) {
  // Escapes are DOUBLED: a bare `\d` in a template literal collapses to a literal "d", which
  // silently turns this into a regex that never matches (and an assertion that never fires).
  const all = [...stdout.matchAll(new RegExp(`^# ${name} (\\d+)\\s*$`, "gm"))];
  return all.length ? Number(all[all.length - 1][1]) : null;
}

test("makeTempDir allocates inside one run root under os.tmpdir()", () => {
  const a = makeTempDir("meta-a-");
  const b = makeTempDir("meta-b-");
  const root = currentRunRoot();

  assert.ok(root, "a run root exists once a temp dir has been allocated");
  assert.equal(path.dirname(a), root, "every temp dir is a direct child of the run root");
  assert.equal(path.dirname(b), root, "a second allocation reuses the same run root");
  assert.equal(path.dirname(root), path.resolve(tmpdir()), "the run root lives in os.tmpdir()");
  assert.ok(statSync(a).isDirectory() && statSync(b).isDirectory());
  assert.ok(path.basename(a).startsWith("meta-a-"), "the call site's prefix is preserved");
});

test("no test file allocates a temp directory directly in os.tmpdir()", () => {
  const offenders = [];
  for (const file of testFiles()) {
    const rel = path.relative(REPO_ROOT, file).split(path.sep).join("/");
    if (STATIC_SCAN_EXEMPT.has(rel)) continue;
    for (const args of mkdtempArgs(readFileSync(file, "utf8"))) {
      if (TMPDIR_CALL.test(args)) {
        offenders.push(`${rel}: mkdtempSync(${args.trim()})`);
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    "temp dirs must come from makeTempDir() in .playdreams/scripts/lib/test-tmp.mjs, which " +
      "cleans up on exit. Raw mkdtempSync(join(tmpdir(), ...)) orphans a directory whenever the " +
      "author forgets an rmSync, or a test throws before reaching it.",
  );
});

test("a process using the helper leaves nothing behind — clean exit, throw, or explicit rm", () => {
  const observer = makeTempDir("meta-observer-");
  const href = JSON.parse(JSON.stringify(new URL("test-tmp.mjs", import.meta.url).href));
  const src = `import { rmSync } from "node:fs";
import { makeTempDir } from ${JSON.stringify(href)};
const a = makeTempDir("child-a-");
const b = makeTempDir("child-b-");
rmSync(b, { recursive: true, force: true });   // a test that DOES clean up must still work
if (process.env.CHILD_MODE === "throw") throw new Error("boom");
`;
  for (const mode of ["clean", "throw"]) {
    const res = runIsolated(["--input-type=module", "--eval", src], observer, {
      CHILD_MODE: mode,
    });
    assert.equal(res.status, mode === "throw" ? 1 : 0, res.stderr);
    assert.deepEqual(
      entries(observer),
      [],
      `a child that exited via "${mode}" left entries in its os.tmpdir(): ${entries(observer)}`,
    );
  }
});

test("running real test files leaves no new entry in os.tmpdir()", () => {
  assert.ok(SAMPLE.length > 0, "at least one sample test file must be present to prove anything");
  const observer = makeTempDir("meta-suite-");
  // TAP explicitly: summaryCount reads TAP, and node 26 gives a non-TTY child the spec reporter.
  const res = runIsolated(["--test", "--test-reporter=tap", ...SAMPLE], observer);
  // The sample must actually have run; an empty temp root proves nothing if nothing executed.
  const passed = summaryCount(res.stdout, "pass");
  assert.ok(
    passed !== null,
    `the sample produced no TAP summary (status ${res.status}): ${res.stderr.slice(0, 1500)}`,
  );
  assert.ok(passed > 0, "the sample test files must actually execute");
  assert.equal(summaryCount(res.stdout, "fail"), 0, res.stdout.slice(-4000));

  assert.deepEqual(
    entries(observer),
    [],
    `running ${SAMPLE.length} real test files orphaned ${entries(observer).length} temp ` +
      `entries: ${entries(observer).slice(0, 10).join(", ")}`,
  );
});

test("the helper is reachable from every directory that holds tests", () => {
  const dirs = new Set(testFiles().map((f) => path.dirname(f)));
  for (const dir of dirs) {
    const rel = path.relative(dir, HELPER).split(path.sep).join("/");
    assert.ok(rel.length > 0, `no relative path from ${dir} to the helper`);
  }
  // The helper must stay importable as a plain module with no side effects beyond its own root.
  const out = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `import ${JSON.stringify(new URL("test-tmp.mjs", import.meta.url).href)};`,
    ],
    { windowsHide: true, encoding: "utf8", cwd: REPO_ROOT },
  );
  assert.equal(out.trim(), "", "importing the helper must print nothing");
});
