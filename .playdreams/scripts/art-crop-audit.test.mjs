import { strict as assert } from "node:assert";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  auditImage,
  bindingsAudit,
  classifyPixel,
  familyAudit,
  manifestAudit,
  parseArgs,
  run,
  smoothnessAudit,
} from "./art-crop-audit.mjs";
import { skipInPublicClone } from "./lib/dev-repo.fixtures.test.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, "..", "..", "harness-dev", "fixtures", "remediation-2026-08-09");

function img(pixels, w = 4, h = 4) {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const [r, g, b, a] = pixels[i] ?? [0, 0, 0, 0];
    data.set([r, g, b, a], i * 4);
  }
  return { width: w, height: h, data };
}

test("EACH FOREIGN CLASS IS A SLOT: cream, shadow, backdrop green and disc brown all classify", () => {
  assert.equal(classifyPixel(243, 241, 232), "tile-body");
  assert.equal(classifyPixel(166, 172, 178), "drop-shadow");
  assert.equal(classifyPixel(28, 60, 37), "backdrop-green");
  assert.equal(classifyPixel(144, 96, 48), "button-disc");
});

test("NO OBSERVED GLYPH INK IS FOREIGN — the inks measured off the swept representatives", () => {
  // navy kanji, red 中, green 發, gold 菊, orange 秋, blossom pink, the dots blue-grey ring.
  for (const ink of [
    [45, 65, 109],
    [222, 57, 45],
    [42, 164, 106],
    [232, 168, 53],
    [232, 120, 24],
    [250, 173, 203],
    [130, 150, 175],
    [46, 140, 88],
  ])
    assert.equal(classifyPixel(...ink), null, `ink ${ink} must not read as another slot`);
});

test("A TRANSPARENT PIXEL IS NOT AUDITED, and a semi-transparent one is not opaque", () => {
  const a = auditImage(
    img([
      [243, 241, 232, 0],
      [45, 65, 109, 255],
      [243, 241, 232, 100],
    ]),
  );
  assert.equal(a.opaque, 1);
  assert.equal(a.foreign, 0);
});

test("THE INK BBOX IS THE GLYPH'S OWN EXTENT, measured over every non-transparent pixel", () => {
  const px = [];
  for (let i = 0; i < 16; i++) px.push([0, 0, 0, 0]);
  px[5] = [45, 65, 109, 255];
  px[10] = [45, 65, 109, 255];
  assert.equal(auditImage(img(px)).inkBbox, "2x2");
});

test("FIRES ON THE FROZEN BAD CORPUS: 39 of 42 over 2%, and 30 of 42 share one 77x84 ink box", (t) => {
  if (skipInPublicClone(t)) return;
  const a = familyAudit(join(FIXTURES, "tile-faces"));
  assert.equal(a.files, 42);
  assert.equal(a.over.length, 39, "V§C.1 measured 39 of 42 holding another slot's pixels");
  assert.equal(a.bboxMode.bbox, "77x84");
  assert.equal(a.bboxMode.count, 30, "V§C.1 measured 30 of 42 at exactly 77x84");
  assert.ok(a.bboxMode.share > 0.5, "a mode this size is the whole point of the check");
});

test("FIRES ON THE FROZEN BINDINGS: 2 double-bound textures, hint_pressed from 2 controls", (t) => {
  if (skipInPublicClone(t)) return;
  const b = bindingsAudit(join(FIXTURES, "bindings", "icon-role-bindings.json"));
  assert.equal(b.roles, 5);
  assert.equal(b.distinctTextures, 3);
  assert.equal(b.doubleBound.length, 2);
  assert.deepEqual(b.sharedSignals.find(([s]) => s === "hint_pressed")[1], [
    "tool_left",
    "tool_centre",
  ]);
  assert.equal(b.sharedSignals.find(([s]) => s === "pause_pressed")[1].length, 3);
  assert.deepEqual(b.placeholders, ["tool_left", "tool_centre", "tool_right"]);
});

function manifestFile(faces, extra = {}) {
  const dir = makeTempDir("crop-audit-");
  const p = join(dir, "identity.json");
  writeFileSync(p, JSON.stringify({ schemaVersion: 1, slotCount: faces.length, faces, ...extra }));
  return p;
}

test("A MISSING SLOT AND A DOUBLE-CITED CLUSTER ARE BOTH PROBLEMS", () => {
  const p = manifestFile([
    { index: 0, glyph: "a", identity: "observed", board: { cluster: 7, reads: "a" } },
    { index: 2, glyph: "b", identity: "observed", board: { cluster: 7, reads: "b" } },
  ]);
  const a = manifestAudit(p);
  assert.ok(a.problems.some((x) => x.includes("index 1 is missing")));
  assert.ok(a.problems.some((x) => x.includes("both cite cluster")));
});

test("AN UNCITED SLOT MUST SAY unknown-unfilmed — completeness is not identity", () => {
  const bad = manifestAudit(manifestFile([{ index: 0, glyph: "a", identity: "observed" }]));
  assert.ok(
    bad.problems.some((x) => x.includes("neither a citation nor research/unknown-unfilmed")),
  );
  const ok = manifestAudit(manifestFile([{ index: 0, glyph: "a", identity: "unknown-unfilmed" }]));
  assert.deepEqual(ok.problems, []);
  assert.equal(ok.unfilmed, 1);
});

test("`research` is its own identity channel, and it must cite a basis", () => {
  const uncited = manifestAudit(
    manifestFile([{ index: 0, glyph: "dots-2", identity: "research" }]),
  );
  assert.ok(uncited.problems.some((x) => x.includes("no basis")));
  const ok = manifestAudit(
    manifestFile([
      {
        index: 0,
        glyph: "dots-2",
        identity: "research",
        basis: "the standard mahjong set — 9 dots, 9 bamboo, 9 characters, 4 winds, 3 dragons",
      },
    ]),
  );
  assert.deepEqual(ok.problems, []);
  assert.equal(ok.researched, 1);
  assert.equal(ok.observed, 0, "research is NOT observed — it was never seen in the footage");
  assert.equal(ok.unfilmed, 0, "and it is not unknown either — it is a cited claim");
});

test("TRAY/BOARD DISAGREEMENT IS A HARD FAILURE, never a tiebreak", () => {
  const a = manifestAudit(
    manifestFile([
      {
        index: 0,
        glyph: "西",
        identity: "observed",
        board: { cluster: 5, reads: "西" },
        tray: { cell: "r1c1", reads: "北" },
      },
    ]),
  );
  assert.ok(a.problems.some((x) => x.includes("TRAY/BOARD DISAGREEMENT")));
});

test("AN UNSIGNED MANIFEST IS PENDING, NOT A PASS — and a stale signature is not a pass either", () => {
  const p = manifestFile([{ index: 0, glyph: "a", identity: "unknown-unfilmed" }]);
  const pending = manifestAudit(p);
  assert.equal(pending.approval.status, "PENDING APPROVAL");
  assert.equal(run(["--manifest", p], () => {}).ok, false, "no stamp means the mode does not pass");
  writeFileSync(
    join(dirname(p), "identity-approval.json"),
    JSON.stringify({ approver: "someone", date: "2026-08-10", manifestSha256: "deadbeef" }),
  );
  assert.equal(manifestAudit(p).approval.status, "STALE");
  writeFileSync(
    join(dirname(p), "identity-approval.json"),
    JSON.stringify({
      approver: "the director",
      date: "2026-08-10",
      manifestSha256: pending.sha256,
    }),
  );
  const signed = manifestAudit(p);
  assert.equal(signed.approval.status, "SIGNED");
  assert.equal(run(["--manifest", p], () => {}).ok, true);
});

test("A CLEAN SINGLE-GLYPH FAMILY PASSES BOTH HALVES", () => {
  const dir = makeTempDir("clean-family-");
  mkdirSync(dir, { recursive: true });
  for (let n = 0; n < 4; n++) {
    const px = [];
    for (let i = 0; i < 64; i++) px.push([0, 0, 0, 0]);
    for (let i = 0; i <= n + 2; i++) px[i + 9] = [45, 65, 109, 255]; // a different extent each time
    writeFileSync(join(dir, `f${n}.png`), encodePng(img(px, 8, 8)));
  }
  const a = familyAudit(dir);
  assert.equal(a.over.length, 0);
  assert.ok(a.bboxMode.share <= 0.5);
});

test("THE CLI REFUSES AMBIGUITY RATHER THAN GUESSING A MODE", () => {
  assert.throws(() => parseArgs([]), /exactly one of/);
  assert.throws(() => parseArgs(["--family", "x", "--manifest", "y"]), /exactly one of/);
  assert.throws(() => parseArgs(["--family", "x"]), /--family needs --dir/);
  assert.throws(() => parseArgs(["--nope", "x"]), /unknown flag/);
  assert.throws(() => parseArgs(["--family"]), /needs a value/);
  assert.throws(
    () => parseArgs(["--manifest", "m", "--smoothness"]),
    /--smoothness belongs to --family/,
  );
  assert.equal(parseArgs(["--family", "f", "--dir", "d", "--smoothness"]).smoothness, true);
});

test("--smoothness FIRES ON THE FROZEN GHOSTED BACKDROP and passes a real capture crop", (t) => {
  if (skipInPublicClone(t)) return;
  const frozen = smoothnessAudit(join(FIXTURES, "backdrop"), "backdrop");
  assert.equal(frozen.files, 1);
  assert.equal(frozen.failing.length, 1, "the median-filled plate must be out of band");
  assert.equal(frozen.rows[0].flat, 25);
  assert.equal(
    run(["--family", "backdrop", "--dir", join(FIXTURES, "backdrop"), "--smoothness"], () => {}).ok,
    false,
  );

  // A plate cut from footage keeps the capture's own grain: no patch is flat by construction.
  const dir = makeTempDir("plate-ok-");
  const w = 400,
    h = 500,
    data = new Uint8Array(w * h * 4);
  let s = 3;
  for (let i = 0; i < w * h; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const n = ((s >>> 16) % 1000) / 1000 - 0.5;
    const base = 30 + (60 * Math.floor(i / w)) / h;
    data.set(
      [
        Math.round(base * 0.5 + n * 1.5),
        Math.round(base + n * 1.5),
        Math.round(base * 0.65 + n * 1.5),
        255,
      ],
      i * 4,
    );
  }
  writeFileSync(join(dir, "backdrop-image.png"), encodePng({ width: w, height: h, data }));
  assert.equal(run(["--family", "backdrop", "--dir", dir, "--smoothness"], () => {}).ok, true);
});
