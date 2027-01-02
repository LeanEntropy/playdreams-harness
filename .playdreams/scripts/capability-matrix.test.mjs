import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applicableDimensions,
  assertNoBlocking,
  buildMatrix,
  CapabilityError,
  DIMENSION_IDS,
  DIMENSIONAL_IDS,
  DIMENSIONS,
  evaluateMatrix,
  evaluateMatrixFile,
  STATES,
} from "./capability-matrix.mjs";
import { coverageFromClips } from "./footage-clips.mjs";

// THE ROWS A 2D ROUTE HAS — which is every unconditional row and nothing else. The assertions
// below are about the historical matrix and must stay pinned to it: a conditional row leaking into
// a 2D build would widen every existing project's matrix, which is the cost that kept the 3D
// dimension ids catalogue-owned in the first place.
const APPLICABLE = applicableDimensions({});
const LOAD_BEARING = APPLICABLE.filter((d) => d.loadBearing).map((d) => d.id);
const ev = (extra = "seen in the validated span") => ({ state: "observed", evidence: extra });
const allLoadBearing = () => Object.fromEntries(LOAD_BEARING.map((id) => [id, ev()]));

test("an unfilled matrix marks EVERY dimension unknown", () => {
  const m = buildMatrix({});
  assert.equal(m.dimensions.length, APPLICABLE.length);
  assert.ok(m.dimensions.every((d) => d.state === "unknown"));
  assert.ok(m.dimensions.every((d) => STATES.includes(d.state)));
});

test("a load-bearing unknown BLOCKS — that is the rule that makes the matrix bite", () => {
  const v = evaluateMatrix(buildMatrix({}));
  assert.equal(v.ok, false);
  assert.equal(v.completeness, "blocked");
  assert.equal(v.mayClaimComplete, false);
  assert.equal(v.blocking.length, LOAD_BEARING.length);
  for (const id of LOAD_BEARING) assert.match(v.blocking.join(" | "), new RegExp(id));
});

test("filling every load-bearing dimension unblocks but NEVER claims completeness", () => {
  const v = evaluateMatrix(buildMatrix(allLoadBearing()));
  assert.equal(v.ok, true);
  assert.equal(v.completeness, "incomplete");
  assert.equal(v.mayClaimComplete, false, "carried unknowns forbid a completeness claim");
  assert.ok(v.carried.length > 0);
});

test("an evidence-class state with NO evidence is demoted to unknown and still blocks", () => {
  const obs = allLoadBearing();
  obs["core-loop-rules"] = { state: "observed" }; // claimed, unevidenced
  const m = buildMatrix(obs);
  const dim = m.dimensions.find((d) => d.id === "core-loop-rules");
  assert.equal(dim.state, "unknown");
  assert.equal(dim.demotedFrom, "observed");
  assert.match(dim.note, /unlabelled claim is no claim/);
  const v = evaluateMatrix(m);
  assert.equal(v.ok, false);
  assert.match(v.blocking[0], /observed was claimed without evidence/);
});

test("a load-bearing dimension may be neither `defaulted` nor `unsupported`", () => {
  for (const state of ["defaulted", "unsupported"]) {
    const obs = allLoadBearing();
    obs["legal-authorization"] = { state };
    const v = evaluateMatrix(buildMatrix(obs));
    assert.equal(v.ok, false, `${state} must block on a load-bearing dimension`);
    assert.match(v.blocking.join(" "), /legal-authorization/);
  }
});

test("non-load-bearing unknowns are carried and COUNTED, never blocking", () => {
  const v = evaluateMatrix(buildMatrix(allLoadBearing()));
  assert.equal(v.blocking.length, 0);
  const nonLoadBearing = APPLICABLE.filter((d) => !d.loadBearing).length;
  // ev() links no M-### record, so each observed row is ALSO carried as coverage-only (A22).
  const unknownCarried = v.carried.filter((c) => !/coverage only/.test(c));
  assert.equal(unknownCarried.length, nonLoadBearing);
  assert.equal(v.counts.observedUnmeasured, LOAD_BEARING.length);
  assert.equal(v.counts.unknown + v.counts.observed, APPLICABLE.length);
});

test("a typo'd dimension id or state THROWS — a claim must never land on nothing", () => {
  assert.throws(() => buildMatrix({ "core-lop-rules": ev() }), CapabilityError);
  assert.throws(
    () => buildMatrix({ "core-loop-rules": { state: "seen-it", evidence: "x" } }),
    CapabilityError,
  );
});

test("assertNoBlocking throws with every blocker named", () => {
  assert.throws(
    () => assertNoBlocking(buildMatrix({})),
    (e) =>
      e instanceof CapabilityError &&
      /legal-authorization/.test(e.message) &&
      /core-loop-rules/.test(e.message),
  );
  assert.equal(assertNoBlocking(buildMatrix(allLoadBearing())).ok, true);
});

test("an ABSENT matrix is blocked, never all-clear", () => {
  const v = evaluateMatrixFile("no-such-capability-matrix.json");
  assert.equal(v.ok, false);
  assert.equal(v.completeness, "blocked");
  assert.match(v.blocking[0], /no capability matrix/);
  assert.equal(evaluateMatrix(null).ok, false);
});

test("SEAM: the target device class is carried as an explicit unknown, not defaulted", () => {
  // Open question 1 (target device class / performance budget) is UNANSWERED. I1
  // must neither hardcode nor infer it — it may only leave it a marked seam that
  // becomes load-bearing at I4.
  const dim = DIMENSIONS.find((d) => d.id === "target-device-class");
  assert.ok(dim, "the device-class seam must exist");
  assert.equal(dim.seam, true);
  assert.equal(dim.loadBearing, false, "I1 must not block on an unanswered question");
  assert.equal(dim.loadBearingAt, "I4");
  assert.equal(dim.expected, "unknown");
  const entry = buildMatrix(allLoadBearing()).dimensions.find(
    (d) => d.id === "target-device-class",
  );
  assert.equal(entry.state, "unknown");
  assert.equal(entry.seam, true);
});

test("the §8 dimension set is complete and every id is unique", () => {
  assert.equal(new Set(DIMENSION_IDS).size, DIMENSION_IDS.length);
  for (const id of [
    "core-loop-rules",
    "input-mapping",
    "input-latency-lockout",
    "animation-timing",
    "gameplay-screen-layout",
    "asset-dimensions-pivots",
    "source-version-identity",
    "legal-authorization",
    "audio",
    "localization",
    "difficulty-economy",
  ])
    assert.ok(DIMENSION_IDS.includes(id), `missing dimension ${id}`);
  // §8's eight, plus the four questions intake must ASK: the dimension (a FENCE — validated for 2D
  // only), whether further footage can be obtained at all, and the two fidelity postures (art +
  // layout — the director's decision about how close the build copies the reference). None is
  // inferable from the footage.
  assert.equal(LOAD_BEARING.length, 12);
  for (const id of [
    "reference-dimension",
    "footage-obtainable",
    "art-fidelity-posture",
    "layout-fidelity-posture",
  ])
    assert.ok(LOAD_BEARING.includes(id), `${id} must be load-bearing`);
});

// The one answer that changes the meaning of the whole absence list: with no source
// access, every coverage gap is permanent and the shot list is a dead letter.
test("with no further footage obtainable, every clip remedy degrades and says so", () => {
  const obs = allLoadBearing();
  obs["reference-dimension"] = {
    state: "user-specified",
    evidence: "the user said so",
    value: "2d",
  };
  obs["footage-obtainable"] = {
    state: "user-specified",
    evidence: "the user said so",
    value: false,
  };
  delete obs["core-loop-rules"];
  const term = buildMatrix(obs).dimensions.find((d) => d.id === "termination-rules");
  assert.equal(term.remedyKind, "no-further-footage-possible");
  assert.match(term.remedy, /this gap is permanent/i);
  assert.match(term.remedy, /It would have been closed by: film a losing attempt/);
});

// ── every unknown carries its remedy (2026-08-02) ─────────────────────────────

test("a genre with NO supplied loss clip yields unknown WITH a remedy — never a default", () => {
  // Exactly the I3 shortfall: one core-loop clip, nothing else. Termination rules
  // must come back unknown, naming the clip that would resolve them, and must NOT
  // fall back to `defaulted`, to the genre's expectation, or to a plausible rule.
  const obs = Object.fromEntries([
    ...coverageFromClips(["core-loop"]).map((id) => [
      id,
      { state: "observed", evidence: "core-loop clip, span-02" },
    ]),
    ["source-version-identity", { state: "user-specified", evidence: "user named the build" }],
    ["legal-authorization", { state: "user-specified", evidence: "study only (user's words)" }],
    // The asked questions — answered at intake, not inferred from the clip set.
    ["reference-dimension", { state: "user-specified", evidence: "the user said so", value: "2d" }],
    ["footage-obtainable", { state: "user-specified", evidence: "the user said so", value: true }],
    ["art-fidelity-posture", { state: "user-specified", evidence: "director", value: "inspired" }],
    ["layout-fidelity-posture", { state: "user-specified", evidence: "director", value: "exact" }],
  ]);
  const m = buildMatrix(obs);
  const term = m.dimensions.find((d) => d.id === "termination-rules");
  assert.equal(term.state, "unknown");
  assert.notEqual(term.state, "defaulted");
  assert.equal(term.evidence, null);
  assert.equal(term.remedyKind, "clip");
  assert.match(term.remedy, /losing attempt/);
  assert.ok(term.remedyClips.includes("loss"));
  // ...and it is CARRIED, not blocking: the core loop is the only required clip.
  const v = evaluateMatrix(m);
  assert.equal(v.ok, true);
  assert.equal(v.completeness, "incomplete");
  assert.match(v.carried.join("\n"), /termination-rules: unknown — film a losing attempt/);
  for (const id of ["capacity-limits", "timed-windows", "powerups-boosters"])
    assert.match(v.carried.join("\n"), new RegExp(`${id}: unknown — .{10,}`));
});

test("EVERY unknown in the matrix carries a remedy, and no unknown is unmapped", () => {
  const m = buildMatrix({});
  const unknowns = m.dimensions.filter((d) => d.state === "unknown");
  assert.equal(unknowns.length, APPLICABLE.length);
  for (const d of unknowns) {
    assert.ok(d.remedy && d.remedy.length > 10, `${d.id} has no remedy`);
    assert.notEqual(d.remedyKind, "unmapped");
  }
  const v = evaluateMatrix(m);
  assert.equal(v.remedies.length, APPLICABLE.length);
  assert.ok(v.remedies.every((r) => r.remedy && r.clips));
  // a load-bearing blocker states its remedy too — the report is a shopping list
  assert.match(v.blocking.join("\n"), /core-loop-rules .* remedy: film one unbroken take/);
});

test("a state that is KNOWN carries no remedy — a remedy is for gaps only", () => {
  const m = buildMatrix({ audio: { state: "unsupported" } });
  const audio = m.dimensions.find((d) => d.id === "audio");
  assert.equal(audio.remedy, undefined);
  assert.equal(audio.verification, "out-of-scope-by-decision");
});

test("ADS: the ad-free dimension is a DECLARATION, labelled so nothing reads it as verified", () => {
  const dim = DIMENSIONS.find((d) => d.id === "footage-ad-free");
  assert.ok(dim, "intake must record the ad question");
  assert.equal(dim.declaration, true);
  assert.equal(dim.loadBearing, false, "the ad answer must never block the intake");
  assert.match(dim.label, /user declaration, not verified/);
  const entry = buildMatrix({
    "footage-ad-free": { state: "user-specified", evidence: '"no ads in this clip" — user' },
  }).dimensions.find((d) => d.id === "footage-ad-free");
  assert.equal(entry.verification, "declared-by-user");
  assert.notEqual(entry.verification, "measured-from-footage");
  assert.equal(entry.declaration, true);
  // unanswered, it is an unknown whose remedy is to ASK — never to detect one
  const unanswered = buildMatrix({}).dimensions.find((d) => d.id === "footage-ad-free");
  assert.equal(unanswered.remedyKind, "ask");
  assert.match(unanswered.remedy, /confirm the supplied footage contains no advertisements/);
});

test("verification labels the KIND of every state, so a claim's channel is never lost", () => {
  const pairs = [
    ["core-loop-rules", "observed", "covered-in-footage"], // no M-### linked (A22)
    ["source-version-identity", "researched", "third-party-source"],
    ["legal-authorization", "user-specified", "declared-by-user"],
    ["safe-areas-orientation", "defaulted", "stated-default"],
    ["localization", "unsupported", "out-of-scope-by-decision"],
  ];
  for (const [id, state, verification] of pairs) {
    const e = buildMatrix({ [id]: { state, evidence: "x" } }).dimensions.find((d) => d.id === id);
    assert.equal(e.verification, verification, `${id} (${state})`);
  }
  assert.equal(buildMatrix({}).dimensions[0].verification, null);
});

// ── the conditional 3D render rows ───────────────────────────────────────────
//
// FIRES: before these rows existed the matrix had `reference-dimension` as a BRANCH KEY and not
// one row that branched on it, so it was silent on how the reference is lit — and a table that is
// silent cannot even produce an `unknown`. The live consequence was a build that rendered the
// gameplay stack flat with no measurement to appeal to.

test("a 3D route gets the shading rows, and they arrive as UNKNOWN with a remedy", () => {
  const m = buildMatrix({
    "reference-dimension": { state: "user-specified", evidence: "the user said so", value: "3d" },
  });
  const ids = m.dimensions.map((d) => d.id);
  for (const id of DIMENSIONAL_IDS) assert.ok(ids.includes(id), `3D route must carry ${id}`);
  const model = m.dimensions.find((d) => d.id === "shading-model");
  assert.equal(model.state, "unknown", "silent is not the same as unknown — this row can be blank");
  assert.equal(
    model.loadBearing,
    true,
    "any core-loop frame answers it, so it costs no extra shot",
  );
  assert.equal(model.appliesWhen, "non-2d");
  assert.ok(model.remedy, "a named unknown always names the shot that would close it");
  const dynamics = m.dimensions.find((d) => d.id === "shading-dynamics");
  assert.equal(
    dynamics.loadBearing,
    false,
    "real-time vs baked needs geometry moving under the light, which a core-loop take need not contain",
  );
  assert.ok(dynamics.remedy);
});

test("a 3D route BLOCKS on an unanswered shading model — the whole point of the row", () => {
  const obs = Object.fromEntries(LOAD_BEARING.map((id) => [id, ev()]));
  obs["reference-dimension"] = {
    state: "user-specified",
    evidence: "the user said so",
    value: "3d",
  };
  const v = evaluateMatrix(buildMatrix(obs));
  assert.equal(v.ok, false);
  assert.match(v.blocking.join(" | "), /shading-model/);
  assert.equal(
    v.blocking.some((b) => /shading-dynamics/.test(b)),
    false,
    "the not-load-bearing one is carried, never blocking",
  );
  assert.match(v.carried.join(" | "), /shading-dynamics/);
});

test("a 2D route's matrix is BYTE-IDENTICAL to what it was — no conditional row leaks in", () => {
  for (const dim of [undefined, "2d", "2D"]) {
    const obs =
      dim === undefined
        ? {}
        : { "reference-dimension": { state: "user-specified", evidence: "said so", value: dim } };
    const ids = buildMatrix(obs).dimensions.map((d) => d.id);
    for (const id of DIMENSIONAL_IDS)
      assert.equal(ids.includes(id), false, `${id} must not widen a 2D matrix (dimension=${dim})`);
  }
  assert.equal(buildMatrix({}).dimensions.length, APPLICABLE.length);
});

test("a 2.5D route counts as non-2D", () => {
  const ids = buildMatrix({
    "reference-dimension": { state: "user-specified", evidence: "said so", value: "2.5d" },
  }).dimensions.map((d) => d.id);
  for (const id of DIMENSIONAL_IDS) assert.ok(ids.includes(id));
});

test("a filed observation keeps its row even when the context field was never stamped", () => {
  // Dropping a recorded observation because a context field is missing is silent data loss;
  // filing the observation is itself the assertion that the row is relevant.
  const m = buildMatrix({
    "shading-model": { state: "observed", evidence: "faces differ in value in the validated span" },
  });
  const row = m.dimensions.find((d) => d.id === "shading-model");
  assert.equal(row.state, "observed");
  assert.equal(
    m.dimensions.some((d) => d.id === "shading-dynamics"),
    false,
    "only the row that was actually observed is pulled in",
  );
});

// ── Task 1.9: art and layout fidelity postures are typed, load-bearing, closed-vocabulary ─────────
test("the two fidelity postures are asked, load-bearing, and closed-vocabulary", () => {
  for (const id of ["art-fidelity-posture", "layout-fidelity-posture"])
    assert.equal(DIMENSIONS.find((x) => x.id === id)?.loadBearing, true, id);
  const m = buildMatrix({
    "art-fidelity-posture": {
      state: "user-specified",
      evidence: "director: new theme, keep the layout",
      value: "inspired",
    },
    "layout-fidelity-posture": { state: "user-specified", evidence: "same", value: "exact" },
  });
  assert.equal(m.context.artPosture, "inspired");
  assert.equal(m.context.layoutPosture, "exact");
  assert.throws(
    () =>
      buildMatrix({
        "art-fidelity-posture": { state: "user-specified", evidence: "x", value: "sorta" },
      }),
    CapabilityError,
  );
  assert.throws(() => assertNoBlocking(buildMatrix({})), CapabilityError);
});

// A01: a bare call (or a stray flag) used to rebuild from EMPTY observations and overwrite a
// validated matrix in place. Writing needs --observations; replacing the matrix a validated
// reference intake was stamped against needs --force.
test("CLI: no --observations writes nothing; a validated intake's matrix needs --force", async () => {
  const { execFileSync } = await import("node:child_process");
  const { mkdirSync, readFileSync, writeFileSync, existsSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const { makeTempDir, spawnEnvForTests } = await import("./lib/test-tmp.mjs");
  const { CAPABILITY_MATRIX, SCOPE_STATE } = await import("./paths.mjs");
  const cli = fileURLToPath(new URL("./capability-matrix.mjs", import.meta.url));
  const run = (root, args) => {
    try {
      const stdout = execFileSync(process.execPath, [cli, "--root", root, ...args], {
        windowsHide: true,
        cwd: root,
        env: spawnEnvForTests(),
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      return { code: 0, stdout };
    } catch (e) {
      return { code: e.status, stdout: e.stdout, stderr: e.stderr };
    }
  };
  const root = makeTempDir("capmatrix-cli-");
  const out = join(root, CAPABILITY_MATRIX);
  const bare = run(root, []);
  assert.equal(bare.code, 2);
  assert.match(bare.stderr, /--observations/);
  assert.ok(!existsSync(out), "a bare call writes no matrix");

  const obs = join(root, "obs.json");
  writeFileSync(obs, "{}");
  assert.equal(run(root, ["--observations", obs]).code, 1); // all-unknown blocks, but is written
  assert.ok(existsSync(out));

  writeFileSync(out, '{"sentinel":true}\n');
  mkdirSync(join(root, SCOPE_STATE, ".."), { recursive: true });
  writeFileSync(
    join(root, SCOPE_STATE),
    JSON.stringify({ referenceIntake: { status: "validated" } }),
  );
  const refused = run(root, ["--observations", obs]);
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /validated.*--force/s);
  assert.equal(readFileSync(out, "utf8"), '{"sentinel":true}\n');
  run(root, ["--observations", obs, "--force"]);
  assert.notEqual(readFileSync(out, "utf8"), '{"sentinel":true}\n');

  // --out cannot route around it: the ledger that counts is the one of the project OWNING the
  // output path, not the (scratch) --root's.
  const scratch = makeTempDir("capmatrix-scratch-");
  writeFileSync(out, '{"sentinel":true}\n');
  const viaOut = run(scratch, ["--observations", obs, "--out", out]);
  assert.equal(viaOut.code, 1);
  assert.match(viaOut.stderr, /validated.*--force/s);
  assert.equal(readFileSync(out, "utf8"), '{"sentinel":true}\n');
  // An --out under no project ledger is a plain scratch write.
  const loose = join(scratch, "m.json");
  run(scratch, ["--observations", obs, "--out", loose]);
  assert.ok(existsSync(loose));
});
