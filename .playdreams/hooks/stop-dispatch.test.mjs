// @policy-exempt: end-to-end Stop dispatcher proof; the full suite runs it
// End-to-end dispatcher proof for the Stop chain: verify-feature-gate and the
// (now in-process) projection drift check still emit the exact
// {decision:"block"} contract through stop-dispatch.mjs as a REAL child
// process, reconcile-detect still arms its flag, and everything fails OPEN.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { stampFreshness } from "../scripts/feature-verify-record.mjs";
import { resolveHarnessVersion } from "../scripts/harness-status.mjs";
import { colourPng } from "../scripts/lib/reference-stage-fixture.mjs";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { FEATURE_VERIFY } from "../scripts/paths.mjs";
import { dispatch } from "./stop-dispatch.mjs";

// A real HARNESS_NOTICE_FORCE in the shell must not add the forced notice to every spawned Stop.
delete process.env.HARNESS_NOTICE_FORCE;

const HOOKS_DIR = dirname(fileURLToPath(import.meta.url));
const DISPATCHER = join(HOOKS_DIR, "stop-dispatch.mjs");
// The dispatcher now refuses to evaluate a blocking gate unless the hook's installation and the
// analysed tree share an identity (hook-coherence.mjs) — otherwise it would be judging someone
// else's tree with this checkout's logic, which is the false-block incident. A temp fixture is a
// different root, so it must declare THIS harness version to be a legitimate copy of it. The
// mismatch path has its own coverage in stop-boundary.test.mjs.
const HARNESS_VERSION = resolveHarnessVersion(resolve(HOOKS_DIR, "..", ".."));
// Windows can report ENOTEMPTY on a dir whose files a scanner still holds "delete pending" just
// after the child exits; rmSync retries that (and EBUSY/EPERM) instead of failing a passed test.
const RM_OPTS = { recursive: true, force: true, maxRetries: 10, retryDelay: 100 };

function mkTree(files) {
  const tmp = makeTempDir("stop-dispatch-");
  const all = {
    ".playdreams/harness-version.json": JSON.stringify({ version: HARNESS_VERSION }),
    // A finished install: its post-update steps ran, so no daily migration notice is due.
    ".playdreams/var/state/post-steps.json": JSON.stringify({ ok: true, commit: null }),
    // Fresh update check, else the Stop notice launches the detached refresh scheduler on this
    // fixture and it writes var/state during cleanup (ENOTEMPTY no rmSync retry outlasts).
    ".playdreams/var/state/update-check.json": JSON.stringify({
      checkedAt: new Date().toISOString(),
    }),
    ...files,
  };
  for (const [rel, content] of Object.entries(all)) {
    const abs = join(tmp, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
  return tmp;
}

function runDispatcher(tmp, env = {}, payload = {}) {
  return spawnSync(process.execPath, [DISPATCHER], {
    windowsHide: true,
    cwd: tmp,
    input: JSON.stringify(payload),
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

test("verify-feature-gate blocks through the dispatcher (production feature done, no verification)", () => {
  const tmp = mkTree({
    ".playdreams/var/state/scope-state.json": JSON.stringify({
      lane: "production",
      stage: "implementation",
      feature: { id: "f1", status: "done" },
      engine: { engine: "godot" },
    }),
  });
  try {
    const r = runDispatcher(tmp, { GODOT_BIN: join(tmp, "fake-godot.exe") });
    assert.equal(r.status, 0, "Stop hooks exit 0; the JSON carries the block");
    const payload = JSON.parse(r.stdout);
    assert.equal(payload.decision, "block");
    assert.match(payload.reason, /verification is incomplete/);
  } finally {
    rmSync(tmp, RM_OPTS);
  }
});

test("projection drift blocks through the dispatcher (canonical skill with no projection)", () => {
  const tmp = mkTree({
    ".playdreams/skills/foo/SKILL.md": "---\nname: foo\n---\nbody\n",
  });
  try {
    const r = runDispatcher(tmp);
    assert.equal(r.status, 0);
    const payload = JSON.parse(r.stdout);
    assert.equal(payload.decision, "block");
    assert.match(payload.reason, /out of sync/);
    assert.match(payload.reason, /projection-build\.mjs/);
    // EVIDENCE-BEARING: the block names the root it judged, the harness version, and the diffs.
    assert.match(payload.reason, /Root: /);
    assert.match(payload.reason, new RegExp(`harness v${HARNESS_VERSION.replace(/\./g, "\\.")}`));
    assert.match(payload.reason, /Drift \(\d+\): .*\.claude\/skills\/foo\/SKILL\.md/);
  } finally {
    rmSync(tmp, RM_OPTS);
  }
});

test("reconcile-detect arms its flag through the dispatcher (fresh capture, no pending)", () => {
  const tmp = mkTree({ "screenshots/shot.png": "png-bytes" });
  try {
    const r = runDispatcher(tmp);
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "", "no block JSON on a clean turn");
    assert.ok(
      existsSync(join(tmp, ".playdreams/var/state/reconcile-pending")),
      "reconcile-pending flag armed",
    );
  } finally {
    rmSync(tmp, RM_OPTS);
  }
});

test("clean empty project: no block, exit 0 (fail open end-to-end)", () => {
  const tmp = mkTree({});
  try {
    const r = runDispatcher(tmp);
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "");
  } finally {
    rmSync(tmp, RM_OPTS);
  }
});

// In-process: per-core fail-open + first-block-wins ordering.
test("dispatch(): a throwing core is skipped; verify block wins over drift", () => {
  const boom = () => {
    throw new Error("boom");
  };
  // every core crashes -> no block
  const r1 = dispatch({ cwd: ".", reconcileFn: boom, verifyFn: boom, driftFn: boom });
  assert.equal(r1.block, false);
  // verify blocks first even when drift would too
  const r2 = dispatch({
    cwd: ".",

    reconcileFn: () => ({ armed: false }),
    verifyFn: () => ({ block: true, payload: { decision: "block", reason: "verify" } }),
    driftFn: () => ["differs: x"],
  });
  assert.equal(r2.gate, "verify-feature");
  // drift blocks when verify passes
  const r3 = dispatch({
    cwd: ".",

    reconcileFn: () => ({ armed: false }),
    verifyFn: () => ({ block: false }),
    driftFn: () => ["stale: y"],
  });
  assert.equal(r3.gate, "projection-drift");
  assert.equal(r3.payload.decision, "block");
});

// LOOP GUARD. Claude Code's Stop payload carries `stop_hook_active`, documented as: "stop_hook_active
// is true when Claude Code is already continuing as a result of a stop hook. Check this value or
// process the transcript to prevent Claude Code from running indefinitely." Both our Stop gates
// (verify-feature, projection-drift) return {"decision":"block"}, so an unmet condition could block →
// continue → block forever. The flag exists precisely to break that; we now read it.
test("dispatch(): stop_hook_active stands the gate down instead of blocking again", () => {
  const blocking = {
    cwd: ".",

    reconcileFn: () => ({ armed: false }),
    verifyFn: () => ({
      block: true,
      payload: { decision: "block", reason: "verify" },
      featureId: "f1",
    }),
    driftFn: () => [],
  };
  // Baseline: without the flag it blocks (the gate is real, not disabled).
  const blocked = dispatch({ ...blocking, stopHookActive: false });
  assert.equal(blocked.block, true);
  assert.equal(blocked.gate, "verify-feature");

  // With the flag: the turn is allowed to end, and WHICH gate stood down is reported so the
  // operator sees a deliberate stand-down rather than a silent pass.
  const stoodDown = dispatch({ ...blocking, stopHookActive: true });
  assert.equal(stoodDown.block, false);
  assert.equal(stoodDown.stoodDown, true);
  assert.equal(stoodDown.gate, "verify-feature");
  assert.equal(stoodDown.featureId, "f1");
});

test("dispatch(): stop_hook_active also stands down the drift gate, and is inert on a clean turn", () => {
  const stoodDown = dispatch({
    cwd: ".",

    stopHookActive: true,
    reconcileFn: () => ({ armed: false }),
    verifyFn: () => ({ block: false }),
    driftFn: () => ["differs: x"],
  });
  assert.equal(stoodDown.block, false);
  assert.equal(stoodDown.stoodDown, true);
  assert.equal(stoodDown.gate, "projection-drift");

  // A turn that wouldn't have blocked anyway is not reported as a stand-down.
  const clean = dispatch({
    cwd: ".",

    stopHookActive: true,
    reconcileFn: () => ({ armed: false }),
    verifyFn: () => ({ block: false }),
    driftFn: () => [],
  });
  assert.equal(clean.block, false);
  assert.ok(!clean.stoodDown, "a clean turn is not a stand-down");
});

test("stop_hook_active suppresses the block JSON end-to-end, with a stderr note", () => {
  const files = {
    ".playdreams/var/state/scope-state.json": JSON.stringify({
      lane: "production",
      stage: "implementation",
      feature: { id: "f1", status: "done" },
      engine: { engine: "godot" },
    }),
  };
  const env = {};
  // Same tree that blocks in the first test in this file.
  const blocking = mkTree(files);
  try {
    const first = runDispatcher(blocking, { GODOT_BIN: join(blocking, "fake-godot.exe") }, {});
    assert.equal(JSON.parse(first.stdout).decision, "block", "sanity: this tree blocks");

    const second = runDispatcher(
      blocking,
      { GODOT_BIN: join(blocking, "fake-godot.exe"), ...env },
      { stop_hook_active: true },
    );
    assert.equal(second.status, 0);
    assert.equal(
      second.stdout,
      "",
      "no block JSON when Claude is already continuing from a Stop hook",
    );
    assert.match(second.stderr, /stop_hook_active/);
    assert.match(second.stderr, /verify-feature/);
  } finally {
    rmSync(blocking, RM_OPTS);
  }
});

// A crashed gate check must still fail OPEN (never trap the session) but must no longer be SILENT:
// `crashes` carries what died so the entrypoint can print it. Before this, "the gate passed" and
// "the gate died" were the same observation — that is how a mixed-version SyntaxError once retired
// the projection-drift gate for a whole update cycle with nothing surfaced.
import { dispatch as dispatchStop } from "./stop-dispatch.mjs";

test("a crashed gate fails open AND is recorded, not swallowed", () => {
  const boom = () => {
    throw new Error("BOOM");
  };
  const r = dispatchStop({
    cwd: ".",

    env: {},
    reconcileFn: () => {},
    verifyFn: boom,
    driftFn: () => [],
  });
  assert.equal(r.block, false, "a crashed gate must never block the turn");
  assert.deepEqual(
    r.crashes.map((c) => c.gate),
    ["verify-feature"],
  );
  assert.match(r.crashes[0].message, /BOOM/);
});

test("every crashed check is recorded independently, and a clean run records none", () => {
  const boom = (name) => () => {
    throw new Error(name);
  };
  const all = dispatchStop({
    cwd: ".",

    env: {},
    reconcileFn: boom("R"),
    verifyFn: boom("V"),
    driftFn: boom("D"),
  });
  assert.deepEqual(
    all.crashes.map((c) => c.gate),
    ["reconcile-detect", "verify-feature", "projection-drift"],
  );
  assert.equal(all.block, false);

  const clean = dispatchStop({
    cwd: ".",

    env: {},
    reconcileFn: () => {},
    verifyFn: () => ({ block: false }),
    driftFn: () => [],
  });
  assert.deepEqual(clean.crashes, [], "a healthy run must report no crashes");
});

test("dispatch(): a passing verify gate's warning surfaces as a notice (never a block)", () => {
  const r = dispatch({
    cwd: ".",

    reconcileFn: () => {},
    verifyFn: () => ({
      block: false,
      warning: "art gate: baseline taken over uncommitted UI changes: x",
    }),
    balancingFn: () => ({ block: false }),
    teardownFn: () => ({}),
    driftFn: () => [],
  });
  assert.equal(r.block, false);
  assert.match(r.notice, /baseline taken over uncommitted UI changes/);
});

// A feature the owner closed without proof, through the same two real entries.
for (const hook of ["stop-dispatch.mjs", "verify-feature-gate.mjs"])
  test(`${hook}: "done, not verified" warns; a new kind of failure stops the turn once`, () => {
    const state = {
      lane: "production",
      stage: "implementation",
      feature: { id: "f1", status: "done" },
      engine: { engine: "godot" },
      verifyOverrides: [
        {
          feature: "f1",
          round: null,
          codeVersion: null,
          findings: ["smoke:missing", "tests:missing", "capture:missing"],
          reason: "Ship it.",
          at: "2026-12-24T00:00:00.000Z",
        },
      ],
    };
    const tmp = mkTree({
      ".playdreams/config.json": JSON.stringify({ engine: "godot", gameDir: "." }),
      ".playdreams/var/state/scope-state.json": JSON.stringify(state),
      "project.godot": "[application]\n",
    });
    const stop = () => {
      const r = spawnSync(process.execPath, [join(HOOKS_DIR, hook)], {
        windowsHide: true,
        cwd: tmp,
        input: "{}",
        encoding: "utf8",
        env: { ...process.env, GODOT_BIN: process.execPath },
      });
      return { blocked: r.stdout.includes('"decision":"block"'), text: r.stdout + r.stderr };
    };
    try {
      const closed = stop();
      assert.equal(closed.blocked, false);
      assert.match(closed.text, /f1 is done, not verified/);
      const smoke = stampFreshness({ ok: false }, { featureId: "f1", root: tmp });
      writeFileSync(join(tmp, FEATURE_VERIFY), JSON.stringify({ smoke }));
      const first = stop();
      assert.equal(first.blocked, true);
      assert.match(first.text, /new problem/);
      assert.equal(stop().blocked, false);
    } finally {
      rmSync(tmp, RM_OPTS);
    }
  });

// Outdated proof, through the real hook processes: the dispatcher, and the gate's own entry (projects
// with customized settings still call it directly).
for (const hook of ["stop-dispatch.mjs", "verify-feature-gate.mjs"])
  test(`${hook}: outdated proof blocks once per code version; stop_hook_active does not spend it`, () => {
    const tmp = mkTree({
      ".playdreams/config.json": JSON.stringify({ engine: "godot", gameDir: "." }),
      ".playdreams/var/state/scope-state.json": JSON.stringify({
        lane: "production",
        stage: "done",
        feature: { id: "f1", status: "done" },
        engine: { engine: "godot" },
      }),
      "project.godot": "[application]\n",
      "main.gd": "extends Node\n",
      "shots/cap.png": colourPng(1),
    });
    const pngPath = join(tmp, "shots", "cap.png");
    const stamp = (r) => stampFreshness(r, { featureId: "f1", root: tmp, pngPath });
    const smoke = stamp({ ok: true });
    writeFileSync(
      join(tmp, FEATURE_VERIFY),
      JSON.stringify({ smoke, tests: smoke, capture: stamp({ pngPath }) }),
    );
    const stop = (active) => {
      const r = spawnSync(process.execPath, [join(HOOKS_DIR, hook)], {
        windowsHide: true,
        cwd: tmp,
        input: JSON.stringify({ stop_hook_active: active }),
        encoding: "utf8",
        env: { ...process.env, GODOT_BIN: join(tmp, "fake-godot.exe") },
      });
      assert.equal(r.status, 0);
      return { blocked: r.stdout.includes('"decision":"block"'), text: r.stdout + r.stderr };
    };
    const ALREADY = /NOT verified on the current code/;
    try {
      assert.equal(stop(false).blocked, false, "control: the proof matches the code");
      writeFileSync(join(tmp, "main.gd"), "extends Node2D\n");
      const first = stop(false);
      assert.equal(first.blocked, true);
      assert.match(first.text, /proof is outdated/);
      const second = stop(true); // Claude ends the turn again, code unchanged
      assert.equal(second.blocked, false);
      assert.match(second.text, ALREADY);
      const nextTurn = stop(false);
      assert.equal(nextTurn.blocked, false, "the same code never blocks twice");
      assert.match(nextTurn.text, ALREADY);
      // Edited while Claude was continuing after a block: stood down, and not spent.
      writeFileSync(join(tmp, "main.gd"), "extends Node3D\n");
      const stoodDown = stop(true);
      assert.equal(stoodDown.blocked, false);
      assert.match(stoodDown.text, /standing down/);
      assert.equal(stop(false).blocked, true, "the new code still gets its one block");
      assert.equal(stop(false).blocked, false);
    } finally {
      rmSync(tmp, RM_OPTS);
    }
  });

// The skill-draft gate: an approved skill gap with no draft blocks ONCE, after the drift gate.
const passing = {
  cwd: ".",

  reconcileFn: () => {},
  verifyFn: () => ({ block: false }),
  balancingFn: () => ({ block: false }),
  teardownFn: () => ({}),
  driftFn: () => [],
};

test("dispatch(): the skill-draft gate blocks through decide() as gate skill-draft", () => {
  const r = dispatch({
    ...passing,
    skillDraftFn: () => ({
      block: true,
      gapId: "G-1",
      payload: { decision: "block", reason: "x" },
    }),
  });
  assert.equal(r.block, true);
  assert.equal(r.gate, "skill-draft");
  assert.equal(r.featureId, "G-1");
});

test("dispatch(): stop_hook_active stands the skill-draft gate down", () => {
  const r = dispatch({
    ...passing,
    stopHookActive: true,
    skillDraftFn: () => ({ block: true, payload: {} }),
  });
  assert.equal(r.block, false);
  assert.equal(r.stoodDown, true);
});

test("dispatch(): a crashing skill-draft gate fails open and is recorded", () => {
  const r = dispatch({
    ...passing,
    skillDraftFn: () => {
      throw new Error("boom");
    },
  });
  assert.equal(r.block, false);
  assert.deepEqual(
    r.crashes.map((c) => c.gate),
    ["skill-draft"],
  );
});

test("Stop does no art work: new art prints no [art] line and no registry is written", () => {
  const tmp = mkTree({ "art/hero.png": "png-bytes", ".playdreams/var/figma-review/f.png": "x" });
  try {
    const r = runDispatcher(tmp);
    assert.equal(r.status, 0);
    assert.doesNotMatch(r.stdout, /\[art\]/);
    assert.equal(existsSync(join(tmp, ".playdreams/var/art/registry")), false, "no scan ran");
  } finally {
    rmSync(tmp, RM_OPTS);
  }
});

// Every module the Stop process can load — static imports and the lazy import()s — never reaches
// the art scanner or the art notice: the art module costs Stop nothing, not even its load.
test("the Stop dispatcher's module graph never loads the art scanner", () => {
  const seen = new Set();
  const walk = (file) => {
    if (seen.has(file) || !existsSync(file)) return;
    seen.add(file);
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(/(?:from\s+|import\s*\(\s*)"(\.{1,2}\/[^"]+\.mjs)"/g))
      walk(resolve(dirname(file), m[1]));
  };
  walk(DISPATCHER);
  const art = [...seen].filter((f) =>
    /art-registry-(scan|gate|refresh)|art-stop-dispatch/.test(f.replaceAll("\\", "/")),
  );
  assert.deepEqual(art, []);
  assert.ok(seen.size > 5, "the walk followed the dispatcher's imports");
});
