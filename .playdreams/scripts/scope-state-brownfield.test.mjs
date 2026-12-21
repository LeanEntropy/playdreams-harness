import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  adoptBrownfield,
  canSelectEngine,
  GateError,
  initState,
  resolveEngineGate,
  setStage,
  stampGate,
} from "./scope-state.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "scope-state.mjs");

// Brownfield onboarding (/install-to-existing-game -> /setup-game) inverts two of the greenfield
// gate prerequisites: the engine is a DETECTED FACT (resolved before any design) and Gates A/B are
// captured RETROACTIVELY. These cases pin the fix that makes that sequence run without throwing,
// while keeping A-before-B enforced and NEVER auto-approving a gate.

test("adoptBrownfield resolves the DETECTED engine without a stamped B_gdd (greenfield would throw)", () => {
  const now = () => "2026-09-20T00:00:00.000Z";
  const s = initState({ mode: "import" }, now);
  // Greenfield engine resolution refuses this exact state.
  assert.throws(() => resolveEngineGate(s, "unity", "6", now), GateError);
  const next = adoptBrownfield(
    s,
    { engine: "unity", engineVersion: "6", gameDirMode: "subdir" },
    now,
  );
  assert.equal(next.engine.engineGate, "resolved");
  assert.equal(next.engine.engine, "unity");
  assert.equal(next.engine.engineVersion, "6");
  assert.equal(next.intake, "import");
});

test("adoptBrownfield STAMPS NO GATE — A and B stay pending (no auto-approval)", () => {
  const s = adoptBrownfield(
    initState({ mode: "import" }, () => "t"),
    { engine: "godot", engineVersion: "4.7", gameDirMode: "repo-root" },
    () => "t",
  );
  assert.equal(s.gates.A_artDirection.status, "pending");
  assert.equal(s.gates.B_gdd.status, "pending");
});

test("adoptBrownfield requires the detected engine and is pure", () => {
  const s = initState({ mode: "import" }, () => "t");
  assert.throws(() => adoptBrownfield(s, {}, () => "t"), GateError);
  const next = adoptBrownfield(
    s,
    { engine: "godot", engineVersion: "4.7", gameDirMode: "repo-root" },
    () => "t2",
  );
  assert.equal(s.engine.engineGate, "pending", "input not mutated");
  assert.equal(next.engine.engineGate, "resolved");
});

test("full brownfield sequence runs without throwing: init(import) -> adopt engine -> A (skip) -> B (approve)", () => {
  const now = () => "2026-09-20T00:00:00.000Z";
  let s = initState({ mode: "import" }, now);
  s = adoptBrownfield(s, { engine: "godot", engineVersion: "4.7", gameDirMode: "repo-root" }, now);
  // Gate A satisfied with the user at the ethos touchpoint — a recorded skip, not an approval.
  s = stampGate(s, "A_artDirection", now, {
    variant: "skipped-by-user",
    notes: "art captured retroactively from existing art",
  });
  // Gate B now stampable — the A-before-B precondition is legitimately satisfied.
  s = stampGate(s, "B_gdd", now);
  assert.equal(s.gates.A_artDirection.status, "skipped-by-user");
  assert.equal(s.gates.B_gdd.status, "approved");
  // And C is reachable once B exists (engine already resolved).
  s = stampGate(s, "C_readiness", now);
  assert.equal(s.gates.C_readiness.status, "approved");
});

test("A-before-B is STILL enforced on the brownfield path (B before A throws)", () => {
  const now = () => "t";
  const s = adoptBrownfield(
    initState({ mode: "import" }, now),
    { engine: "godot", engineVersion: "4.7", gameDirMode: "repo-root" },
    now,
  );
  assert.throws(() => stampGate(s, "B_gdd", now), GateError);
});

test("brownfield C-before-B throws — the early engine resolve does not open a C-before-GDD hole", () => {
  const now = () => "t";
  let s = adoptBrownfield(
    initState({ mode: "import" }, now),
    { engine: "godot", engineVersion: "4.7", gameDirMode: "repo-root" },
    now,
  );
  s = stampGate(s, "A_artDirection", now, { variant: "skipped-by-user" });
  // Engine is resolved but B is not stamped — C must still refuse.
  assert.throws(() => stampGate(s, "C_readiness", now), /requires Gate B/);
});

test("greenfield gate discipline is UNCHANGED (resolveEngineGate before B still throws)", () => {
  const now = () => "t";
  const s = initState({}, now); // scratch, production
  assert.throws(() => resolveEngineGate(s, "godot", "4.7", now), GateError);
  // and the greenfield happy path is untouched
  let g = stampGate(s, "A_artDirection", now);
  g = stampGate(g, "B_gdd", now);
  g = resolveEngineGate(g, "godot", "4.7", now);
  g = stampGate(g, "C_readiness", now);
  assert.equal(g.gates.C_readiness.status, "approved");
});

// --- canSelectEngine: /select-engine precheck as code, not command-doc prose ---

test("canSelectEngine: greenfield requires B_gdd; brownfield/resolved/prototype do not", () => {
  const now = () => "t";
  const greenfield = initState({}, now);
  assert.equal(canSelectEngine(greenfield), false, "greenfield without B STOPs");
  assert.equal(
    canSelectEngine(stampGate(stampGate(greenfield, "A_artDirection", now), "B_gdd", now)),
    true,
  );

  const brownfield = adoptBrownfield(
    initState({ mode: "import" }, now),
    { engine: "godot", engineVersion: "4.7", gameDirMode: "repo-root" },
    now,
  );
  assert.equal(canSelectEngine(brownfield), true, "import posture passes without a stamped B");

  const proto = initState({ lane: "prototype" }, now);
  assert.equal(canSelectEngine(proto), true, "prototype lane never gated the engine on B");

  assert.equal(canSelectEngine(null), false, "no ledger cannot select");
});

// --- terra review fixes ---

// Finding 3 (the gate-integrity one): the canSelectEngine relaxation + early engine resolve must NOT
// let a PRODUCTION brownfield reach IMPLEMENTATION without Gate B. Implementation is gated on
// C_readiness (setStage), and C requires B — so B is enforced downstream, transitively via C.
test("finding3: import + engine resolved + B pending is REJECTED at the implementation entrypoint", () => {
  const now = () => "t";
  const s = adoptBrownfield(
    initState({ mode: "import" }, now),
    { engine: "godot", engineVersion: "4.7", gameDirMode: "repo-root" },
    now,
  );
  // Engine is resolved, but neither B nor C is stamped. Implementation must refuse.
  assert.throws(() => setStage(s, "implementation", now), /before Gate C/);
  // And C itself cannot be reached without B, so there is no way around it.
  assert.throws(() => stampGate(s, "C_readiness", now), /requires Gate B/);
});

// Finding 2 (parity): adoptBrownfield and resolveEngineGate must write an IDENTICAL engine record,
// differing only in the precondition each enforces (not in the object they produce).
test("finding2: adoptBrownfield's engine record is identical to resolveEngineGate's", () => {
  const now = () => "2026-09-20T00:00:00.000Z";
  // Greenfield path to a resolved engine (A -> B -> resolveEngineGate).
  let green = initState({}, now);
  green = stampGate(green, "A_artDirection", now);
  green = stampGate(green, "B_gdd", now);
  green = resolveEngineGate(green, "unity", "6", now);
  // Brownfield path to a resolved engine (adopt, same engine/version/clock).
  const brown = adoptBrownfield(
    initState({ mode: "import" }, now),
    { engine: "unity", engineVersion: "6", gameDirMode: "subdir" },
    now,
  );
  assert.deepEqual(brown.engine, green.engine, "same shape, same values, same resolvedAt");
});

// Finding 1 (parity check at the pure layer): a missing engine is a hard error, never a default.
test("finding1: adoptBrownfield throws on a missing engine (no godot default)", () => {
  const s = initState({ mode: "import" }, () => "t");
  assert.throws(() => adoptBrownfield(s, {}, () => "t"), /requires the detected engine/);
  assert.throws(() => adoptBrownfield(s, { engineVersion: "4.7" }, () => "t"), GateError);
});

// Finding 1 (the actual bug): the CLI must NOT silently default the DETECTED engine to godot. Without
// --engine it exits nonzero with usage and records nothing (the guard runs before any state write).
test("finding1 CLI: adopt-brownfield without --engine exits nonzero and records no engine", async () => {
  const { runCli } = await import("./scope-state-cli.mjs");
  const realExit = process.exit;
  const realErr = console.error;
  let code = null;
  let msg = "";
  process.exit = (c) => {
    code = c;
    throw new Error("__exit__");
  };
  console.error = (m) => {
    msg += String(m);
  };
  try {
    await runCli(["adopt-brownfield", "--version", "4.7"]);
  } catch (e) {
    if (e.message !== "__exit__") throw e;
  } finally {
    process.exit = realExit;
    console.error = realErr;
  }
  assert.equal(code, 2, "missing --engine is a nonzero exit, not a silent godot default");
  assert.match(msg, /requires --engine/);
});

// Finding (b): Gate B satisfied via approved-with-notes (not just skipped) then C is stampable.
test("brownfield: B via approved-with-notes satisfies A-before-B, then C is stampable", () => {
  const now = () => "t";
  let s = adoptBrownfield(
    initState({ mode: "import" }, now),
    { engine: "godot", engineVersion: "4.7", gameDirMode: "repo-root" },
    now,
  );
  s = stampGate(s, "A_artDirection", now, {
    variant: "approved-with-notes",
    notes: "art-ethos.md",
  });
  s = stampGate(s, "B_gdd", now, {
    variant: "approved-with-notes",
    notes: "GDD extracted retroactively",
  });
  assert.equal(s.gates.B_gdd.status, "approved-with-notes");
  s = stampGate(s, "C_readiness", now);
  assert.equal(s.gates.C_readiness.status, "approved");
  // and now implementation is reachable
  s = setStage(s, "implementation", now);
  assert.equal(s.stage, "implementation");
});

// Existing-game install plan, Task 1: placement must be RECORDED before brownfield adoption. An
// unset gameDirMode reads identically to a deliberate repo-root, so adoption refuses it and names
// the command that records the choice.
test("adoptBrownfield REFUSES while the game's placement (gameDirMode) is unrecorded", () => {
  const s = initState({ mode: "import" }, () => "t");
  for (const gameDirMode of [undefined, "unset", "nonsense"]) {
    assert.throws(
      () => adoptBrownfield(s, { engine: "godot", engineVersion: "4.7", gameDirMode }, () => "t"),
      (e) => e instanceof GateError && /game-dir\.mjs --set/.test(e.message),
      `gameDirMode=${gameDirMode} must refuse with the fix command`,
    );
  }
  for (const gameDirMode of ["repo-root", "subdir"]) {
    const next = adoptBrownfield(
      s,
      { engine: "godot", engineVersion: "4.7", gameDirMode },
      () => "t",
    );
    assert.equal(next.engine.engineGate, "resolved", `${gameDirMode} adopts`);
  }
});

test("adoptBrownfieldAt reads the placement from the project's config (the CLI path)", async () => {
  const { adoptBrownfieldAt } = await import("./lib/brownfield-adopt.mjs");
  const { mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { makeTempDir } = await import("./lib/test-tmp.mjs");
  const dir = makeTempDir("adopt-at-");
  try {
    const s = initState({ mode: "import" }, () => "t");
    const opts = { engine: "godot", engineVersion: "4.7" };
    assert.throws(() => adoptBrownfieldAt(dir, s, opts, () => "t"), GateError, "no config");
    mkdirSync(join(dir, ".playdreams"), { recursive: true });
    const cfg = { engine: "godot", gameDir: ".", gameDirMode: "repo-root" };
    writeFileSync(join(dir, ".playdreams", "config.json"), JSON.stringify(cfg));
    assert.equal(adoptBrownfieldAt(dir, s, opts, () => "t").engine.engineGate, "resolved");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- engine version: a minimum, never a maximum ---

test("resolveEngineGate accepts a forward godot version (4.8)", () => {
  const now = () => "t";
  let g = stampGate(initState({}, now), "A_artDirection", now);
  g = stampGate(g, "B_gdd", now);
  g = resolveEngineGate(g, "godot", "4.8", now);
  assert.equal(g.engine.engineVersion, "4.8");
  assert.equal(g.engine.engineGate, "resolved");
});

test("adoptBrownfield refuses a below-floor version and an unparseable one; a missing one is allowed", () => {
  const now = () => "t";
  const s = initState({ mode: "import" }, now);
  assert.throws(
    () => adoptBrownfield(s, { engine: "godot", engineVersion: "4.5", gameDirMode: "subdir" }, now),
    (e) => e instanceof GateError && /below the godot minimum 4\.6/.test(e.message),
  );
  // Review H2: an unparseable version is no longer let through silently.
  assert.throws(
    () => adoptBrownfield(s, { engine: "godot", engineVersion: "4.x", gameDirMode: "subdir" }, now),
    (e) =>
      e instanceof GateError &&
      /"4\.x" is not a concrete godot version — omit --version/.test(e.message),
  );
  const next = adoptBrownfield(s, { engine: "godot", gameDirMode: "subdir" }, now);
  assert.equal(next.engine.engineGate, "resolved");
});

// Review H2: the legacy shapes classify below the floor, so neither resolver records them.
test("both engine resolvers refuse the legacy below-floor shapes (Unity years, 5.x; Godot 3.x, 4.5.1)", () => {
  const now = () => "t";
  let g = stampGate(initState({}, now), "A_artDirection", now);
  g = stampGate(g, "B_gdd", now);
  const s = initState({ mode: "import" }, now);
  const cases = [
    ["unity", "2022.3"],
    ["unity", "2021.3.5f1c1"],
    ["unity", "5.6.7f1"],
    ["godot", "3.x"],
    ["godot", "3"],
    ["godot", "4.5.1"],
  ];
  for (const [engine, v] of cases) {
    const below = (e) => e instanceof GateError && /below the \w+ minimum/.test(e.message);
    assert.throws(() => resolveEngineGate(g, engine, v, now), below, `resolve ${engine} ${v}`);
    assert.throws(
      () => adoptBrownfield(s, { engine, engineVersion: v, gameDirMode: "subdir" }, now),
      below,
      `adopt ${engine} ${v}`,
    );
  }
});

test("scope-state CLI: resolve-engine --version 2022.3 exits nonzero and writes nothing", () => {
  const dir = makeTempDir("ss-cli-floor-");
  const state = join(dir, ".playdreams", "var", "state", "scope-state.json");
  mkdirSync(dirname(state), { recursive: true });
  let g = stampGate(
    initState({}, () => "t"),
    "A_artDirection",
    () => "t",
  );
  g = stampGate(g, "B_gdd", () => "t");
  writeFileSync(state, JSON.stringify(g));
  const before = readFileSync(state, "utf8");
  const r = spawnSync(
    process.execPath,
    [CLI, "resolve-engine", "--engine", "unity", "--version", "2022.3"],
    { cwd: dir, encoding: "utf8", windowsHide: true },
  );
  assert.notEqual(r.status, 0, r.stdout);
  assert.match(r.stderr, /below the unity minimum 6/);
  assert.equal(readFileSync(state, "utf8"), before);
});
