import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { EngineUnknownError } from "./reference-engine-adapter.mjs";
import {
  declaredRoots,
  denialProbe,
  isolationVerdict,
  MODES,
  probeMarker,
  selfTest,
} from "./reference-isolation.mjs";
import { initState } from "./scope-state.mjs";

const none = () => false;
const all = () => true;

// ── terra #6: the denial probe's marker resolves STRICTLY — no Godot fallback on a pending gate ──
function tmpProject({ engine, gate }) {
  const root = makeTempDir("iso-marker-");
  mkdirSync(join(root, ".playdreams/var/state"), { recursive: true });
  writeFileSync(
    join(root, ".playdreams/config.json"),
    JSON.stringify({ engine, gameDir: "Game", gameDirMode: "subdir" }),
  );
  const s = initState({ name: "R", mode: "reference", lane: "production" });
  s.engine = { engineGate: gate, engine };
  writeFileSync(join(root, ".playdreams/var/state/scope-state.json"), JSON.stringify(s));
  return root;
}

test("probeMarker returns the resolved engine's marker and refuses a pending gate (no project.godot fallback)", () => {
  const web = tmpProject({ engine: "web", gate: "resolved" });
  assert.equal(probeMarker(web), "package.json", "a resolved web project probes its own marker");
  rmSync(web, { recursive: true, force: true });

  // Fresh reference project: initState pre-seeds engine "godot"; the OLD reader fell back to the
  // "project.godot" marker, attesting isolation over an engine layout no one had chosen. Now it throws.
  const fresh = tmpProject({ engine: "godot", gate: "pending" });
  assert.throws(() => probeMarker(fresh), EngineUnknownError);
  rmSync(fresh, { recursive: true, force: true });
});

// ── the self-test reports the mode the machine is ACTUALLY in ────────────────
// The mode is named for what was actually observed. `absent` claimed the reference was not
// on the machine; nothing here searched for it, and no check of this shape could.
test("no declared roots is NO-DECLARED-ROOT-PRESENT, and its strength is undetermined", () => {
  const s = selfTest({ env: {}, exists: none });
  assert.equal(s.mode, "no-declared-root-present");
  assert.equal(s.strength, "undetermined");
  assert.match(s.checked.join(" "), /PLAYDREAMS_REFERENCE_ROOTS is unset/);
  assert.match(s.note, /does NOT establish that the reference is absent from the machine/);
});

test("declared roots that do not exist here reads the same, and says only that", () => {
  const s = selfTest({ env: { PLAYDREAMS_REFERENCE_ROOTS: "/nope" }, exists: none });
  assert.equal(s.mode, "no-declared-root-present");
  assert.equal(s.rootsDeclared, 1);
  assert.equal(s.rootsPresent, 0);
  assert.match(s.checked.join(" "), /none present on disk/);
  assert.match(s.note, /an undeclared copy elsewhere on the machine would not be found by it/);
});

// The honest half: when the reference IS here, the record must say speed-bump.
const denies = () => ({
  probed: true,
  denied: true,
  detail: "the installed hook DENIED a read of a protected path",
});
const allows = () => ({
  probed: true,
  denied: false,
  detail: "the installed hook ALLOWED a read of a protected path — declared but not armed",
});

test("roots present is PROTECTED-ROOTS, and it is recorded as a SPEED BUMP, never a boundary", () => {
  const s = selfTest({ env: { PLAYDREAMS_REFERENCE_ROOTS: "/ref" }, exists: all, probe: denies });
  assert.equal(s.mode, "protected-roots");
  assert.equal(s.strength, "speed-bump");
  assert.match(s.note, /not a capability boundary/);
  assert.match(s.note, /node -e, a child process, git plumbing, a symlink or an MCP server/);
  assert.match(s.note, /decidable control is the leakage canary over builder OUTPUT/);
});

test("the supervisor session is recorded distinctly from the builder's", () => {
  const env = { PLAYDREAMS_REFERENCE_ROOTS: "/ref", PLAYDREAMS_REFERENCE_ACCESS: "1" };
  assert.equal(selfTest({ env, exists: all }).supervisorSession, true);
  assert.equal(
    selfTest({ env: { PLAYDREAMS_REFERENCE_ROOTS: "/ref" }, exists: all }).supervisorSession,
    false,
  );
});

test("multiple roots are split on the platform's path delimiter", () => {
  const env = { PLAYDREAMS_REFERENCE_ROOTS: ["/a", "/b"].join(delimiter) };
  assert.equal(declaredRoots(env).length, 2);
  assert.deepEqual(declaredRoots({}), []);
});

// ── the verdict ──────────────────────────────────────────────────────────────
test("FIRES: no record at all — isolation was never recorded", () => {
  const v = isolationVerdict(null, selfTest({ env: {}, exists: none }));
  assert.equal(v.ok, false);
  assert.match(v.problems[0], /never recorded at intake/);
});

test("PASSES: a record that still describes this machine", () => {
  const live = selfTest({ env: {}, exists: none });
  const v = isolationVerdict({ ...live, at: "2026-08-11T00:00:00.000Z" }, live);
  assert.deepEqual(v.problems, []);
});

// A stale isolation claim reads as a current one — the whole reason to re-check.
test("FIRES: the reference appeared after the record was written", () => {
  const recorded = { ...selfTest({ env: {}, exists: none }), at: "2026-08-11T00:00:00.000Z" };
  const live = selfTest({ env: { PLAYDREAMS_REFERENCE_ROOTS: "/ref" }, exists: all });
  const v = isolationVerdict(recorded, live);
  assert.equal(v.ok, false);
  assert.match(
    v.problems[0],
    /recorded mode "no-declared-root-present" but this machine is now "protected-roots"/,
  );
  assert.match(v.problems[0], /a stale isolation claim reads as a current one/);
});

test("FIRES: a protected-roots record that calls itself a boundary", () => {
  const live = selfTest({ env: { PLAYDREAMS_REFERENCE_ROOTS: "/ref" }, exists: all });
  const v = isolationVerdict(
    { ...live, strength: "boundary", at: "x", supervisorSession: false },
    live,
  );
  assert.equal(v.ok, false);
  assert.match(v.problems.join("\n"), /must not read as one/);
});

// The one session allowed to read the reference cannot vouch for the builder's isolation.
test("FIRES: recorded from the SUPERVISOR session", () => {
  const live = selfTest({
    env: { PLAYDREAMS_REFERENCE_ROOTS: "/ref", PLAYDREAMS_REFERENCE_ACCESS: "1" },
    exists: all,
  });
  const v = isolationVerdict({ ...live, at: "x" }, live);
  assert.equal(v.ok, false);
  assert.match(
    v.problems.join("\n"),
    /cannot be attested from the one session allowed to read the reference/,
  );
});

test("FIRES: a record with no timestamp or an unknown mode", () => {
  const live = selfTest({ env: {}, exists: none });
  assert.match(isolationVerdict({ mode: "absent" }, live).problems.join(""), /no timestamp/);
  assert.match(
    isolationVerdict({ mode: "airgapped", at: "x" }, live).problems.join(""),
    new RegExp(MODES.join(" | ")),
  );
});

// ── the denial probe (2026-08-11) ───────────────────────────────────────────
// "The hook is armed" was recorded on trust. A declared root the installed hook does not
// actually refuse is a declaration, not a speed bump — and it reads as protection.
test("FIRES: a protected root the hook does NOT deny is refused", () => {
  const live = selfTest({
    env: { PLAYDREAMS_REFERENCE_ROOTS: "/ref" },
    exists: all,
    probe: allows,
  });
  assert.equal(live.probe.denied, false);
  const v = isolationVerdict({ ...live, at: "x", supervisorSession: false }, live);
  assert.equal(v.ok, false);
  assert.match(v.problems.join(" "), /the denial probe did not deny/);
  assert.match(v.problems.join(" "), /a declaration, not a speed bump/);
});

test("FIRES: no probe at all is treated as a probe that did not deny", () => {
  const live = selfTest({ env: { PLAYDREAMS_REFERENCE_ROOTS: "/ref" }, exists: all });
  assert.equal(live.probe.probed, false);
  assert.match(
    isolationVerdict({ ...live, at: "x", supervisorSession: false }, live).problems.join(" "),
    /no denial probe was run/,
  );
});

test("PASSES: a protected root the hook genuinely denies", () => {
  const live = selfTest({
    env: { PLAYDREAMS_REFERENCE_ROOTS: "/ref" },
    exists: all,
    probe: denies,
  });
  assert.deepEqual(
    isolationVerdict({ ...live, at: "x", supervisorSession: false }, live).problems,
    [],
  );
});

test("denialProbe reads the hook's real decision, and survives a throwing hook", () => {
  assert.equal(denialProbe("/ref", () => ({ block: true })).denied, true);
  assert.equal(denialProbe("/ref", () => ({ block: false })).denied, false);
  const boom = denialProbe("/ref", () => {
    throw new Error("nope");
  });
  assert.equal(boom.probed, false);
  assert.match(boom.detail, /could not run/);
});

// ── Arc 2 Task 2.1: Unity regression pin — the probe reads the ENGINE'S OWN marker ─────────────
// A Unity reference probes Unity's project file (ProjectSettings/ProjectVersion.txt); the DEFAULT
// marker stays Godot's project.godot, so a future engine-map change can't silently repoint either.
test("denialProbe probes Unity's ProjectVersion.txt when given it, defaulting to project.godot (Unity pin)", () => {
  let seen;
  const capture = ({ tool_input }) => {
    seen = tool_input.file_path.replaceAll("\\", "/");
    return { block: true };
  };
  // default marker unchanged: project.godot under the probed root
  const g = denialProbe("/ref", capture);
  assert.equal(g.denied, true);
  assert.match(seen, /\/ref\/project\.godot$/);
  // explicit Unity marker: the probe reads Unity's own project file at that path
  const u = denialProbe("/ref", capture, "ProjectSettings/ProjectVersion.txt");
  assert.equal(u.denied, true);
  assert.match(seen, /\/ref\/ProjectSettings\/ProjectVersion\.txt$/);
});
