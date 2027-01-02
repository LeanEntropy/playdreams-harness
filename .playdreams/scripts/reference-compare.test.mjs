import { strict as assert } from "node:assert";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { anchorVerdict, CALIBRATIONS } from "./footage-level-anchor.mjs";
import { skipInPublicClone } from "./lib/dev-repo.fixtures.test.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { decodePng } from "./png-codec.mjs";
import {
  compareLayoutProvenance,
  comparisonStatus,
  INVARIANTS,
  PRECONDITIONS,
  parseArgs,
  run,
  STRUCTURAL,
  verifyAnchor,
} from "./reference-compare.mjs";
import { write as writeFixture } from "./reference-compare-fixture.mjs";
import { FONT } from "./reference-evidence.mjs";
import { measureBand, measureBoard, measurePaletteFamily, rgbToHsl } from "./reference-measure.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const PIN = join(ROOT, "harness-dev", "reference", "pinned-frames", "pinned-frames.json");
const FIXTURES = join(ROOT, "harness-dev", "fixtures", "remediation-2026-08-09");
const BAD_CAPTURE = join(FIXTURES, "capture", "art-board.png");
const BAD_BINDINGS = join(FIXTURES, "bindings", "icon-role-bindings.json");

const tmp = () => makeTempDir("refcmp-");
const quiet = () => {};

function compare({ capture, bindings, assetRoot, out, evidence = false }) {
  return run(
    [
      "--capture",
      capture,
      "--screen",
      "gameplay",
      "--frames",
      PIN,
      "--out",
      out,
      "--results",
      join(out, "reference-comparison.json"),
      `--evidence=${evidence}`,
      ...(bindings ? ["--bindings", bindings] : []),
      ...(assetRoot ? ["--assetRoot", assetRoot] : []),
    ],
    quiet,
  );
}
const byId = (record) =>
  Object.fromEntries(record.referenceComparison.invariants.map((i) => [i.id, i]));

// --- the pin ----------------------------------------------------------------------------------

test("THE PIN IS VERIFIED, NOT TRUSTED: a declared sha256 that no longer matches stops the run", (t) => {
  if (skipInPublicClone(t)) return;
  const d = tmp(),
    out = tmp();
  const f = writeFixture(d);
  const pin = JSON.parse(readFileSync(PIN, "utf8"));
  pin.screens.gameplay.frame.file = join(dirname(PIN), pin.screens.gameplay.frame.file);
  pin.screens.gameplay.frame.sha256 = "0".repeat(64);
  const bent = join(d, "bent-pin.json");
  writeFileSync(bent, JSON.stringify(pin));
  assert.throws(
    () =>
      run(
        [
          "--capture",
          f.capture,
          "--screen",
          "gameplay",
          "--frames",
          bent,
          "--out",
          out,
          "--results",
          join(out, "r.json"),
        ],
        quiet,
      ),
    /is sha256 [0-9a-f]{64}, the pin declares 0{64}/,
  );
});

test("the pinned frame on disk still hashes to what the pin declares", (t) => {
  if (skipInPublicClone(t)) return;
  const pin = JSON.parse(readFileSync(PIN, "utf8"));
  const s = pin.screens.gameplay;
  const file = join(dirname(PIN), s.frame.file);
  assert.ok(existsSync(file), "the pinned frame PNG is committed beside its declaration");
  const png = decodePng(readFileSync(file));
  assert.equal(png.width, s.frame.width);
  assert.equal(png.height, s.frame.height);
  assert.equal(s.frame.clip, "clip2");
  assert.equal(s.frame.frameIndex, 90);
});

// --- the pin's own validity ---------------------------------------------------------------------

test("THE PIN IS ANCHORED AND SETTLED, re-derived from the committed pixels", (t) => {
  if (skipInPublicClone(t)) return;
  const out = tmp();
  const { record } = compare({ capture: BAD_CAPTURE, out });
  const a = record.referenceComparison.anchor;
  assert.equal(a.required, true);
  assert.equal(a.ok, true, JSON.stringify(a.problems));
  assert.equal(a.calibration, "clip2");
  assert.equal(a.verdict.anchored, true);
  assert.equal(a.verdict.zeroMatch, 1);
  assert.equal(
    "score" in a.verdict,
    false,
    "no field in the record may read as a similarity score",
  );
  assert.equal(a.settle.length, 2);
  for (const s of a.settle) assert.equal(s.agrees, true, `settle frame ${s.frameIndex}`);
});

test("THE COMMITTED ANCHOR CHECK ACCEPTS THE PIN under the clip-2 calibration and refuses clip 2's own mid-play frame", (t) => {
  if (skipInPublicClone(t)) return;
  const pin = JSON.parse(readFileSync(PIN, "utf8"));
  const s = pin.screens.gameplay;
  const cal = CALIBRATIONS[s.anchor.calibration];
  const png = (f) => decodePng(readFileSync(join(dirname(PIN), f)));
  const start = anchorVerdict(png(s.frame.file), cal.box, cal.zero);
  assert.equal(start.anchored, true);
  assert.equal(start.score, 1);
  const midPlay = s.negativeControls.find((n) => n.id === "mid-play");
  const mid = anchorVerdict(png(midPlay.file), cal.box, cal.zero);
  assert.equal(mid.anchored, false, "a mid-level clip-2 frame must be refused");
  assert.ok(mid.score < 0.85);
});

test("`Matches 0` IS NOT ENOUGH: the mid-entry frame passes the anchor check and the settle rule still refuses it", (t) => {
  if (skipInPublicClone(t)) return;
  const pin = JSON.parse(readFileSync(PIN, "utf8"));
  const s = pin.screens.gameplay;
  const cal = CALIBRATIONS[s.anchor.calibration];
  const ne = s.negativeControls.find((n) => n.id === "mid-entry");
  const png = decodePng(readFileSync(join(dirname(PIN), ne.file)));
  // It reads Matches 0 — the committed check alone would accept it.
  const v = anchorVerdict(png, cal.box, cal.zero);
  assert.equal(v.anchored, true, "frame 45 genuinely reads Matches 0");
  // Its board is not the authored board: tiles are still arriving.
  const band = measureBand(
    png,
    s.bands.find((b) => b.name === "board"),
    s.exclusions,
  );
  const board = measureBoard(png, band, s.exclusions);
  assert.notDeepEqual(
    board.clusters.map((c) => c.cells),
    [4, 4, 4, 4],
  );
  // And the settle corroboration refuses it.
  const a = verifyAnchor(png, board, s, pin.tolerances, (f) =>
    decodePng(readFileSync(join(dirname(PIN), f.file))),
  );
  assert.equal(a.ok, false);
  assert.match(a.problems.join(" "), /the board was still changing/);
});

test("AN UNANCHORED PIN COSTS THE STRUCTURAL INVARIANTS ONLY — the rest still report", (t) => {
  if (skipInPublicClone(t)) return;
  const d = tmp(),
    out = tmp();
  const pin = JSON.parse(readFileSync(PIN, "utf8"));
  const s = pin.screens.gameplay;
  const abs = (f) => join(dirname(PIN), f);
  const mid = s.negativeControls.find((n) => n.id === "mid-play");
  s.frame = { ...s.frame, frameIndex: mid.frameIndex, file: abs(mid.file), sha256: mid.sha256 };
  s.anchor.settleFrames = s.anchor.settleFrames.map((x) => ({ ...x, file: abs(x.file) }));
  const bent = join(d, "pin-midplay.json");
  writeFileSync(bent, JSON.stringify(pin));
  const { status, record } = run(
    [
      "--capture",
      BAD_CAPTURE,
      "--screen",
      "gameplay",
      "--frames",
      bent,
      "--out",
      out,
      "--results",
      join(out, "r.json"),
      "--evidence=false",
    ],
    quiet,
  );
  const inv = Object.fromEntries(record.referenceComparison.invariants.map((i) => [i.id, i]));
  for (const id of ["boardSilhouette", "tilePitchAspect", "bandGeometry"])
    assert.equal(inv[id].status, "NOT MEASURED", `${id} must refuse an unanchored pin`);
  assert.equal(
    inv.paletteFamilies.status,
    "FAIL",
    "a palette family does not depend on board state",
  );
  assert.equal(status, "FAIL", "NOT MEASURED is never counted as a pass");
});

test("THE STRUCTURAL CLASSIFICATION IS RECORDED, so a reader can see which invariants needed the anchor", (t) => {
  if (skipInPublicClone(t)) return;
  const out = tmp();
  const { record } = compare({ capture: BAD_CAPTURE, out });
  const inv = Object.fromEntries(record.referenceComparison.invariants.map((i) => [i.id, i]));
  assert.equal(inv.boardSilhouette.structural, true);
  assert.equal(inv.tilePitchAspect.structural, true);
  assert.equal(inv.paletteFamilies.structural, false);
  assert.equal(inv.iconRoleIdentity.structural, false);
  assert.deepEqual([...STRUCTURAL].sort(), ["boardSilhouette", "tilePitchAspect"]);
});

test("THE TRAY BAND IS PHASE-INDEPENDENT: the glow pulses, and the band does not move with it", (t) => {
  if (skipInPublicClone(t)) return;
  const pin = JSON.parse(readFileSync(PIN, "utf8"));
  const s = pin.screens.gameplay;
  const trayBand = s.bands.find((b) => b.name === "tray");
  const frames = ["clip2-f0045.png", "clip2-f0062.png", "clip2-f0090.png", "clip2-f0180.png"];
  for (const f of frames) {
    const e = measureBand(decodePng(readFileSync(join(dirname(PIN), f))), trayBand, s.exclusions);
    assert.equal(e.empty, false, `${f}: the tray must be visible at every phase of its glow`);
    assert.equal(e.top, 110, `${f}: tray top`);
    assert.ok(Math.abs(e.bottom - 241) <= 1, `${f}: tray bottom ${e.bottom}`);
  }
});

test("M§A.1 CORROBORATION: the pinned frame measures 114x138 pitch and four clusters of four", (t) => {
  if (skipInPublicClone(t)) return;
  const pin = JSON.parse(readFileSync(PIN, "utf8"));
  const s = pin.screens.gameplay;
  const png = decodePng(readFileSync(join(dirname(PIN), s.frame.file)));
  const band = measureBand(
    png,
    s.bands.find((b) => b.name === "board"),
    s.exclusions,
  );
  const board = measureBoard(png, band, s.exclusions);
  // M§A.1 measured 114 x 139 by hand off this same frame; this reads 114 x 138.
  assert.equal(board.pitch.x, 114);
  assert.equal(board.pitch.y, 138);
  assert.equal(board.clusterCount, 4);
  assert.deepEqual(
    board.clusters.map((c) => c.cells),
    [4, 4, 4, 4],
  );
  assert.equal(board.bbox.x0, 20, "M§A.1 puts the left cluster origin at x=20");
});

// --- the frozen bad corpus --------------------------------------------------------------------

test("FIRES ON THE FROZEN BAD CORPUS: every one of the five invariants FAILs", (t) => {
  if (skipInPublicClone(t)) return;
  const out = tmp();
  const { status, record } = compare({
    capture: BAD_CAPTURE,
    bindings: BAD_BINDINGS,
    assetRoot: dirname(BAD_BINDINGS),
    out,
  });
  assert.equal(status, "FAIL");
  const inv = byId(record);
  for (const id of INVARIANTS)
    assert.equal(inv[id].status, "FAIL", `${id} must fire on the frozen capture`);
});

test("FIRES ON THE FROZEN BAD CORPUS: one connected cluster of 42 where the reference has four", (t) => {
  if (skipInPublicClone(t)) return;
  const out = tmp();
  const { record } = compare({ capture: BAD_CAPTURE, out });
  const s = byId(record).boardSilhouette;
  assert.equal(s.capture.clusterCount, 1);
  assert.deepEqual(
    s.capture.clusters.map((c) => c.cells),
    [42],
  );
  assert.equal(s.reference.clusterCount, 4);
  assert.deepEqual(
    s.reference.clusters.map((c) => c.cells),
    [4, 4, 4, 4],
  );
  assert.match(s.discrepancies[0], /cluster count 1 against the pinned 4/);
});

test("FIRES ON THE FROZEN BAD CORPUS: the permanent tile scrim leaves the tileBody family", (t) => {
  if (skipInPublicClone(t)) return;
  const out = tmp();
  const { record } = compare({ capture: BAD_CAPTURE, out });
  const p = byId(record).paletteFamilies.families.find((f) => f.family === "tileBody");
  assert.equal(p.status, "FAIL");
  assert.equal(p.inLightness, false, "M§A.2: a Color(0.7,0.7,0.7) scrim over every non-free tile");
});

test("FIRES ON THE FROZEN BAD CORPUS: two assets each serve two roles", (t) => {
  if (skipInPublicClone(t)) return;
  const out = tmp();
  const { record } = compare({
    capture: BAD_CAPTURE,
    bindings: BAD_BINDINGS,
    assetRoot: dirname(BAD_BINDINGS),
    out,
  });
  const i = byId(record).iconRoleIdentity;
  assert.equal(i.status, "FAIL");
  const shared = i.discrepancies.filter((d) => /roles resolve to the same asset/.test(d));
  assert.equal(shared.length, 2, "V§: gear on two roles, chevron on two");
  // Each role still resolves to the asset it DECLARES — the defect is the sharing, not a mismatch.
  for (const r of i.roles)
    assert.equal(r.resolvedTo, r.declaredAsset, `${r.role} resolved to its own declared asset`);
});

// --- the good candidate -----------------------------------------------------------------------

test("PASSES A GOOD CANDIDATE: all five invariants PASS on the synthetic positive control", (t) => {
  if (skipInPublicClone(t)) return;
  const d = tmp(),
    out = tmp();
  const f = writeFixture(d);
  const { status, record } = compare({ ...f, out });
  const inv = byId(record);
  for (const id of INVARIANTS)
    assert.equal(inv[id].status, "PASS", `${id}: ${JSON.stringify(inv[id].discrepancies)}`);
  assert.equal(status, "PASS");
});

test("THE EVIDENCE BUNDLE IS WRITTEN: one paired image per invariant, plus both inputs", (t) => {
  if (skipInPublicClone(t)) return;
  const d = tmp(),
    out = tmp();
  const f = writeFixture(d);
  const { record } = compare({ ...f, out, evidence: true });
  for (const id of INVARIANTS) {
    assert.ok(existsSync(join(out, `${id}.png`)), `${id}.png`);
    const p = decodePng(readFileSync(join(out, `${id}.png`)));
    assert.ok(p.width > 1440 && p.height > 1280, "a paired image is two panels wide");
  }
  assert.ok(existsSync(join(out, "capture.png")));
  assert.ok(existsSync(join(out, "clip2-f0090.png")));
  assert.ok(existsSync(join(out, "pinned-frames.json")));
  assert.equal(record.referenceComparison.evidenceDir, out);
});

// --- each invariant, watched to fire on its own cause -------------------------------------------

const NEGATIVE_CONTROLS = [
  ["bandGeometry", { bottomBarShiftY: -70 }],
  ["boardSilhouette", { fillBoardGaps: true }],
  ["tilePitchAspect", { pitch: { x: 76, y: 92 }, face: { w: 72, h: 84 } }],
  ["paletteFamilies", { tile: [176, 174, 177] }],
  ["iconRoleIdentity", { doubleBind: true }],
];

for (const [id, opts] of NEGATIVE_CONTROLS)
  test(`${id} FIRES ON ITS OWN CAUSE: ${JSON.stringify(opts)}`, (t) => {
    if (skipInPublicClone(t)) return;
    const d = tmp(),
      out = tmp();
    const f = writeFixture(d, opts);
    const { status, record } = compare({ ...f, out });
    const inv = byId(record);
    assert.equal(inv[id].status, "FAIL", `${id} did not fire on its named defect`);
    assert.ok(inv[id].discrepancies.length > 0, "a FAIL always names what diverged");
    assert.equal(status, "FAIL");
  });

test("the isolated controls leave the other invariants alone where they can", (t) => {
  if (skipInPublicClone(t)) return;
  // Repainting the tile bodies changes no geometry; only the palette invariant may move.
  const d = tmp(),
    out = tmp();
  const f = writeFixture(d, { tile: [176, 174, 177] });
  const inv = byId(compare({ ...f, out }).record);
  for (const id of ["bandGeometry", "boardSilhouette", "tilePitchAspect", "iconRoleIdentity"])
    assert.equal(inv[id].status, "PASS", `${id} moved on a colour-only change`);
});

// --- the rules of §5.2 ---------------------------------------------------------------------------

test("NO AGGREGATE SIMILARITY SCORE ANYWHERE IN THE RESULT (plan §5.2)", (t) => {
  if (skipInPublicClone(t)) return;
  const d = tmp(),
    out = tmp();
  const f = writeFixture(d);
  const { record } = compare({ ...f, out });
  const text = JSON.stringify(record);
  for (const banned of ["score", "similarity", "distance", "percentMatch", "confidence"])
    assert.equal(
      new RegExp(`"[^"]*${banned}[^"]*"\\s*:`, "i").test(text),
      false,
      `result carries a "${banned}" field`,
    );
});

test("A PERCEPTUAL OUTPUT NEVER SAYS 'MATCH': the icon pass reports which asset, not how close", (t) => {
  if (skipInPublicClone(t)) return;
  const d = tmp(),
    out = tmp();
  const f = writeFixture(d);
  const { record } = compare({ ...f, out });
  for (const r of byId(record).iconRoleIdentity.roles) {
    assert.ok("resolvedTo" in r && "declaredAsset" in r);
    assert.equal("similarity" in r, false);
    assert.equal("distance" in r, false);
  }
});

test("NOT MEASURED IS NOT A PASS: without --bindings the icon invariant is NOT MEASURED and the run FAILs", (t) => {
  if (skipInPublicClone(t)) return;
  const d = tmp(),
    out = tmp();
  const f = writeFixture(d);
  const { status, record } = compare({ capture: f.capture, out });
  assert.equal(byId(record).iconRoleIdentity.status, "NOT MEASURED");
  assert.equal(status, "FAIL");
});

// --- CLI and helpers ----------------------------------------------------------------------------

test("the CLI refuses a flag it does not know and a flag with no value", () => {
  assert.throws(() => parseArgs(["--nope", "x"]), /unknown flag --nope/);
  assert.throws(() => parseArgs(["--capture"]), /--capture needs a value/);
  assert.throws(() => parseArgs(["--capture", "a.png"]), /--screen is required/);
});

test("a capture at the wrong resolution is refused rather than measured", (t) => {
  if (skipInPublicClone(t)) return;
  const d = tmp(),
    out = tmp();
  writeFixture(d);
  assert.throws(
    () =>
      run(
        [
          "--capture",
          join(d, "icons", "icon-back.png"),
          "--screen",
          "gameplay",
          "--frames",
          PIN,
          "--out",
          out,
          "--results",
          join(out, "r.json"),
        ],
        quiet,
      ),
    /the pin declares 720x1280/,
  );
});

test("an unknown --screen names the screens the pin does carry", (t) => {
  if (skipInPublicClone(t)) return;
  const d = tmp(),
    out = tmp();
  const f = writeFixture(d);
  assert.throws(
    () => run(["--capture", f.capture, "--screen", "nope", "--frames", PIN, "--out", out], quiet),
    /is not in .*has: gameplay/s,
  );
});

test("rgbToHsl agrees with the declared families on the colours they were derived from", () => {
  assert.deepEqual(rgbToHsl(36, 71, 42), { h: 130.3, s: 0.327, l: 0.21 });
  assert.deepEqual(rgbToHsl(250, 247, 242), { h: 37.5, s: 0.444, l: 0.965 });
});

test("the evidence font is well formed: every glyph is exactly 7 rows of 5 bits", () => {
  for (const [ch, hex] of Object.entries(FONT)) {
    assert.equal(hex.length, 14, `glyph "${ch}" is ${hex.length} hex chars, not 14`);
    assert.match(hex, /^[0-9a-f]{14}$/, `glyph "${ch}" is not lowercase hex`);
    for (let r = 0; r < 7; r++)
      assert.ok(
        parseInt(hex.slice(r * 2, r * 2 + 2), 16) <= 0x1f,
        `glyph "${ch}" row ${r} exceeds 5 bits`,
      );
  }
});

test("a palette family with no pixels of its class reports empty rather than a colour", () => {
  const flat = { width: 4, height: 4, data: new Uint8Array(64).fill(0) };
  const r = measurePaletteFamily(flat, { id: "tileBody", class: "tileBody" }, { y0: 0, y1: 3 }, []);
  assert.equal(r.empty, true);
});

// --- the layout-provenance precondition -------------------------------------------

test("THE ASPECT GUARD FIRES: a layout measured on one aspect cannot be graded against another", () => {
  const dir = makeTempDir("refcmp-prov-");
  writeFileSync(
    join(dir, "reference-layout-provenance.json"),
    JSON.stringify({
      measuredFrom: { clip: "clip1", width: 576, height: 1280, aspect: 0.45, frame: 104 },
      tolerance: { aspect: 0.01 },
    }),
  );
  const r = compareLayoutProvenance(dir, { frame: { clip: "clip2", frameIndex: 90 } }, 720, 1280);
  assert.equal(r.status, "FAIL");
  assert.match(r.discrepancies[0], /0\.4500.*0\.5625/s);
  assert.equal(r.delta, 0.1125);
});

test("and PASSES when the layout was measured on the clip it is compared to", () => {
  const dir = makeTempDir("refcmp-prov-");
  writeFileSync(
    join(dir, "reference-layout-provenance.json"),
    JSON.stringify({
      measuredFrom: { clip: "clip2", width: 720, height: 1280, aspect: 0.5625, frame: 90 },
      tolerance: { aspect: 0.01 },
    }),
  );
  const r = compareLayoutProvenance(dir, { frame: { clip: "clip2", frameIndex: 90 } }, 720, 1280);
  assert.equal(r.status, "PASS");
  assert.deepEqual(r.discrepancies, []);
});

test("a project that declares no provenance SKIPs rather than silently passing", () => {
  const dir = makeTempDir("refcmp-prov-");
  const r = compareLayoutProvenance(dir, { frame: { clip: "clip2" } }, 720, 1280);
  assert.equal(r.status, "SKIP");
  assert.match(r.note, /no reference-layout-provenance\.json/);
});

test("the aspect falls back to width/height when it is not declared outright", () => {
  const dir = makeTempDir("refcmp-prov-");
  writeFileSync(
    join(dir, "reference-layout-provenance.json"),
    JSON.stringify({
      measuredFrom: { clip: "clip1", width: 576, height: 1280 },
    }),
  );
  const r = compareLayoutProvenance(dir, { frame: { clip: "clip2" } }, 720, 1280);
  assert.equal(r.status, "FAIL");
  assert.equal(r.layout.aspect, 0.45);
});

test("the precondition is separate from the invariants but still fails the run", () => {
  assert.deepEqual(PRECONDITIONS, ["layoutProvenance"]);
  assert.ok(
    !INVARIANTS.includes("layoutProvenance"),
    "it is not a resemblance invariant — it decides whether the invariants are comparable at all",
  );
});

// ── THE COMPARISON THAT PASSED HAVING GRADED NOTHING ─────────────────────────
// `gradable.every(k => PASS || SKIP)` returned PASS when EVERY entry skipped, and readinessOk()
// cleared a resemblance claim on it. These fail against that expression.

test("ALL SKIPPED is UNVERIFIED, not PASS — a comparison that graded nothing made no claim", () => {
  const r = comparisonStatus(
    [...PRECONDITIONS, ...INVARIANTS].map((id) => ({ id, status: "SKIP" })),
  );
  assert.equal(r.status, "UNVERIFIED");
  assert.equal(r.graded, 0);
  assert.equal(r.of, 6, "and the denominator names what could have been graded");
});

test("a PARTIAL skip still passes — the permissive branch is counted, not deleted", () => {
  const r = comparisonStatus([
    { id: "layoutProvenance", status: "SKIP" },
    ...INVARIANTS.map((id) => ({ id, status: "PASS" })),
  ]);
  assert.equal(r.status, "PASS", "four real invariants graded is a real comparison");
  assert.equal(r.graded, 5);
  assert.equal(r.of, 6);
});

test("one graded invariant is enough to be a real comparison", () => {
  const r = comparisonStatus([
    { id: "layoutProvenance", status: "SKIP" },
    { id: "bandGeometry", status: "PASS" },
    { id: "boardSilhouette", status: "SKIP" },
  ]);
  assert.equal(r.status, "PASS");
  assert.equal(r.graded, 1);
});

test("NOT MEASURED still fails — only SKIP is permissive, exactly as before", () => {
  const r = comparisonStatus([
    { id: "bandGeometry", status: "PASS" },
    { id: "iconRoleIdentity", status: "NOT MEASURED" },
  ]);
  assert.equal(r.status, "FAIL");
});

test("a FAIL outranks everything, including an otherwise-vacuous run", () => {
  assert.equal(
    comparisonStatus([
      { id: "a", status: "SKIP" },
      { id: "b", status: "FAIL" },
    ]).status,
    "FAIL",
  );
});
