import assert from "node:assert/strict";
import { test } from "node:test";
import { buildMatrix, DIMENSIONS } from "./capability-matrix.mjs";
import { CALIBRATED_DIMENSIONS, routeCalibration } from "./reference-vocabulary.mjs";
import { GateError, initState, summarizeState } from "./scope-state.mjs";
import {
  CapabilityError,
  initialReferenceIntake,
  isReferenceProject,
  REFERENCE_INTAKE_STATUSES,
  referenceIntakeLine,
  referenceIntakeStatus,
  referenceIntakeValidated,
  referenceProjectLine,
  stampReferenceIntake,
} from "./scope-state-reference.mjs";

const evidenced = () =>
  buildMatrix(
    Object.fromEntries(
      DIMENSIONS.filter((d) => d.loadBearing).map((d) => [
        d.id,
        { state: "observed", evidence: "measured on the validated gameplay span" },
      ]),
    ),
  );

const base = () => initState({ name: "Ref Game", mode: "reference" });

// The raw observation map behind `evidenced()`, so a test can override one entry.
const loadBearingObs = () =>
  Object.fromEntries(
    DIMENSIONS.filter((d) => d.loadBearing).map((d) => [
      d.id,
      { state: "observed", evidence: "measured on the validated gameplay span" },
    ]),
  );

test("a fresh ledger starts with reference intake at 'none' (the two older routes are unaffected)", () => {
  const s = base();
  assert.deepEqual(s.referenceIntake, initialReferenceIntake());
  assert.equal(referenceIntakeStatus(s), "none");
  assert.equal(referenceIntakeValidated(s), false);
  assert.equal(referenceIntakeStatus(null), "none");
  assert.deepEqual(REFERENCE_INTAKE_STATUSES, ["none", "in-progress", "validated", "refused"]);
});

test("an unknown status is refused", () => {
  assert.throws(() => stampReferenceIntake(base(), { status: "done" }), GateError);
});

test("'in-progress' records the title and footage without demanding the whole intake", () => {
  const s = stampReferenceIntake(base(), {
    status: "in-progress",
    title: "Tile Garden",
    developer: "Meadow Studio",
    video: "refs/clip.mp4",
    referenceLinks: ["https://apps.apple.com/us/app/id1001"],
  });
  assert.equal(s.referenceIntake.status, "in-progress");
  assert.equal(s.referenceIntake.title, "Tile Garden");
  assert.deepEqual(s.referenceIntake.referenceLinks, ["https://apps.apple.com/us/app/id1001"]);
  assert.ok(s.referenceIntake.decidedAt);
  assert.equal(s.updatedAt, s.referenceIntake.decidedAt);
});

test("'validated' REFUSES without a title, without validated spans, and without a matrix", () => {
  const m = evidenced();
  assert.throws(
    () => stampReferenceIntake(base(), { status: "validated", spans: ["span-02"], matrix: m }),
    /title/,
  );
  assert.throws(
    () => stampReferenceIntake(base(), { status: "validated", title: "T", spans: [], matrix: m }),
    /USER-VALIDATED footage span/,
  );
  assert.throws(
    () => stampReferenceIntake(base(), { status: "validated", title: "T", spans: ["span-02"] }),
    /capability matrix/,
  );
});

test("'validated' is BLOCKED while any load-bearing dimension is unknown", () => {
  assert.throws(
    () =>
      stampReferenceIntake(base(), {
        status: "validated",
        title: "T",
        spans: ["span-02"],
        matrix: buildMatrix({}),
      }),
    (e) => e instanceof CapabilityError && /legal-authorization/.test(e.message),
  );
});

test("'validated' lands once every load-bearing dimension carries evidence", () => {
  const s = stampReferenceIntake(base(), {
    status: "validated",
    title: "Tile Garden",
    spans: ["span-02", "span-05"],
    matrix: evidenced(),
    storeIdentity: { trackId: "1001", storefront: "apple" },
  });
  assert.equal(referenceIntakeValidated(s), true);
  assert.deepEqual(s.referenceIntake.spans, ["span-02", "span-05"]);
  assert.equal(s.referenceIntake.matrix.ok, true);
  // The ledger keeps the VERDICT, not a copy of the matrix.
  assert.equal(s.referenceIntake.matrix.completeness, "incomplete");
  assert.equal(s.referenceIntake.matrix.mayClaimComplete, false);
  assert.ok(s.referenceIntake.matrix.carriedCount > 0);
  assert.equal(s.referenceIntake.matrix.dimensions, undefined);
});

test("'refused' demands the reason, and clears once intake moves on", () => {
  assert.throws(() => stampReferenceIntake(base(), { status: "refused" }), /refusal reason/);
  const s = stampReferenceIntake(base(), {
    status: "refused",
    refusal: "mixed footage, no span set selected",
  });
  assert.equal(s.referenceIntake.refusal, "mixed footage, no span set selected");
  const later = stampReferenceIntake(s, { status: "in-progress" });
  assert.equal(later.referenceIntake.refusal, null);
});

test("a later stamp preserves fields the caller did not restate", () => {
  const first = stampReferenceIntake(base(), {
    status: "in-progress",
    title: "Tile Garden",
    video: "refs/clip.mp4",
  });
  const second = stampReferenceIntake(first, { status: "in-progress", developer: "Meadow Studio" });
  assert.equal(second.referenceIntake.title, "Tile Garden");
  assert.equal(second.referenceIntake.video, "refs/clip.mp4");
  assert.equal(second.referenceIntake.developer, "Meadow Studio");
});

test("the session summary shows a reference intake, and stays silent for the other two routes", () => {
  assert.equal(referenceIntakeLine(base()), "");
  assert.ok(!summarizeState(base()).includes("ref="));
  const s = stampReferenceIntake(base(), {
    status: "validated",
    title: "Tile Garden",
    spans: ["span-02"],
    matrix: evidenced(),
  });
  assert.match(summarizeState(s), /ref=validated:Tile Garden spans=1 matrix=incomplete/);
});

test("a ledger written before this field existed reads as 'none', never as validated", () => {
  const legacy = base();
  delete legacy.referenceIntake;
  assert.equal(referenceIntakeStatus(legacy), "none");
  assert.equal(referenceIntakeValidated(legacy), false);
  assert.equal(referenceIntakeLine(legacy), "");
  // ...and it can still be stamped without losing the ledger's other fields.
  const s = stampReferenceIntake(legacy, { status: "in-progress", title: "T" });
  assert.equal(s.referenceIntake.status, "in-progress");
  assert.equal(s.stage, legacy.stage);
});

// ── 3D is RECORDED, not refused (2026-08-12) ────────────────────────────────
// An earlier version threw here on a 2.5D/3D answer. That fence made the workflow useless
// for the next real target, so it is gone: the dimension is recorded, the route is marked
// `unvalidated`, and the checks calibrated on the 2D corpus report UNVERIFIED.

test("a 3D reference STAMPS — the route is unvalidated, never refused", () => {
  for (const dim of ["3d", "2.5d", "3D"]) {
    const matrix = buildMatrix({
      ...loadBearingObs(),
      "reference-dimension": { state: "user-specified", evidence: "the user said so", value: dim },
    });
    const s = stampReferenceIntake(base(), {
      status: "validated",
      title: "T",
      spans: ["span-01"],
      matrix,
    });
    assert.equal(s.referenceIntake.status, "validated", dim);
  }
});

test("the calibration status travels with the dimension, and names what it rests on", () => {
  assert.equal(routeCalibration("2d").status, "validated");
  assert.equal(routeCalibration("2d").reason, null);
  for (const dim of ["3d", "2.5d"]) {
    const c = routeCalibration(dim);
    assert.equal(c.status, "unvalidated", dim);
    assert.equal(c.dimension, dim.toLowerCase());
    assert.match(c.reason, /measured on ONE 2D tile game/);
    assert.match(c.reason, /is not refused/);
    assert.match(c.reason, /analysis, not a workflow/);
  }
});

test("an undeclared dimension defaults to the calibrated one rather than guessing", () => {
  assert.equal(routeCalibration(undefined).status, "validated");
  assert.deepEqual(CALIBRATED_DIMENSIONS, ["2d"]);
});

test("isReferenceProject reads the shape the route's own init writes, the legacy hook spelling, and a stamped intake", () => {
  const route = initState({ name: "Reference clone", mode: "reference", lane: "production" }); // exactly start-from-reference.md step 2
  assert.equal(
    route.project.mode,
    "reference",
    "initState stores mode under project — the shape the gates must read",
  );
  assert.equal(isReferenceProject(route), true);
  assert.equal(
    isReferenceProject({ mode: "reference" }),
    true,
    "legacy top-level spelling the hook tests use",
  );
  assert.equal(isReferenceProject({ referenceIntake: { status: "in-progress" } }), true);
  assert.equal(isReferenceProject(initState({ name: "X" })), false);
  assert.equal(isReferenceProject({ project: { mode: "scratch" } }), false);
  assert.equal(isReferenceProject(null), false);
  assert.equal(referenceProjectLine(route), " | ref-route");
  assert.equal(referenceProjectLine(initState({ name: "X" })), "");
});
