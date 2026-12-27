// @policy-exempt: unit test of the dev-repo Stop off-switch; it walks only its own fixture dirs
// Project Stop hooks are no-ops in the harness dev repo, and unchanged in a game project.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as nodeModule from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolveHarnessVersion } from "../harness-status.mjs";
import { markAsDevRepo } from "./dev-repo.fixtures.test.mjs";
import { inHarnessDevRepo } from "./dev-repo.mjs";
import { stopHooksOff, stopRoot } from "./dev-repo-stop-off.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const HOOKS = join(REPO, ".playdreams", "hooks");
const VERSION = resolveHarnessVersion(REPO);

// A production project whose feature is `done` with no verification: verify-feature-gate blocks.
function gameTree() {
  const root = makeTempDir("pd-stop-off-");
  const put = (rel, text) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  put(".playdreams/harness-version.json", JSON.stringify({ version: VERSION }));
  put(".playdreams/var/state/post-steps.json", JSON.stringify({ ok: true, commit: null }));
  put(
    ".playdreams/var/state/scope-state.json",
    JSON.stringify({
      lane: "production",
      stage: "implementation",
      feature: { id: "f1", status: "done" },
      engine: { engine: "godot" },
    }),
  );
  return root;
}

// A game-side Stop may leave a detached telemetry flush writing briefly; retry the cleanup.
const CLEAN = { recursive: true, force: true, maxRetries: 10, retryDelay: 100 };
const files = (root) => readdirSync(root, { recursive: true }).map(String).sort();

function runHook(name, cwd, payload = {}) {
  const env = { ...process.env, GODOT_BIN: join(cwd, "fake-godot.exe") };
  delete env.CLAUDE_PROJECT_DIR;
  delete env.HARNESS_NOTICE_FORCE;
  return spawnSync(process.execPath, [join(HOOKS, name)], {
    windowsHide: true,
    cwd,
    env,
    input: JSON.stringify({ session_id: "stop-off-test", cwd, ...payload }),
    encoding: "utf8",
    timeout: 30_000,
  });
}

test("game project: stop-dispatch still blocks exactly as before", () => {
  const root = gameTree();
  try {
    const r = runHook("stop-dispatch.mjs", root);
    assert.equal(r.status, 0);
    assert.equal(JSON.parse(r.stdout).decision, "block");
  } finally {
    rmSync(root, CLEAN);
  }
});

test("dev repo: stop-dispatch and studio-rewake print nothing, exit 0, write nothing", () => {
  const root = gameTree();
  try {
    markAsDevRepo(root);
    const before = files(root);
    for (const hook of ["stop-dispatch.mjs", "studio-rewake.mjs"]) {
      const r = runHook(hook, root);
      assert.equal(r.status, 0, hook);
      assert.equal(r.stdout, "", `${hook} stdout`);
      assert.equal(r.stderr, "", `${hook} stderr`);
    }
    assert.deepEqual(files(root), before, "no gate, stamp, lesson or telemetry ran");
  } finally {
    rmSync(root, CLEAN);
  }
});

// Which modules a hook process RESOLVES, via a preloaded module.registerHooks probe (no timing).
const GATES = [
  "projection-build.mjs",
  "verify-feature-gate.mjs",
  "gdd-balancing-gate.mjs",
  "projection-drift-gate.mjs",
  "reconcile-detect.mjs",
  "skill-draft-gate.mjs",
  "teardown-leak-gate.mjs",
  "changed-scripts-check.mjs",
  "hook-coherence.mjs",
];
function resolvedBy(cwd) {
  const probe = join(cwd, "..", `${basename(cwd)}-probe.mjs`);
  const seen = join(cwd, "..", `${basename(cwd)}-seen.txt`);
  writeFileSync(
    probe,
    [
      'import { writeFileSync } from "node:fs";',
      'import { registerHooks } from "node:module";',
      "const seen = [];",
      "registerHooks({ resolve(s, c, next) { const r = next(s, c); seen.push(r.url); return r; } });",
      `process.on("exit", () => writeFileSync(${JSON.stringify(seen)}, seen.join("\\n")));`,
    ].join("\n"),
  );
  const env = { ...process.env, GODOT_BIN: join(cwd, "fake-godot.exe") };
  delete env.CLAUDE_PROJECT_DIR;
  spawnSync(
    process.execPath,
    ["--import", pathToFileURL(probe).href, join(HOOKS, "stop-dispatch.mjs")],
    {
      windowsHide: true,
      cwd,
      env,
      input: JSON.stringify({ session_id: "stop-off-probe", cwd }),
      encoding: "utf8",
      timeout: 30_000,
    },
  );
  try {
    return readFileSync(seen, "utf8").split("\n");
  } finally {
    rmSync(probe, { force: true });
    rmSync(seen, { force: true });
  }
}

test("dev repo: stop-dispatch never loads a gate module; a game project loads them all", {
  skip: typeof nodeModule.registerHooks !== "function" && "module.registerHooks needs Node 22.15+",
}, () => {
  const game = gameTree();
  const dev = gameTree();
  try {
    markAsDevRepo(dev);
    const loads = (urls, f) => urls.some((u) => u.endsWith(`/${f}`));
    const inGame = resolvedBy(game);
    for (const f of GATES) assert.ok(loads(inGame, f), `the probe sees ${f} in a game project`);
    const inDev = resolvedBy(dev);
    assert.ok(loads(inDev, "dev-repo-stop-off.mjs"), "the probe ran in the dev repo");
    for (const f of GATES) assert.ok(!loads(inDev, f), `dev repo must not load ${f}`);
  } finally {
    // The game-side run spawns a detached turn-end flush that may still be writing; the per-run
    // temp parent is swept at exit, so a busy directory here is not a failure.
    for (const d of [game, dev])
      try {
        rmSync(d, CLEAN);
      } catch {}
  }
});

test("stopHooksOff keys on the entry being a Stop hook AND the dev repo", () => {
  const dev = makeTempDir("pd-stop-off-dev-");
  const game = makeTempDir("pd-stop-off-game-");
  try {
    markAsDevRepo(dev);
    const hook = (n) => join(dev, ".playdreams", "hooks", n);
    assert.equal(stopHooksOff(hook("stop-dispatch.mjs"), dev), true);
    assert.equal(stopHooksOff(hook("studio-rewake.mjs"), dev), true);
    assert.equal(stopHooksOff(hook("session-dispatch.mjs"), dev), false, "not a Stop hook");
    assert.equal(stopHooksOff(hook("pretool-dispatch.mjs"), dev), false, "guards stay on");
    assert.equal(stopHooksOff(join(dev, "stop-dispatch.test.mjs"), dev), false, "a test entry");
    assert.equal(stopHooksOff(hook("stop-dispatch.mjs"), game), false, "a game project");
    assert.equal(stopHooksOff(undefined, dev), false);
  } finally {
    rmSync(dev, CLEAN);
    rmSync(game, CLEAN);
  }
});

test("stopRoot: the cwd and CLAUDE_PROJECT_DIR must agree", () => {
  const proj = resolve("/x/proj");
  assert.equal(stopRoot(join(proj, "sub", "dir"), proj), proj, "parked in a subdirectory");
  assert.equal(stopRoot(proj, proj), proj);
  assert.equal(stopRoot(resolve("/tmp/fixture"), proj), null, "a fixture cwd, project env");
  assert.equal(stopRoot(resolve("/x/proj-other"), proj), null, "a sibling is not inside");
  assert.equal(stopRoot(resolve("/tmp/fixture"), undefined), resolve("/tmp/fixture"));
});

test("a fixture on either side of the env keeps the hooks on", () => {
  const dev = makeTempDir("pd-stop-off-dev2-");
  const game = makeTempDir("pd-stop-off-game2-");
  try {
    markAsDevRepo(dev);
    const entry = join(dev, ".playdreams", "hooks", "stop-dispatch.mjs");
    assert.equal(stopHooksOff(entry, game, dev), false, "cwd = fixture, env = dev repo");
    assert.equal(stopHooksOff(entry, dev, game), false, "cwd = dev repo, env = fixture");
    assert.equal(stopHooksOff(entry, join(dev, "sub"), dev), true, "subdir of the dev repo");
  } finally {
    rmSync(dev, CLEAN);
    rmSync(game, CLEAN);
  }
});

test("this checkout's own Stop hooks are off exactly when it is the dev repo", () => {
  assert.equal(stopHooksOff(join(HOOKS, "stop-dispatch.mjs"), REPO), inHarnessDevRepo(REPO));
});
