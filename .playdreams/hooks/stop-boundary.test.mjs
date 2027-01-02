// @policy-exempt: process-boundary end-to-end test, slow; the full suite runs it
// PROCESS-BOUNDARY regression test for the Stop layer — the split-brain false block.
//
// The failure this reproduces: Codex kept executing the Stop hook from the checkout the
// SESSION started in while the turn ran against a different tree (a git worktree updated to a
// newer harness). stop-dispatch.mjs statically imports checkDrift from `../scripts/
// projection-build.mjs` — resolved relative to THE HOOK FILE — and hands it `process.cwd()`, the
// OTHER tree. Old logic judged a new tree and blocked six to fifteen times running, while that
// tree's own `projection-build.mjs --check` exited 0 by hand in the same directory.
//
// An injected-function unit test (`dispatch({ driftFn })`) CANNOT catch this class of bug: the
// injection point deliberately removes ESM resolution, cwd, stdin parsing and the stdout protocol
// — the entire failure surface. So every assertion here goes through a REAL child process, with a
// real script path, a real cwd, real Stop JSON on stdin, and the real stdout contract.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { resolveHarnessVersion } from "../scripts/harness-status.mjs";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";

const HOOKS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HOOKS_DIR, "..", "..");
const SCRIPTS_DIR = join(REPO_ROOT, ".playdreams", "scripts");
const THIS_VERSION = resolveHarnessVersion(REPO_ROOT);

const temps = [];
function mkTemp(prefix) {
  const d = makeTempDir(prefix);
  temps.push(d);
  return d;
}
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

function write(root, rel, content) {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content);
}

// A real harness installation in a temp dir: the actual scripts (so its own CLI runs), optionally
// the actual hooks (so its own Stop dispatcher runs), and a declared harness version.
function installHarness(root, version, { hooks = false, scripts = true } = {}) {
  if (scripts)
    cpSync(SCRIPTS_DIR, join(root, ".playdreams", "scripts"), {
      recursive: true,
      filter: (src) => !src.endsWith(".test.mjs"),
    });
  // The projector reads the lists of checks.
  cpSync(join(HOOKS_DIR, "lib"), join(root, ".playdreams", "hooks", "lib"), { recursive: true });
  if (hooks)
    cpSync(HOOKS_DIR, join(root, ".playdreams", "hooks"), {
      recursive: true,
      filter: (src) => !src.endsWith(".test.mjs"),
    });
  write(root, ".playdreams/harness-version.json", JSON.stringify({ version }));
  return root;
}

function runNode(script, cwd, payload, env = {}) {
  return spawnSync(process.execPath, [script], {
    windowsHide: true,
    cwd,
    input: JSON.stringify(payload),
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

// ── the two roots ───────────────────────────────────────────────────────────
// A = the "old checkout" the session's hooks were loaded from: a real dispatcher, but a projection
//     checker replaced with an intentionally incompatible older one that always reports drift.
// B = the "new worktree" actually being worked in: a self-consistent install whose own --check is
//     clean. Different harness version, which is what makes the two roots provably not one install.
const rootA = installHarness(mkTemp("stop-old-checkout-"), "1.97.0", { hooks: true });
writeFileSync(
  join(rootA, ".playdreams", "scripts", "projection-build.mjs"),
  [
    "// Stand-in for a pre-update projection checker: incompatible logic that always sees drift.",
    "export function checkDrift() {",
    '  return ["differs: .agents/skills/foo/SKILL.md", "stale: .agents/skills/ghost/role.md"];',
    "}",
    "export function buildInMemory() {",
    "  return new Map();",
    "}",
    "",
  ].join("\n"),
);

const rootB = installHarness(mkTemp("stop-new-worktree-"), THIS_VERSION);
write(rootB, ".playdreams/skills/foo/SKILL.md", "---\nname: foo\n---\nbody\n");
spawnSync(process.execPath, [join(rootB, ".playdreams", "scripts", "projection-build.mjs")], {
  windowsHide: true,
  cwd: rootB,
  encoding: "utf8",
});

const DISPATCHER_A = join(rootA, ".playdreams", "hooks", "stop-dispatch.mjs");

test("root B is genuinely clean: its OWN projection check exits 0", () => {
  const r = spawnSync(
    process.execPath,
    [join(rootB, ".playdreams", "scripts", "projection-build.mjs"), "--check"],
    { windowsHide: true, cwd: rootB, encoding: "utf8" },
  );
  assert.equal(r.status, 0, `B --check must be clean:\n${r.stdout}${r.stderr}`);
});

test("A's dispatcher run against B does NOT emit a false block — it reports the installation mismatch", () => {
  const r = runNode(DISPATCHER_A, rootB, {});
  assert.equal(r.status, 0, "a Stop hook always exits 0");
  assert.equal(
    r.stdout,
    "",
    `split-brain roots must never produce a block; got: ${r.stdout}\n${r.stderr}`,
  );
  assert.match(r.stderr, /INFRASTRUCTURE FAULT/);
  assert.match(r.stderr, /NOT EVALUATED/);
  assert.match(r.stderr, /hook executable root/);
  assert.match(r.stderr, /analysed project root/);
  assert.match(r.stderr, /harness 1\.97\.0/, "names the hook's version");
  assert.match(
    r.stderr,
    new RegExp(`harness ${THIS_VERSION.replace(/\./g, "\\.")}`),
    "names the tree's version",
  );
  assert.match(r.stderr, /restart Codex/i);
  assert.doesNotMatch(r.stderr, /out of sync/, "must not read as a drift verdict");
});

test("the same skew with stop_hook_active:true still emits no block JSON on stdout", () => {
  const r = runNode(DISPATCHER_A, rootB, { stop_hook_active: true });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "", "no block JSON under any circumstances once already continuing");
});

test("the Stop payload's cwd is honoured over the process cwd when they disagree", () => {
  // Launched from A (a coherent self-run) but TOLD the tree is B: the payload root wins, so the
  // mismatch is detected rather than A silently grading itself.
  const r = runNode(DISPATCHER_A, rootA, { cwd: rootB });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /INFRASTRUCTURE FAULT/);
});

// ── the standalone entrypoints ──────────────────────────────────────────────
// Both still ship as executables (a project that customized its hooks keeps
// pre-consolidation wiring pointed straight at them forever, so deleting them would silently
// disable their gate). Each therefore needs the loop guard as a property of the HOOK, not of the
// wiring: block once with evidence, and on the continuation that block caused, allow the stop.

test("projection-drift-gate.mjs standalone: blocks with evidence, then stands down on the continuation", () => {
  const root = installHarness(mkTemp("stop-drift-standalone-"), THIS_VERSION);
  write(root, ".playdreams/skills/foo/SKILL.md", "---\nname: foo\n---\nbody\n"); // never projected
  const gate = join(HOOKS_DIR, "projection-drift-gate.mjs");

  const first = runNode(gate, root, {});
  assert.equal(first.status, 0);
  const payload = JSON.parse(first.stdout);
  assert.equal(payload.decision, "block");
  assert.match(payload.reason, /Root: /);
  assert.match(payload.reason, /Drift \(\d+\): /);
  assert.match(payload.reason, /\.agents\/skills\/foo\/SKILL\.md/);

  const second = runNode(gate, root, { stop_hook_active: true });
  assert.equal(second.status, 0);
  assert.equal(second.stdout, "", "no second block — a Stop hook cannot force remediation");
  assert.match(second.stderr, /stop_hook_active/);
  assert.match(second.stderr, /Unresolved: projection-drift/);
});

test("verify-feature-gate.mjs standalone: blocks once, then stands down on the continuation", () => {
  // No scripts copy needed: this gate imports its logic from its own installation, not the tree.
  const root = installHarness(mkTemp("stop-verify-standalone-"), THIS_VERSION, { scripts: false });
  write(
    root,
    ".playdreams/var/state/scope-state.json",
    JSON.stringify({
      lane: "production",
      stage: "implementation",
      feature: { id: "f1", status: "done" },
      engine: { engine: "godot" },
    }),
  );
  const gate = join(HOOKS_DIR, "verify-feature-gate.mjs");
  const env = { GODOT_BIN: join(root, "fake-godot.exe") };

  const first = runNode(gate, root, {}, env);
  assert.equal(first.status, 0);
  assert.equal(JSON.parse(first.stdout).decision, "block");

  const second = runNode(gate, root, { stop_hook_active: true }, env);
  assert.equal(second.status, 0);
  assert.equal(second.stdout, "", "no second block");
  assert.match(second.stderr, /stop_hook_active/);
  assert.match(second.stderr, /Unresolved: verify-feature \(f1\)/);
});

test("a standalone entrypoint run against a foreign tree reports the fault instead of blocking", () => {
  // Same skew as the dispatcher case, one gate at a time: A's copy of the gate, B's tree.
  const gate = join(rootA, ".playdreams", "hooks", "verify-feature-gate.mjs");
  write(
    rootB,
    ".playdreams/var/state/scope-state.json",
    JSON.stringify({
      lane: "production",
      stage: "implementation",
      feature: { id: "f9", status: "done" },
      engine: { engine: "godot" },
    }),
  );
  const r = runNode(gate, rootB, {}, { GODOT_BIN: join(rootB, "fake-godot.exe") });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /INFRASTRUCTURE FAULT/);
  rmSync(join(rootB, ".playdreams", "var"), { recursive: true, force: true });
});
