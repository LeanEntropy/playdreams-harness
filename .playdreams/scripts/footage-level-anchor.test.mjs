import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  anchorVerdict,
  CALIBRATIONS,
  CLIP2_ZERO,
  checkClaim,
  iou,
  MATCHES_BOX,
  parseArgs,
  readDigits,
  run,
  ZERO,
  ZERO_MATCH_MIN,
} from "./footage-level-anchor.mjs";
import { skipInPublicClone } from "./lib/dev-repo.fixtures.test.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { decodePng } from "./png-codec.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FRAMES = join(HERE, "..", "var", "reference", "art-work", "frames");
const has = (f) => existsSync(join(FRAMES, f));
const frame = (f) => decodePng(readFileSync(join(FRAMES, f)));

test("THE ZERO TEMPLATE IS A CLOSED RING of the declared size", () => {
  assert.equal(ZERO.length, 10 * 14);
  assert.equal(ZERO_MATCH_MIN, 0.85);
  assert.equal(iou(ZERO, ZERO), 1);
});

test("A CLAIM WITH NO ANCHOR IS REJECTED — this is the inference that prompted the check", () => {
  // "level 1 is 20 tiles, corroborated 10 matches x 2" — true, as it turned out, and unfounded:
  // the arithmetic counts tiles consumed from wherever the observation started.
  const r = checkClaim({ level: "reference-level-1", tiles: 20 });
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.includes("no anchor cited")));
  assert.ok(r.problems.some((p) => p.includes("no cross-check")));
});

test("A CLAIM ANCHORED TO A MID-LEVEL FRAME IS REJECTED", () => {
  const r = checkClaim({
    level: "reference-level-1",
    tiles: 20,
    anchor: { clip: "clip1", frame: "f_0013", matches: 2 },
    crossCheck: { tilesAtStart: 20, matchesToClear: 10 },
  });
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.includes("already in progress")));
});

test("THE CROSS-CHECK CATCHES A COUNT TAKEN MID-LEVEL even when an anchor is cited", () => {
  // 16 tiles remaining but still 10 matches to clear cannot both be true.
  const r = checkClaim({
    level: "reference-level-1",
    tiles: 16,
    anchor: { clip: "clip1", frame: "f_0003", matches: 0 },
    crossCheck: { tilesAtStart: 16, matchesToClear: 10 },
  });
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.includes("cross-check fails")));
});

test("A CLAIM THAT DISAGREES WITH ITS OWN ANCHOR IS REJECTED", () => {
  const r = checkClaim({
    level: "reference-level-1",
    tiles: 42,
    anchor: { clip: "clip1", frame: "f_0003", matches: 0 },
    crossCheck: { tilesAtStart: 20, matchesToClear: 10 },
  });
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.includes("says 42 tiles")));
});

test("A FULLY ANCHORED CLAIM PASSES", () => {
  const r = checkClaim({
    level: "reference-level-1",
    tiles: 20,
    anchor: { clip: "clip1", frame: "f_0003", matches: 0 },
    crossCheck: { tilesAtStart: 20, matchesToClear: 10 },
  });
  assert.deepEqual(r.problems, []);
  assert.equal(r.ok, true);
});

test("THE RECORDED MATCHES VALUE IS NOT TAKEN ON TRUST when the frame is on disk", {
  skip: !has("f_0013.png"),
}, () => {
  const r = checkClaim(
    {
      level: "reference-level-1",
      tiles: 20,
      anchor: { clip: "clip1", frame: "f_0013", matches: 0 }, // claims 0; the frame says otherwise
      crossCheck: { tilesAtStart: 20, matchesToClear: 10 },
    },
    { framesDir: FRAMES },
  );
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.includes("re-read of f_0013")));
});

test("READS THE REFERENCE'S OWN DIGITS: f_0003 is an anchor, f_0013 and f_0104 are not", {
  skip: !has("f_0003.png"),
}, () => {
  const start = anchorVerdict(frame("f_0003.png"));
  assert.equal(start.anchored, true, start.reason);
  assert.equal(start.digits, 1);
  assert.ok(
    start.score > 0.95,
    `the anchor's own glyph should match almost exactly, got ${start.score}`,
  );

  const mid = anchorVerdict(frame("f_0013.png"));
  assert.equal(mid.anchored, false);
  assert.equal(
    mid.digits,
    1,
    "Matches 2 is still one digit — the digit COUNT alone cannot decide this",
  );
  assert.ok(mid.score < ZERO_MATCH_MIN);

  const late = anchorVerdict(frame("f_0104.png"));
  assert.equal(late.anchored, false);
  assert.equal(late.digits, 2, "Matches 17");
});

test("A FRAME WITH NO LIT HUD IS NOT AN ANCHOR — a fade is not a level start", {
  skip: !has("f_0001.png"),
}, () => {
  const v = anchorVerdict(frame("f_0001.png"));
  assert.equal(v.anchored, false);
  assert.equal(v.digits, 0);
  assert.match(v.reason, /HUD is not lit/);
});

test("SIX IS THE NEAREST CONFUSABLE AND STILL CLEARS THE THRESHOLD", {
  skip: !has("f_0022.png"),
}, () => {
  // Both 0 and 6 enclose a hole, so the separation is worth pinning: measured 0.726 against 0.85.
  const six = readDigits(frame("f_0022.png"))[0];
  const score = iou(six, ZERO);
  assert.ok(score < ZERO_MATCH_MIN, `a 6 must not read as 0, got ${score.toFixed(3)}`);
  assert.ok(
    score > 0.6,
    `and it really is the near miss the comment claims, got ${score.toFixed(3)}`,
  );
});

test("THE CLI REFUSES AMBIGUITY, and exits nonzero on a rejected claim", () => {
  assert.throws(() => parseArgs([]), /either --frame or --claim/);
  assert.throws(() => parseArgs(["--frame", "a", "--claim", "b"]), /either --frame or --claim/);
  assert.throws(() => parseArgs(["--nope", "x"]), /unknown flag/);
  const dir = makeTempDir("anchor-");
  const p = join(dir, "claim.json");
  writeFileSync(p, JSON.stringify({ level: "x", tiles: 20 }));
  assert.equal(run(["--claim", p, "--calibration", "clip1"], () => {}).ok, false);
});

// ── the per-clip calibration ────────────────────────────────────────────────────────────────
// Added when the clip-1 constants were found not to transfer: reference-compare.mjs pins its
// gameplay frame from clip 2, and the check refused a genuine `Matches 0` frame at 0.517.

const PINNED = join(HERE, "..", "..", "harness-dev", "reference", "pinned-frames");
const pinFrame = (f) => decodePng(readFileSync(join(PINNED, f)));

test("CLIP 1'S CALIBRATION IS UNCHANGED — the table is a superset, never a substitution", () => {
  assert.equal(CALIBRATIONS.clip1.box, MATCHES_BOX);
  assert.equal(CALIBRATIONS.clip1.zero, ZERO);
  assert.equal(CLIP2_ZERO.length, 10 * 14);
  assert.equal(iou(CLIP2_ZERO, CLIP2_ZERO), 1);
  assert.ok(
    iou(CLIP2_ZERO, ZERO) < ZERO_MATCH_MIN,
    "the two glyphs are genuinely different renderings",
  );
});

test("THE CLIP-1 BOX MISREADS CLIP 2 — the defect, pinned so it cannot come back", (t) => {
  if (skipInPublicClone(t)) return;
  const png = pinFrame("clip2-f0090.png"); // a genuine Matches 0
  const wrong = anchorVerdict(png); // clip-1 defaults
  assert.equal(wrong.anchored, false, "this is the false REFUSAL that started the investigation");
  assert.ok(
    wrong.score < 0.6,
    `the clip-1 box lands on the tray glow, got ${wrong.score.toFixed(3)}`,
  );
  const right = anchorVerdict(png, CALIBRATIONS.clip2.box, CALIBRATIONS.clip2.zero);
  assert.equal(right.anchored, true, right.reason);
  assert.equal(right.score, 1, "the glyph was lifted from this frame");
});

test("THE CLIP-2 CALIBRATION STILL REFUSES: a mid-level clip-2 frame is not an anchor", (t) => {
  if (skipInPublicClone(t)) return;
  const v = anchorVerdict(
    pinFrame("clip2-f0400.png"),
    CALIBRATIONS.clip2.box,
    CALIBRATIONS.clip2.zero,
  );
  assert.equal(v.anchored, false);
  assert.equal(
    v.digits,
    1,
    "one digit, and it is not a zero — the digit count alone cannot decide this",
  );
  assert.ok(v.score < ZERO_MATCH_MIN, `got ${v.score.toFixed(3)}`);
  assert.ok(v.score > 0.25, "and it is a real digit, not noise");
});

test("THE THRESHOLD WAS NOT LOWERED TO ADMIT THE PIN — separation is what moved", (t) => {
  if (skipInPublicClone(t)) return;
  assert.equal(ZERO_MATCH_MIN, 0.85, "unchanged from the clip-1 calibration");
  const cal = CALIBRATIONS.clip2;
  const zero = anchorVerdict(pinFrame("clip2-f0090.png"), cal.box, cal.zero).score;
  const nonZero = anchorVerdict(pinFrame("clip2-f0400.png"), cal.box, cal.zero).score;
  assert.ok(
    zero - nonZero > 0.27,
    `clip 1's own measured gap was 0.274; clip 2 gives ${(zero - nonZero).toFixed(3)}`,
  );
});

test("MATCHES 0 IS NECESSARY AND NOT SUFFICIENT: a mid-entry frame passes this check", (t) => {
  if (skipInPublicClone(t)) return;
  // The board is still animating in, and nothing in a Matches readout can say so. The settle
  // corroboration that catches it lives in reference-compare.mjs; this pins the limit here, where
  // a reader of this check will look for it.
  const v = anchorVerdict(
    pinFrame("clip2-f0045.png"),
    CALIBRATIONS.clip2.box,
    CALIBRATIONS.clip2.zero,
  );
  assert.equal(v.anchored, true, "no pair has left the board, so this check is satisfied");
});

test("the CLI names the calibrations it has", () => {
  assert.throws(
    () => parseArgs(["--frame", "a", "--calibration", "clip9"]),
    /unknown --calibration clip9.*clip1, clip2/,
  );
  assert.equal(parseArgs(["--frame", "a", "--calibration", "clip2"]).calibration, "clip2");
});

test("--calibration HAS NO DEFAULT — the silent-wrong-region hazard cannot recur by omission", () => {
  // A default here meant pointing the script at any other game's footage returned a confident
  // number read off the mahjong HUD's box. Absent is a refusal, and it names what it has.
  assert.throws(() => parseArgs(["--frame", "a"]), /--calibration is required and has no default/);
  assert.throws(() => parseArgs(["--frame", "a"]), /have: clip1, clip2/);
  assert.throws(
    () => parseArgs(["--claim", "c.json", "--frames", "d"]),
    /--calibration is required/,
  );
  // The exported functions keep their defaults: reference-compare.mjs imports them, not the CLI.
  assert.equal(CALIBRATIONS.clip1.box, MATCHES_BOX);
});

test("AND THE PROCESS ITSELF EXITS NON-ZERO with no --calibration", () => {
  const cli = join(HERE, "footage-level-anchor.mjs");
  const dir = makeTempDir("anchor-cal-");
  const claim = join(dir, "claim.json");
  writeFileSync(claim, JSON.stringify({ level: "x", tiles: 20 }));
  let status = 0;
  let stderr = "";
  try {
    execFileSync(process.execPath, [cli, "--claim", claim], {
      windowsHide: true,
      encoding: "utf8",
      stdio: "pipe",
    });
  } catch (err) {
    status = err.status;
    stderr = String(err.stderr ?? "");
  }
  assert.equal(status, 2, "an absent --calibration must exit non-zero, not proceed on a guess");
  assert.match(stderr, /--calibration is required and has no default/);
  assert.match(stderr, /have: clip1, clip2/);
});
