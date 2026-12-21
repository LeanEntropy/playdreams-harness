import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";
import { EngineUnknownError, producersFor } from "./reference-engine-adapter.mjs";
import {
  buildFingerprint,
  citedClips,
  completionFrom,
  completionVerdict,
  discover,
  enumerationProblems,
  MANIFEST,
  NOT_PRINTED,
  runRoute,
  slotMatcher,
  TEMPLATE,
  templateForProject,
  terminalStatus,
} from "./reference-route.mjs";
import { COMPLETION_CHECKS, REACH_MARKER } from "./reference-vocabulary.mjs";
import { initState } from "./scope-state.mjs";

// A temp project with a config engine and (optionally) a resolved engine gate.
function tmpProject({ engine = "godot", gate = "resolved", gameDir = "Game" } = {}) {
  const root = makeTempDir("route-tmpl-");
  mkdirSync(join(root, ".playdreams/var/state"), { recursive: true });
  writeFileSync(
    join(root, ".playdreams/config.json"),
    JSON.stringify({ engine, gameDir, gameDirMode: "subdir" }),
  );
  const s = initState({ name: "R", mode: "reference", lane: "production" });
  s.engine = { engineGate: gate, engine };
  writeFileSync(join(root, ".playdreams/var/state/scope-state.json"), JSON.stringify(s));
  return root;
}

// ── terra #6: `--template` scaffolds the RESOLVED engine, and never bootstraps Godot ────────────
test("templateForProject follows the resolved engine and refuses a pending engine gate (no Godot bootstrap)", () => {
  const unity = tmpProject({ engine: "unity", gate: "resolved" });
  const t = templateForProject(unity);
  assert.match(JSON.stringify(t), /Assets/, "a resolved Unity project scaffolds a Unity layout");
  rmSync(unity, { recursive: true, force: true });

  // A fresh reference project (engine gate still pending): initState pre-seeds engine "godot", and the
  // OLD `projectEngine(...) ?? "godot"` silently scaffolded a Godot route. It must throw instead.
  const fresh = tmpProject({ engine: "godot", gate: "pending" });
  assert.throws(() => templateForProject(fresh), EngineUnknownError);
  rmSync(fresh, { recursive: true, force: true });
});

const okExec = () => "ok\n";
const failing = (which) => (cmd, argv) => {
  if (argv.join(" ").includes(which)) {
    const e = new Error("boom");
    e.status = 1;
    e.stdout = `[X] ${which} failed\n`;
    throw e;
  }
  return "ok\n";
};

// A project with every declared input present, so a test can remove exactly one.
function project(over = {}) {
  const root = makeTempDir("route-");
  mkdirSync(join(root, "art"), { recursive: true });
  mkdirSync(join(root, "docs"), { recursive: true });
  mkdirSync(join(root, "Game"), { recursive: true });
  // The route resolves the engine from config before it walks anything; without one it STOPS at
  // "engine" (see the dedicated test below). Every fixture is a Godot project rooted at Game/.
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  mkdirSync(join(root, ".playdreams", "var", "state"), { recursive: true });
  writeFileSync(
    join(root, ".playdreams", "config.json"),
    JSON.stringify({ gameDir: "Game", engine: "godot" }),
  );
  // The route requires the engine GATE resolved (terra C1), not the pre-seeded default.
  writeFileSync(
    join(root, ".playdreams", "var", "state", "scope-state.json"),
    JSON.stringify({ mode: "reference", engine: { engineGate: "resolved", engine: "godot" } }),
  );
  const w = (rel, body) => writeFileSync(join(root, rel), body);
  w(
    "slots.json",
    JSON.stringify({
      slots: [{ id: "tile-face-symbol", indexAddressed: true }, { id: "button-icon" }],
    }),
  );
  w("art/tile-face-symbol-00.png", "x");
  w("art/button-icon.png", "x");
  w("art-provenance.json", "{}");
  w("art-face-identity.json", "{}");
  w("icon-role-bindings.json", "{}");
  // A ledger that CITES A CLIP, because that is what a real reference route's ledger does and it
  // is what the `corpus` row keys off. The verifiers themselves are stubbed by `okExec`, so the
  // only field that matters here is the citation's clip: with one, the corpus question has been
  // asked and the row runs; with none it reports UNVERIFIED (proved by its own test below).
  w(
    "measurements.json",
    JSON.stringify({
      schemaVersion: 1,
      measurements: [
        {
          id: "M-001",
          citation: { clip: "clip-01", frame: "f_00300", extraction: "native", fps: 30 },
        },
      ],
    }),
  );
  w("absence-list.json", "{}");
  w("content-roles.json", "{}");
  w("pinned.json", "{}");
  w("capture.png", "x");
  w("Game/main.gd", "extends Node");
  // reference-compare writes this; the route then binds it to the run by hash.
  mkdirSync(join(root, "results"), { recursive: true });
  mkdirSync(join(root, "evidence"), { recursive: true });
  w(
    "results/reference-comparison.json",
    JSON.stringify({
      referenceComparison: {
        status: "PASS",
        screen: "gameplay",
        evidenceDir: "evidence",
        invariants: [],
      },
    }),
  );
  w("docs/GDD.md", "# GDD");
  const route = {
    buildManifest: ["Game", "art", "docs"],
    slots: "slots.json",
    assetsRoot: "art",
    provenance: "art-provenance.json",
    identityManifest: "art-face-identity.json",
    roleBindings: "icon-role-bindings.json",
    measurements: "measurements.json",
    absenceList: "absence-list.json",
    docs: "docs",
    capture: "capture.png",
    contentRoles: "content-roles.json",
    buildRoot: "Game",
    pinnedFrames: "pinned.json",
    screen: "gameplay",
    playerDrivenArgs: ["--run"],
    ...over,
  };
  return { root, route };
}

const ids = (r) => r.checks.map((c) => c.id);

// ── nothing is optional by omission ─────────────────────────────────────────
// "The argument wasn't passed" and "the check passed" must never produce the same colour.
test("FIRES: each undeclared input BLOCKS, naming the field", () => {
  for (const [field, check] of [
    ["capture", "contentRatio"],
    ["contentRoles", "contentRatio"],
    ["buildRoot", "leakageCanary"],
    ["pinnedFrames", "referenceComparison"],
    ["playerDrivenArgs", "playerDriven"],
    ["measurements", "measurements"],
  ]) {
    const { root, route } = project({ [field]: undefined });
    const r = runRoute(route, { root, exec: okExec });
    assert.equal(r.ok, false, field);
    assert.match(
      r.problems.join("\n"),
      new RegExp(`${check}: route\\.[a-zA-Z, .]*${field}`),
      field,
    );
    assert.match(r.problems.join("\n"), /A missing input is a failure, not an N\/A\./);
  }
});

test("FIRES: an undeclared roleBindings is the route's decision, not the file's absence", () => {
  const { root, route } = project({ roleBindings: undefined });
  const r = runRoute(route, { root, exec: okExec });
  assert.equal(r.ok, false);
  assert.match(
    r.problems.join("\n"),
    /the route decides whether roles exist, never the presence of the bindings file itself/,
  );
});

test("PASSES: a fully declared route runs every check", () => {
  const { root, route } = project();
  const r = runRoute(route, { root, exec: okExec });
  assert.deepEqual(r.problems, []);
  assert.equal(r.ok, true);
  for (const id of [
    "measurements",
    "absenceList",
    "artWired",
    "materiality",
    "uiFidelity",
    "corpus",
    "contentRatio",
    "isolation",
    "leakageCanary",
    "gddProvenance",
    "playerDriven",
    "runtimeCapture",
    "referenceComparison",
    "readinessClaims",
  ])
    assert.ok(ids(r).includes(id), `${id} must run`);
  assert.ok(ids(r).includes("perAssetAudit:tile-face-symbol"));
  assert.ok(
    !ids(r).includes("sceneBinding"),
    "the sceneBinding row spawned a library with no entry guard — a permanent PASS, deleted rather than dressed up",
  );
});

// ── the measurement ledger runs first and stops the rest ────────────────────
test("FIRES: a failing measurement ledger halts the route", () => {
  const { root, route } = project();
  const r = runRoute(route, { root, exec: failing("reference-measurements") });
  assert.equal(r.ok, false);
  assert.equal(r.checks[0].id, "measurements", "it must run FIRST");
  assert.match(r.problems.join("\n"), /the rest of the route was NOT run/);
  assert.ok(!ids(r).includes("gddProvenance"), "nothing downstream ran");
});

test("gddProvenance is ALWAYS invoked with --measurements", () => {
  const { root, route } = project();
  const g = runRoute(route, { root, exec: okExec }).checks.find((c) => c.id === "gddProvenance");
  assert.match(
    g.invocation,
    /--measurements/,
    "omitting it silently disables the [observed] id requirement",
  );
});

// ── the engine is resolved before anything is walked ────────────────────────
// The skip set, the fingerprint and the discovery all depend on the engine; an unresolved one
// (no config) must STOP the route rather than default to Godot and fingerprint a guessed tree.
test("FIRES: no engine resolved (no config) STOPS the route at 'engine'", () => {
  const { root, route } = project();
  rmSync(join(root, ".playdreams", "config.json"), { force: true });
  const r = runRoute(route, { root, exec: okExec });
  assert.equal(r.stoppedAt, "engine");
  assert.deepEqual(r.checks, []);
  assert.equal(r.mayClaimVerified, false);
  assert.match(r.problems.join("\n"), /unknown engine/);
});

// terra C1: an UNRESOLVED engine gate stops the route too — a config engine alone is not "resolved".
test("FIRES: an unresolved engine gate STOPS the route at 'engine' (no pre-seeded Godot)", () => {
  const { root, route } = project();
  writeFileSync(
    join(root, ".playdreams", "var", "state", "scope-state.json"),
    JSON.stringify({ mode: "reference", engine: { engineGate: "pending", engine: "godot" } }),
  );
  const r = runRoute(route, { root, exec: okExec });
  assert.equal(r.stoppedAt, "engine");
  assert.match(r.problems.join("\n"), /not "resolved"/);
});

// ── discovery ───────────────────────────────────────────────────────────────
test("slot patterns are exact — `icon` no longer claims `icon_large`", () => {
  const m = slotMatcher({ id: "icon" });
  assert.ok(m("icon.png"));
  assert.ok(m("icon-01.png"));
  assert.ok(!m("icon_large.png"), "a raw startsWith let two slots claim one file");
  assert.ok(slotMatcher({ id: "icon", assetPattern: "icon_large*.png" })("icon_large.png"));
});

test("FIRES: empty discovery stops before any property is tested", () => {
  const { root, route } = project();
  writeFileSync(join(root, "slots.json"), JSON.stringify({ slots: [] }));
  const r = runRoute(route, { root, exec: okExec });
  assert.equal(r.stoppedAt, "enumeration");
  assert.deepEqual(r.checks, []);
  assert.match(r.problems.join("\n"), /declares 0 slots/);
});

test("FIRES: a declared slot whose pattern matches nothing is UNVERIFIED", () => {
  const { root, route } = project();
  writeFileSync(
    join(root, "slots.json"),
    JSON.stringify({ slots: [{ id: "tile-face-symbol" }, { id: "absent-slot" }] }),
  );
  const r = runRoute(route, { root, exec: okExec });
  assert.match(
    r.problems.join("\n"),
    /"absent-slot" is declared but no asset file matches its pattern — UNVERIFIED/,
  );
});

test("the ONE surviving N/A is the real one: nothing index-addressed", () => {
  const { root, route } = project({ identityManifest: undefined });
  writeFileSync(join(root, "slots.json"), JSON.stringify({ slots: [{ id: "button-icon" }] }));
  writeFileSync(join(root, "art/tile-face-symbol-00.png"), "x"); // orphan, removed below
  const clean = project({ identityManifest: undefined });
  writeFileSync(join(clean.root, "slots.json"), JSON.stringify({ slots: [{ id: "button-icon" }] }));
  writeFileSync(join(clean.root, "art/tile-face-symbol-00.png"), "");
  const r = runRoute({ ...clean.route, assetsRoot: "art" }, { root: clean.root, exec: okExec });
  const na = r.notApplicable.find((n) => n.id === "identityManifest");
  assert.ok(na && na.blocks === false, "a family with no index has no identity to bind");
  assert.match(na.reason, /no family is index-addressed/);
});

test("FIRES: an index-addressed family with no declared manifest blocks", () => {
  const { root, route } = project({ identityManifest: undefined });
  const r = runRoute(route, { root, exec: okExec });
  assert.match(
    r.problems.join("\n"),
    /declare indexAddressed and route\.identityManifest is not declared/,
  );
});

// ── the fingerprint is current bytes, not the git index ─────────────────────
test("the fingerprint changes when a tracked file changes WITHOUT being staged", () => {
  const { root, route } = project();
  const a = buildFingerprint(root, route.buildManifest);
  assert.match(a.fingerprint, /^[0-9a-f]{16}$/);
  assert.ok(a.files > 0);
  writeFileSync(join(root, "Game/main.gd"), "extends Node2D # edited, never staged");
  assert.notEqual(buildFingerprint(root, route.buildManifest).fingerprint, a.fingerprint);
});

test("the fingerprint also moves for UNTRACKED production output", () => {
  const { root, route } = project();
  const a = buildFingerprint(root, route.buildManifest).fingerprint;
  writeFileSync(join(root, "art/newly-generated.png"), "fresh");
  assert.notEqual(buildFingerprint(root, route.buildManifest).fingerprint, a);
});

test("FIRES: an empty build manifest is a statement about nothing", () => {
  const { root, route } = project({ buildManifest: [] });
  const r = runRoute(route, { root, exec: okExec });
  assert.equal(r.stoppedAt, "enumeration");
  assert.match(r.problems.join("\n"), /buildManifest is empty/);
});

// ── terra R5: the manifest must cover the resolved game root, else completion evidence goes stale ──
// A user-supplied buildManifest that omits config.gameDir fingerprints a subset, so later edits to the
// omitted game code never invalidate a passing result. The route derives the required roots from the
// resolved engine + gameDir and REJECTS any manifest that leaves one out.
test("FIRES: a buildManifest omitting the resolved game root is rejected; the derived one rolls on a code edit", () => {
  const { root, route } = project();
  const bad = runRoute({ ...route, buildManifest: ["art"] }, { root, exec: okExec });
  assert.equal(bad.ok, false, "a manifest that omits the game tree may not pass");
  assert.match(bad.problems.join("\n"), /does not cover the resolved game root/);
  assert.match(bad.problems.join("\n"), /Game/, "it names the omitted root");

  // The derived manifest (Game + docs) covers the game root, and a game-code edit rolls its fingerprint.
  const good = { ...route, buildManifest: ["Game", "docs"] };
  const before = buildFingerprint(root, good.buildManifest).fingerprint;
  writeFileSync(join(root, "Game/main.gd"), "extends Node2D # edited");
  assert.notEqual(
    buildFingerprint(root, good.buildManifest).fingerprint,
    before,
    "an edit to game code must roll the covering manifest's fingerprint",
  );
  const okRun = runRoute(good, { root, exec: okExec });
  assert.ok(
    !okRun.problems.some((p) => /does not cover the resolved game root/.test(p)),
    "the covering manifest is accepted on coverage grounds",
  );
});

// ── Task 1.7: runtimeCapture is BOUND to the run (bytes + revision) ──────────────────────────────
const sha256File = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
test("runtimeCapture: a swapped capture sha or a stale revision FAILS the row, naming the broken bond", () => {
  const { root, route } = project();
  const capPath = join(root, "capture.png");
  const fvPath = join(root, ".playdreams/var/state/feature-verify.json");
  mkdirSync(join(root, ".playdreams/var/state"), { recursive: true });
  const authorFv = (prov) =>
    writeFileSync(fvPath, JSON.stringify({ capture: { pngPath: capPath, provenance: prov } }));
  // feature-verify.json is under .playdreams (skipped), so it does not move the build fingerprint.
  const fp = runRoute(route, { root, exec: okExec }).fingerprint.fingerprint;
  const cap = () =>
    runRoute(route, { root, exec: okExec }).checks.find((c) => c.id === "runtimeCapture");

  authorFv({ pngSha256: sha256File(capPath), revision: fp });
  assert.equal(cap().status, "PASS", "matching bytes + revision => PASS");

  authorFv({ pngSha256: "deadbeef".repeat(8), revision: fp });
  const swapped = cap();
  assert.equal(swapped.status, "FAIL");
  assert.match(swapped.tail.join(" "), /pngSha256|swapped|bytes/i, "the sha bond is named");

  authorFv({ pngSha256: sha256File(capPath), revision: "0000000000000000" });
  const stale = cap();
  assert.equal(stale.status, "FAIL");
  assert.match(stale.tail.join(" "), /revision|build/i, "the revision bond is named");
  rmSync(root, { recursive: true, force: true });
});

// ── completion is GENERATED, never typed ────────────────────────────────────
test("completion is derived from what ran — there is no status to supply", () => {
  const { root, route } = project();
  const r = runRoute(route, { root, exec: okExec });
  const c = completionFrom(r);
  assert.equal(c.ok, true);
  assert.deepEqual(
    c.checks.map((x) => x.id),
    COMPLETION_CHECKS,
  );
  // Every row PASSES except controlsWitness, which is UNVERIFIED [cannot-judge] until an engine's
  // producer lands (D10, Task 1.10) — so completion is `ok` but not verified.
  assert.ok(c.checks.every((x) => x.status === "PASS" || x.id === "controlsWitness"));
  assert.equal(c.checks.find((x) => x.id === "controlsWitness").status, "UNVERIFIED");
  assert.equal(c.checks.find((x) => x.id === "perAssetAudits").invocations, 2);
});

test("a failing verifier propagates into completion rather than being smoothed", () => {
  const { root, route } = project();
  const c = completionFrom(runRoute(route, { root, exec: failing("ui-fidelity") }));
  assert.equal(c.ok, false);
  assert.equal(c.checks.find((x) => x.id === "uiFidelity").status, "FAIL");
});

// ── the corpus row: zero clips is an UNASKED QUESTION, never a pass ─────────
// `reference-corpus.mjs --verify` filters clips whose state is not "present". On a project with
// zero registered clips that filter runs over an empty array, the script prints "0 of 0" and
// exits 0. Wired as a bare `needs: []` row, that is a clean PASS on a project that has never
// resolved a frame — the exact vacuous-pass shape the materiality and ui-fidelity rows exist to
// close, reintroduced by the port meant to close them. These three tests are the guard.

test("FIRES: zero cited clips makes the corpus row UNVERIFIED, and it does not run", () => {
  const { root, route } = project();
  writeFileSync(
    join(root, "measurements.json"),
    JSON.stringify({ schemaVersion: 1, measurements: [] }),
  );
  const r = runRoute(route, { root, exec: okExec });
  const u = r.unverified.find((x) => x.id === "corpus");
  assert.ok(u, "an unasked question must be reported, not silently passed");
  assert.match(u.reason, /has not been asked to resolve anything/);
  assert.ok(u.needs.length > 40, "it must say what would make it answerable");
  assert.ok(!ids(r).includes("corpus"), "a check with no subject must not run and report PASS");
  const c = completionFrom(r);
  const row = c.checks.find((x) => x.id === "corpus");
  assert.equal(row.status, "UNVERIFIED");
  assert.notEqual(row.status, "PASS");
  assert.equal(c.mayClaimVerified, false, "an unasked corpus question forbids the verified claim");
});

test("a cited clip makes the corpus row load-bearing, and a failing verify fails the route", () => {
  const { root, route } = project();
  const r = runRoute(route, { root, exec: okExec });
  assert.ok(!r.unverified.some((x) => x.id === "corpus"), "one cited clip is a real question");
  assert.ok(ids(r).includes("corpus"));
  const bad = runRoute(route, { root, exec: failing("reference-corpus") });
  assert.equal(bad.ok, false);
  assert.equal(bad.checks.find((x) => x.id === "corpus").status, "FAIL");
});

test("an unreadable ledger yields no cited clips — it does not throw and it does not pass", () => {
  const { root, route } = project();
  writeFileSync(join(root, "measurements.json"), "{ not json");
  const r = runRoute(route, { root, exec: okExec });
  assert.ok(r.unverified.some((x) => x.id === "corpus"));
  assert.equal(citedClips(join(root, "measurements.json")).size, 0);
});

test("FIRES: the Stop-hook verdict is fail-closed on absent, stale and incomplete", () => {
  assert.match(
    completionVerdict(null).problems[0],
    /no route result — run reference-route\.mjs; there is no way to record one by hand/,
  );
  const { root, route } = project();
  const r = runRoute(route, { root, exec: okExec });
  const fp = r.fingerprint.fingerprint;
  assert.equal(completionVerdict(r, { fingerprint: fp }).ok, true);
  const stale = completionVerdict(r, { fingerprint: "0000000000000000" });
  assert.equal(stale.ok, false);
  assert.match(stale.problems.join("\n"), /STALE — the result was produced against build/);
  assert.equal(
    completionVerdict(r, { fingerprint: null }).ok,
    false,
    "unverifiable is not verified",
  );
});

test("every manifest entry carries a why, and the template declares every needed field", () => {
  const needed = new Set(MANIFEST.flatMap((m) => m.needs));
  for (const m of MANIFEST) assert.ok(m.why.length > 30, m.id);
  for (const k of needed)
    assert.ok(
      k in TEMPLATE,
      `the template must declare route.${k} so an operator sees what the route demands`,
    );
});

// ── 3D proceeds, labelled unvalidated (2026-08-12) ──────────────────────────
// The route must be POSSIBLE and HONEST on a dimension nothing has been run against —
// not refused, and not silently graded by checks calibrated on a different corpus.

test("a 3D route RUNS, and is marked unvalidated rather than refused", () => {
  const { root, route } = project({ dimension: "3d" });
  const r = runRoute(route, { root, exec: okExec });
  assert.equal(r.ok, true, "the run is possible");
  assert.equal(r.calibration.status, "unvalidated");
  assert.equal(r.calibration.dimension, "3d");
  assert.equal(r.mayClaimVerified, false, "passing what could be applied is not being verified");
});

test("the 2D-calibrated checks report UNVERIFIED by NAME, and do not run", () => {
  const { root, route } = project({ dimension: "3d" });
  const r = runRoute(route, { root, exec: okExec });
  const byId = Object.fromEntries(r.unverified.map((u) => [u.id, u]));
  for (const id of ["contentRatio", "referenceComparison"]) {
    assert.ok(byId[id], `${id} must be reported unverified, not silently passed`);
    assert.match(byId[id].reason, /calibrated for 2d and this route is 3d/);
    assert.ok(byId[id].needs.length > 40, `${id} must say what it would NEED to judge`);
  }
  assert.match(byId.contentRatio.needs, /band \(0\.46-0\.69\) is five roles on one 2D corpus/);
  assert.match(byId.referenceComparison.needs, /LAYOUT-based/);
  assert.ok(
    !ids(r).includes("contentRatio"),
    "a check that cannot judge must not run and report PASS",
  );
});

test("the dimension-neutral checks still run on a 3D route", () => {
  const { root, route } = project({ dimension: "3d" });
  const r = runRoute(route, { root, exec: okExec });
  for (const id of [
    "measurements",
    "absenceList",
    "artWired",
    "materiality",
    "uiFidelity",
    "corpus",
    "isolation",
    "leakageCanary",
    "gddProvenance",
    "playerDriven",
  ])
    assert.ok(ids(r).includes(id), `${id} is dimension-neutral and must still run`);
  assert.ok(ids(r).includes("perAssetAudit:tile-face-symbol"));
});

test("UNVERIFIED is never counted as a PASS, and it does not block the route", () => {
  const { root, route } = project({ dimension: "3d" });
  const c = completionFrom(runRoute(route, { root, exec: okExec }));
  const byId = Object.fromEntries(c.checks.map((x) => [x.id, x]));
  // Both 2D-calibrated checks are completion checks now, and both must read UNVERIFIED on a
  // 3D route rather than being absent — absent would let "never ran" and "cannot judge this"
  // look the same.
  assert.equal(byId.contentRatio.status, "UNVERIFIED");
  assert.equal(byId.referenceComparison.status, "UNVERIFIED");
  assert.notEqual(byId.referenceComparison.status, "PASS");
  assert.equal(
    c.ok,
    true,
    "an unvalidated route may still complete — refusing here is the fence again",
  );
  assert.equal(c.mayClaimVerified, false);
});

test("a 2D route's 2D-calibrated checks all run; only the controls witness is unverified", () => {
  const { root, route } = project({ dimension: "2d" });
  const r = runRoute(route, { root, exec: okExec });
  assert.equal(r.calibration.status, "validated");
  // Every 2D-calibrated check runs; the ONE unverified row is the controls witness (D10) — no engine
  // has a runner-bound producer yet, so a 2D route may no longer claim it is verified either.
  assert.deepEqual(
    r.unverified.map((u) => u.id),
    ["controlsWitness"],
  );
  assert.equal(r.mayClaimVerified, false);
  assert.ok(ids(r).includes("contentRatio") && ids(r).includes("referenceComparison"));
});

// ── the smoothness audit runs (2026-08-12) ──────────────────────────────────
// The route ran only `--family` and never `--smoothness`, which is the one check that
// catches a ghosted backdrop: the comparison is blind to per-asset content and the family
// audit measures foreign-slot pixels rather than local detail. We shipped that defect once.

test("FIRES: both audit types run for EVERY family, and smoothness is one of them", () => {
  const { root, route } = project();
  const r = runRoute(route, { root, exec: okExec });
  for (const fam of ["tile-face-symbol", "button-icon"]) {
    assert.ok(ids(r).includes(`perAssetAudit:${fam}`), fam);
    assert.ok(ids(r).includes(`smoothnessAudit:${fam}`), `${fam} must get a smoothness audit`);
  }
  const s = r.checks.find((c) => c.id === "smoothnessAudit:tile-face-symbol");
  assert.match(s.invocation, /--smoothness/);
});

test("FIRES: a failing smoothness audit fails the route even when the family audit passes", () => {
  const { root, route } = project();
  // Only the smoothness invocation fails — the ghosted-backdrop shape exactly.
  const r = runRoute(route, {
    root,
    exec: (cmd, argv) => {
      if (argv.includes("--smoothness")) {
        const e = new Error("out of band");
        e.status = 1;
        e.stdout = "[X] backdrop-image.png OUT OF BAND\n";
        throw e;
      }
      return "ok\n";
    },
  });
  assert.equal(r.ok, false);
  assert.match(r.problems.join("\n"), /smoothnessAudit:/);
  assert.equal(
    r.checks.find((c) => c.id === "perAssetAudit:tile-face-symbol").status,
    "PASS",
    "the family audit is blind to it",
  );
});

test("completion lists smoothness INDEPENDENTLY of the family audits", () => {
  const { root, route } = project();
  const c = completionFrom(runRoute(route, { root, exec: okExec }));
  const byId = Object.fromEntries(c.checks.map((x) => [x.id, x]));
  assert.ok(byId.smoothnessAudits, "a merged per-asset verdict could not tell which audit ran");
  assert.equal(byId.smoothnessAudits.status, "PASS");
  assert.equal(byId.smoothnessAudits.invocations, 2);
  assert.equal(byId.perAssetAudits.invocations, 2);
  assert.ok(byId.contentRatio, "contentRatio is decisive and must appear in completion");
});

// ── the 3D route can complete (2026-08-12) ──────────────────────────────────
// It could not: the route classified referenceComparison UNVERIFIED, then readiness demanded
// PASS. A clean 3D run always failed, and a stale results/reference-comparison.json made it
// pass instead.

test("PASSES: a clean 3D run completes, and its terminal status is done-unvalidated", () => {
  const { root, route } = project({ dimension: "3d" });
  const r = runRoute(route, { root, exec: okExec });
  assert.equal(r.ok, true, "a clean 3D run must not fail on the readiness contradiction");
  assert.equal(r.checks.find((c) => c.id === "readinessClaims").status, "PASS");
  const v = completionVerdict(r, { fingerprint: r.fingerprint.fingerprint });
  assert.equal(v.ok, true);
  assert.equal(v.terminal, "done-unvalidated");
  assert.equal(v.mayClaimVerified, false);
});

// D10 (Task 1.12): the Godot producer exists, but a producer is not a measurement. A clean 2D run of
// a project that declares NO play-witness.json still cannot judge the controls, so the row is
// UNVERIFIED [cannot-judge] and the route is `done-unvalidated`, not `done` — a build that never
// proved a real input moved a gameplay consequence is not verified.
test("witness absent: a clean 2D Godot run is done-unvalidated (a producer is not a measurement)", () => {
  assert.equal(producersFor("godot").controlsWitness, "godot", "the Godot producer landed in 1.12");
  const { root, route } = project({ dimension: "2d" });
  const r = runRoute(route, { root, exec: okExec });
  assert.ok(ids(r).includes("referenceComparison"));
  const witness = r.unverified.find((u) => u.id === "controlsWitness");
  assert.equal(witness?.class, "cannot-judge");
  assert.match(witness.reason, /declares no play-witness\.json/);
  assert.ok(
    !ids(r).includes("controlsWitness"),
    "an undeclared witness must not run and report PASS",
  );
  const v = completionVerdict(r, { fingerprint: r.fingerprint.fingerprint });
  assert.equal(v.terminal, "done-unvalidated");
  assert.equal(v.mayClaimVerified, false);
});

// The other half: with a valid play-witness.json declared AND the controls-witness row passing (the
// producer's verifier is stubbed by okExec here, as every verifier is — the real parse/verdict is
// unit-tested in controls-witness-godot.test.mjs), the row runs, nothing is left unverified, and a
// clean 2D route reaches `done`.
test("witness passing: a declared play-witness + a passing row lets a clean 2D route reach done", () => {
  const { root, route } = project({ dimension: "2d" });
  writeFileSync(
    join(root, "Game", "play-witness.json"),
    JSON.stringify({
      schemaVersion: 1,
      witnesses: [
        {
          id: "tap-clears-tile",
          action: { type: "click" },
          expect: { path: "GameState.score", op: "gt", value: 0 },
        },
      ],
    }),
  );
  const r = runRoute(route, { root, exec: okExec });
  assert.ok(ids(r).includes("controlsWitness"), "a declared witness makes the row run");
  assert.equal(r.checks.find((c) => c.id === "controlsWitness").status, "PASS");
  assert.deepEqual(r.unverified, [], "nothing is left unverified");
  const v = completionVerdict(r, { fingerprint: r.fingerprint.fingerprint });
  assert.equal(v.terminal, "done");
  assert.equal(v.mayClaimVerified, true);
});

test("terminalStatus separates route-may-continue from project-may-finish", () => {
  assert.equal(terminalStatus({ ok: false, mayClaimVerified: false }), "blocked");
  assert.equal(terminalStatus({ ok: false, mayClaimVerified: true }), "blocked");
  assert.equal(terminalStatus({ ok: true, mayClaimVerified: false }), "done-unvalidated");
  assert.equal(terminalStatus({ ok: true, mayClaimVerified: true }), "done");
});

// ── the scene-binding audit actually runs ───────────────────────────────────
// THE DEFECT (2026-08-17 external review, finding #2). The `sceneBinding` row was deleted as a
// permanent PASS — correctly — on the stated grounds that its real logic was "already imported and
// exercised for real by THIS row". It was not. art-wired.mjs builds its bindings ONLY when
// `--project` is passed, and this row passed only `--slots`/`--provenance`, so `judgeBinding` was
// skipped: an orphan slot, and a scene loading greybox or a file the manifest never names, were
// audited by nothing.
//
// The invocation is asserted separately from the behaviour on purpose. A test that only ran the
// binary would go green again the day the flag is dropped and the audit silently stops running —
// which is exactly how the deleted row survived.
test("artWired is ALWAYS invoked with --project, or the scene-binding audit does not run", () => {
  const { root, route } = project();
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(
    join(root, ".playdreams", "config.json"),
    JSON.stringify({ gameDir: "Game", engine: "godot" }),
  );
  const a = runRoute(route, { root, exec: okExec }).checks.find((c) => c.id === "artWired");
  assert.match(
    a.invocation,
    /--project/,
    "without it, bindings stay null and judgeBinding is skipped entirely",
  );
  // Resolved from config.gameDir, never taken from the route file.
  assert.ok(
    a.invocation
      .replaceAll(String.fromCharCode(92), "/")
      .includes(`--project ${join(root, "Game").replaceAll(String.fromCharCode(92), "/")}`),
    a.invocation,
  );
});

// Delegate ONE row to the real binary; stub the rest. Proving the row fires means running it.
const realFor = (needle) => (cmd, argv, opts) =>
  argv.join(" ").includes(needle)
    ? execFileSync(cmd, argv, { ...opts, windowsHide: true })
    : "ok\n";

// A project whose manifest is clean and whose SCENE loads a flat greybox into the same slot. This
// is the case the deleted row was supposed to catch and the replacement row could not see.
function sceneBindingFixture({ sceneLoads }) {
  const { root, route } = project();
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(
    join(root, ".playdreams", "config.json"),
    JSON.stringify({ gameDir: "Game", engine: "godot" }),
  );
  for (const d of ["Game/scripts", "Game/scenes", "Game/art/greybox", "Game/art"])
    mkdirSync(join(root, d), { recursive: true });
  const rich = Buffer.alloc(8 * 8 * 4);
  for (let i = 0; i < 64; i++) rich.set([i * 3, 255 - i * 2, i, 255], i * 4);
  const art = encodePng({ width: 8, height: 8, data: rich });
  const greybox = encodePng({ width: 8, height: 8, data: Buffer.alloc(8 * 8 * 4, 0x80) });
  writeFileSync(join(root, "art", "tile-face.png"), art); // the MANIFEST's file
  writeFileSync(join(root, "Game", "art", "tile-face.png"), art); // the same file, engine-side
  writeFileSync(join(root, "Game", "art", "greybox", "tile-face.png"), greybox);
  writeFileSync(
    join(root, "Game", "scripts", "tile.gd"),
    "extends Node2D\n\n## @art-slot entity=tile piece=tile-face accepts=image\n@export var tile_face: Texture2D\n",
  );
  writeFileSync(
    join(root, "Game", "scenes", "tile.tscn"),
    `[gd_scene format=3]\n\n[ext_resource type="Texture2D" path="${sceneLoads}" id="1_f"]\n\n[node name="Tile" type="Node2D"]\ntile_face = ExtResource("1_f")\n`,
  );
  writeFileSync(
    join(root, "slots.json"),
    JSON.stringify({ slots: [{ id: "tile-face", accepts: "image" }] }),
  );
  writeFileSync(
    join(root, "art-provenance.json"),
    JSON.stringify({ slots: { "tile-face": { rung: "extract", file: "art/tile-face.png" } } }),
  );
  return { root, route: { ...route, slots: "slots.json" } };
}

test("FIRES: a scene loading greybox into a slot whose manifest names real art FAILS artWired", () => {
  const { root, route } = sceneBindingFixture({ sceneLoads: "res://art/greybox/tile-face.png" });
  const r = runRoute(route, { root, exec: realFor("art-wired.mjs") });
  const a = r.checks.find((c) => c.id === "artWired");
  assert.equal(
    a.status,
    "FAIL",
    `the manifest is clean, so only the binding audit can catch this: ${a.tail.join(" | ")}`,
  );
  assert.match(a.tail.join("\n"), /scene-loads-greybox/);
  assert.match(r.problems.join("\n"), /artWired: FAIL/);
});

// The other half: the row must be able to PASS. A check that always fails is the same defect
// wearing the other colour, and `art-wired` reports `ok && engineBindingChecked` — so before the
// fix this row could not pass in ANY project state either.
test("PASSES: the same fixture with the scene loading the manifest's own file", () => {
  const { root, route } = sceneBindingFixture({ sceneLoads: "res://art/tile-face.png" });
  const r = runRoute(route, { root, exec: realFor("art-wired.mjs") });
  const a = r.checks.find((c) => c.id === "artWired");
  assert.equal(a.status, "PASS", a.tail.join(" | "));
});

// ── the route renders the ledger's third exit code honestly ─────────────────
// A v1 measurement ledger whose audited rules reported findings exits 2. That is neither a pass
// (the findings are live violations) nor a failure (audit mode refuses no record, and every id the
// downstream rows cite is still there). The route says UNVERIFIED: the run continues, and
// `mayClaimVerified` goes false (2026-08-17 external review, finding #3).
const exiting = (which, code) => (cmd, argv) => {
  if (argv.join(" ").includes(which)) {
    const e = new Error("unverifiable");
    e.status = code;
    e.stdout =
      "[measurements] [?] UNVERIFIED: 1 record(s)\n[measurements]     measurements: UNVERIFIED — 1 finding(s)\n";
    throw e;
  }
  return "ok\n";
};

test("FIRES: an AUDIT-state measurement ledger reads UNVERIFIED, never PASS", () => {
  const { root, route } = project();
  const r = runRoute(route, { root, exec: exiting("reference-measurements", 2) });
  const m = r.checks.find((c) => c.id === "measurements");
  assert.equal(m.status, "UNVERIFIED", "exit 2 from this row is not a pass");
  assert.ok(
    !r.problems.some((p) => p.startsWith("measurements:")),
    "and it is not a failure either",
  );
  assert.equal(
    r.mayClaimVerified,
    false,
    "a document with live findings may not be called verified",
  );
  const u = r.unverified.find((x) => x.id === "measurements");
  assert.match(
    u.reason,
    /a non-enforcing rule refuses no RECORD, and that never meant the DOCUMENT passes/,
  );
  assert.match(u.needs, /schemaVersion/);
  // The CLASS is what the Stop hook's escape hatch is scoped to: this is a live finding the project
  // can fix, never an inapplicable check, and one boolean must not silence both.
  assert.equal(u.class, "unresolved-findings");
  // The ledger is READABLE, so the rows that cite its ids still run — an UNVERIFIED first row
  // must not halt the route the way a FAIL does.
  assert.ok(ids(r).includes("gddProvenance"), "downstream rows still ran");
});

test("a FAILING measurement ledger is still a FAIL that halts the route", () => {
  const { root, route } = project();
  const r = runRoute(route, { root, exec: exiting("reference-measurements", 1) });
  assert.equal(r.ok, false);
  assert.ok(
    !ids(r).includes("gddProvenance"),
    "exit 1 and exit 2 must not collapse into one behaviour",
  );
});

// ── a DECLARED ledger that is not there is a failure, not a note ────────────
// THE DEFECT (2026-08-18 verification pass, F3-a). The row rendered ONE exit code as UNVERIFIED
// and the CLI exited that code from two states — "the ledger has findings" and "there is no
// ledger". `needs` tests DECLARATION, not existence, so a route naming a ledger it did not have
// went from a blocking failure that halted everything to a non-blocking note, under a reason
// describing findings in a file that does not exist, with every downstream row then running
// against ids nothing could supply. The real CLI is spawned here: the states are only distinct end
// to end if the child actually emits distinct codes.
test("FIRES: a DECLARED-but-ABSENT ledger halts the route as a FAIL — never a non-blocking UNVERIFIED", () => {
  const { root, route } = project({ measurements: "no-such-ledger.json" });
  const r = runRoute(route, { root, exec: realFor("reference-measurements") });
  const m = r.checks.find((c) => c.id === "measurements");
  assert.equal(
    m.status,
    "FAIL",
    `a ledger that is not there is not a soft state: ${m.tail.join(" | ")}`,
  );
  assert.equal(r.ok, false, "and the route did not complete");
  assert.ok(!r.unverified.some((u) => u.id === "measurements"), "it is not recorded as unverified");
  assert.ok(!ids(r).includes("gddProvenance"), "the rows citing its ids did NOT run");
  assert.match(r.problems.join("\n"), /the rest of the route was NOT run/);
  // and the reason the route records must be about the state that actually happened
  const p = r.problems.find((x) => x.startsWith("measurements:"));
  assert.match(p, /recorded no footage-derived measurement/, "the reason names the absent ledger");
  assert.doesNotMatch(
    r.problems.join("\n"),
    /reported findings from rule\(s\) NOT ENFORCED/,
    "and never the audit-findings reason, which describes a file that is not there",
  );
});

// ── the number the route needs survives into the route's record ─────────────
// THE DEFECT (2026-08-18 verification pass). `tail` is the last three lines, and the reach line is
// printed near the TOP of the verdict — so on the UNVERIFIED path (two further closing lines below
// it) it was out of the window ALWAYS, and on the PASS path whenever any optional line was present.
// The route's per-check record therefore never carried the number on exactly the ledgers where
// reach matters. It is captured by its shared marker now, wherever in the output it appears.
const verbose = (which, code, lines) => (cmd, argv) => {
  if (argv.join(" ").includes(which)) {
    if (code === 0) return `${lines.join("\n")}\n`;
    const e = new Error("nonzero");
    e.status = code;
    e.stdout = `${lines.join("\n")}\n`;
    throw e;
  }
  return "ok\n";
};

const REACH_OUTPUT = [
  "[measurements] [?] UNVERIFIED: 3 record(s)",
  `[measurements]     ${REACH_MARKER} temporal[audit] 1 of 3 · ratio[audit] 3 of 3 · bound 0 of 3 (NOT EXERCISED)`,
  "[measurements]     NOT ENFORCED HERE: temporal=audit (schemaVersion 1 < 2)",
  "[measurements]     RETRACTED: 1 record(s) make NO live claim",
  "  ~ measurements[0] (M-001): a finding",
  "[measurements]     measurements: UNVERIFIED — 1 finding(s)",
  "[measurements]     to clear it: fix the finding(s) above",
];

test("FIRES: the rule-reach line reaches the route's record even when six lines follow it", () => {
  const { root, route } = project();
  const r = runRoute(route, { root, exec: verbose("reference-measurements", 2, REACH_OUTPUT) });
  const m = r.checks.find((c) => c.id === "measurements");
  assert.equal(m.status, "UNVERIFIED");
  assert.ok(
    !m.tail.some((l) => l.includes(REACH_MARKER)),
    "the premise: on this path reach is NOT in the tail, so a tail-only record loses it",
  );
  assert.match(m.captured.reach, /temporal\[audit\] 1 of 3/, "and the record has it anyway");
  assert.match(m.captured.reach, /bound 0 of 3 \(NOT EXERCISED\)/);
});

test("a declared capture that finds nothing SAYS it found nothing", () => {
  // A key that simply vanished would read as "there was nothing to say", which is the shape of
  // every defect this route exists against.
  const { root, route } = project();
  const r = runRoute(route, {
    root,
    exec: verbose("reference-measurements", 0, ["[measurements] [V] PASS: 3 record(s)"]),
  });
  const m = r.checks.find((c) => c.id === "measurements");
  assert.equal(m.status, "PASS");
  assert.equal(m.captured.reach, NOT_PRINTED);
});

// ── the report is not empty where it is read ────────────────────────────────
// THE DEFECT (2026-08-18 verification pass, F3-b). `measurements` is not a COMPLETION_CHECK, so its
// UNVERIFIED entry made `mayClaimVerified` false and then appeared in no list: the Stop hook blocked
// with "0 could NOT judge this build:" and nothing underneath. The count and the list are the same
// array now, so a contentless refusal is not expressible.
test("FIRES: an unverified row OUTSIDE the completion checks still reaches the verdict's list", () => {
  const { root, route } = project();
  const r = runRoute(route, { root, exec: exiting("reference-measurements", 2) });
  const v = completionVerdict(r, { fingerprint: r.fingerprint.fingerprint });
  assert.ok(
    !COMPLETION_CHECKS.includes("measurements"),
    "the premise: this row is not a completion check",
  );
  assert.equal(terminalStatus(v), "done-unvalidated", "and it is what makes the route unverified");
  assert.ok(
    v.cannotJudge.some((c) => c.id === "measurements"),
    "so it must be IN the list the hook prints",
  );
  assert.equal(v.unverified, v.cannotJudge.length, "the number and the list are one array");
  assert.ok(v.unverified > 0, "a refusal that lists nothing is not a refusal");
  assert.equal(v.cannotJudge.find((c) => c.id === "measurements").class, "unresolved-findings");
});

// ── Task 2.7: agent-mediated capture provenance (Unity) ─────────────────────────
// Unity's capture and idle bursts go through the editor MCP: the provenance-sensitive rows still RUN
// and judge real pixels, but no runner pinned their resolution/timing/revision, so each PASS is
// overlaid UNVERIFIED [agent-mediated] — mayClaimVerified false, terminal done-unvalidated. Godot's
// runner-owned capture path pins that provenance, so the same fixture reaches done.
test("agent-mediated capture provenance (unity) renders the evidence rows UNVERIFIED and the terminal done-unvalidated; godot still reaches done", () => {
  const { root, route } = project();
  // A declared, passing controls witness so the ONLY thing separating done from done-unvalidated on
  // the godot branch is the capture provenance — not the (cannot-judge) controls-witness gap.
  writeFileSync(
    join(root, "Game", "play-witness.json"),
    JSON.stringify({
      schemaVersion: 1,
      witnesses: [
        {
          id: "tap-scores",
          action: { type: "click" },
          expect: { path: "GameState.score", op: "gt", value: 0 },
        },
      ],
    }),
  );
  const cfg = (engine) =>
    writeFileSync(
      join(root, ".playdreams/config.json"),
      JSON.stringify({ engine, gameDir: "Game", gameDirMode: "subdir" }),
    );

  cfg("unity");
  const r = runRoute(route, { root, exec: okExec });
  assert.equal(r.problems.length, 0, "every declared check still RAN and passed on its pixels");
  assert.deepEqual(
    r.unverified
      .filter((u) => u.class === "agent-mediated")
      .map((u) => u.id)
      .sort(),
    ["playerDriven", "referenceComparison", "runtimeCapture"],
  );
  assert.equal(r.mayClaimVerified, false);
  assert.equal(
    completionVerdict(r, { fingerprint: r.fingerprint.fingerprint }).terminal,
    "done-unvalidated",
  );

  cfg("godot");
  const g = runRoute(route, { root, exec: okExec });
  assert.equal(g.problems.length, 0);
  assert.deepEqual(
    g.unverified,
    [],
    "godot's runner-owned capture pins provenance — nothing is agent-mediated",
  );
  assert.equal(completionVerdict(g, { fingerprint: g.fingerprint.fingerprint }).terminal, "done");
});
