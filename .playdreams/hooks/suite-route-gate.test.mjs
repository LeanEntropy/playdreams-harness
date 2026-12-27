import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir, spawnEnvForTests } from "../scripts/lib/test-tmp.mjs";
import { decide, suiteGlobs, suiteInvocation } from "./suite-route-gate.mjs";

const HOOKS = dirname(fileURLToPath(import.meta.url));
const SUITE_SCRIPT = 'node --test ".playdreams/**/*.test.mjs" "harness-dev/scripts/*.test.mjs"';

/** A root that LOOKS like the harness repo: version.mjs present, package.json with the real script. */
function harnessRoot(testScript = SUITE_SCRIPT) {
  const root = makeTempDir("suite-route-");
  mkdirSync(join(root, "harness-dev", "scripts"), { recursive: true });
  writeFileSync(join(root, "harness-dev", "scripts", "test-run.mjs"), "");
  mkdirSync(join(root, ".playdreams", "personas"), { recursive: true }); // the source-repo marker
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "playdreams-harness", scripts: { test: testScript } }),
  );
  return root;
}

const bash = (command) => ({ tool_name: "Bash", tool_input: { command } });

test("the package.json suite globs are read out of the real script spelling", () => {
  assert.deepEqual(suiteGlobs(harnessRoot()), [
    ".playdreams/**/*.test.mjs",
    "harness-dev/scripts/*.test.mjs",
  ]);
  assert.deepEqual(suiteGlobs(makeTempDir("no-pkg-")), []);
});

const GLOBS = [".playdreams/**/*.test.mjs", "harness-dev/scripts/*.test.mjs"];

test("suiteInvocation names the three raw spellings and nothing else", () => {
  const cases = [
    [["npm", "test"], "npm"],
    [["npm", "run", "test"], "npm"],
    [["npm.cmd", "test"], "npm"],
    [["CI=1", "npm", "test"], "npm"],
    [["node", "--test", ".playdreams/**/*.test.mjs"], "node"],
    [["node", "--test", "harness-dev/scripts/*.test.mjs"], "node"],
    // Not the whole suite:
    [["node", "--test", ".playdreams/scripts/x.test.mjs"], null],
    [["node", "--test"], null],
    [["npm", "run", "lint"], null],
    [["npm", "install"], null],
    [["git", "commit", "-m", "npm test"], null],
    [["node", "harness-dev/scripts/test-run.mjs", "--full"], null],
    [["node", "harness-dev/scripts/test-run.mjs", "--full", "--commit", "HEAD"], null],
    [[], null],
  ];
  for (const [tokens, expected] of cases) {
    assert.equal(suiteInvocation(tokens, GLOBS), expected, tokens.join(" "));
  }
});

test("the whole-suite spellings are denied and everything targeted is allowed", () => {
  const root = harnessRoot();
  for (const cmd of [
    "npm test",
    "npm run test",
    "cd /c/repo && npm test",
    'node --test ".playdreams/**/*.test.mjs"',
  ]) {
    assert.equal(decide(bash(cmd), root).block, true, `should deny: ${cmd}`);
  }
  for (const cmd of [
    "node --test .playdreams/scripts/x.test.mjs",
    'echo "npm test"',
    'git commit -m "run npm test before pushing"',
    "node harness-dev/scripts/test-run.mjs",
    "node harness-dev/scripts/test-run.mjs --full",
    "node harness-dev/scripts/test-run.mjs --full --commit HEAD",
    "npm run lint",
  ]) {
    assert.equal(decide(bash(cmd), root).block, false, `should allow: ${cmd}`);
  }
});

test("it is inert outside the harness repo, and for tools other than Bash/PowerShell", () => {
  assert.equal(decide(bash("npm test"), makeTempDir("game-project-")).block, false);
  assert.equal(
    decide({ tool_name: "Write", tool_input: { command: "npm test" } }, harnessRoot()).block,
    false,
  );
  assert.equal(decide({ tool_name: "Bash", tool_input: {} }, harnessRoot()).block, false);
});

test("a clone of the public repo has no runner, so npm test runs there", () => {
  const root = harnessRoot();
  rmSync(join(root, "harness-dev"), { recursive: true });
  assert.equal(decide(bash("npm test"), root).block, false);
});

test("PowerShell spellings are gated too", () => {
  const root = harnessRoot();
  const ps = (command) => ({ tool_name: "PowerShell", tool_input: { command } });
  assert.equal(decide(ps("npm test"), root).block, true);
  assert.equal(decide(ps("npm run lint"), root).block, false);
});

// The deny SHAPE, through the real hook process: the JSON payload alone on stdout, exit 0. The
// dispatcher-level version of this contract lives in pretool-deny-contract.test.mjs; this pins it
// for the standalone entry point, which is how the hook is spawned when run on its own.
test("the standalone hook honours the JSON-deny contract", () => {
  const root = harnessRoot();
  const r = spawnSync(process.execPath, [join(HOOKS, "suite-route-gate.mjs")], {
    windowsHide: true,
    cwd: root,
    input: JSON.stringify(bash("npm test")),
    encoding: "utf8",
    env: spawnEnvForTests(),
  });
  assert.equal(r.status, 0, "exit 0, never 2 — under exit 2 the runtime ignores stdout");
  const parsed = JSON.parse(r.stdout);
  assert.equal(r.stdout, JSON.stringify(parsed), "stdout must be exactly one JSON object");
  assert.equal(parsed.hookSpecificOutput.permissionDecision, "deny");
  assert.match(parsed.hookSpecificOutput.permissionDecisionReason, /test-run\.mjs/);
});
