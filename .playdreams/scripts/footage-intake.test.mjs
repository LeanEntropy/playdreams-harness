import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  approveQuality,
  beginIntake,
  computeToken,
  corpusEntries,
  corpusPaths,
  corpusSpans,
  downstreamSpanSet,
  IntakeRefusal,
  markRegistered,
  plateOperation,
  recordClassifications,
  requireValidatedSpans,
  validateSpanSelection,
} from "./footage-intake.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

// These are INTEGRATION tests: they drive the operational entry points against a real state file on
// disk and assert the entry point REFUSES. They are deliberately not unit tests of the predicates —
// finding #6 was that the predicates were right and nothing had to consult them.

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, "footage-intake.mjs");

const ANALYSIS = {
  ok: true,
  video: "clip.mp4",
  source: { durationS: 30, fps: 30, width: 1080, height: 1920 },
  spans: [
    { id: "span-01", startS: 0, endS: 8, openedBy: "clip-start", cutStrength: 1, ambiguous: false },
    {
      id: "span-02",
      startS: 8,
      endS: 20,
      openedBy: "scene-cut",
      cutStrength: 0.8,
      ambiguous: false,
    },
    {
      id: "span-03",
      startS: 20,
      endS: 30,
      openedBy: "motion-change",
      cutStrength: 0.3,
      ambiguous: true,
    },
  ],
  validated: false,
};
const CLASSIFICATIONS = {
  "span-01": { regime: "static", shakeOnly: false },
  "span-02": { regime: "affine", shakeOnly: true },
  "span-03": { regime: "unknown", shakeOnly: false },
};
const GOOD_METRICS = {
  plateSharpness: 0.8,
  ghosting: 0.05,
  maskStability: 0.9,
  inlierRatio: 0.85,
  temporalConsistency: 0.9,
};

// A fresh intake sandbox. `to` walks the machine forward through the REAL entry points only.
function sandbox(to = "analysed") {
  const dir = makeTempDir("pd-intake-");
  const analysisPath = path.join(dir, "footage-analysis.json");
  const statePath = path.join(dir, "intake-state.json");
  writeFileSync(analysisPath, JSON.stringify(ANALYSIS, null, 2));
  const ctx = { dir, analysisPath, statePath };
  beginIntake({ analysisPath, statePath });
  if (to === "analysed") return ctx;
  recordClassifications({ classifications: CLASSIFICATIONS, statePath });
  if (to === "classified") return ctx;
  validateSpanSelection({ selectedIds: ["span-02"], statePath });
  if (to === "spans-validated") return ctx;
  markRegistered({ spanIds: ["span-02"], statePath });
  if (to === "registered") return ctx;
  approveQuality({ metricsBySpan: { "span-02": GOOD_METRICS }, statePath });
  return ctx;
}
const state = (ctx) => JSON.parse(readFileSync(ctx.statePath, "utf8"));
const write = (ctx, s) => writeFileSync(ctx.statePath, JSON.stringify(s, null, 2));
const refuses = (fn, code) =>
  assert.throws(
    fn,
    (e) => e instanceof IntakeRefusal && (!code || e.refusal === code),
    `expected refusal ${code}`,
  );

// ── the happy path exists (a gate that cannot pass is not a gate) ─────────────

test("the full intake path issues permission and hands a span set downstream", () => {
  const ctx = sandbox("quality-approved");
  const out = downstreamSpanSet(ctx.statePath);
  assert.equal(out.ok, true);
  assert.deepEqual(
    out.spans.map((s) => s.id),
    ["span-02"],
  );
  assert.equal(out.spans[0].classification.regime, "affine");
  assert.equal(plateOperation({ spanId: "span-02", stateOrPath: ctx.statePath }).ok, true);
});

// ── BYPASS: acting before the user validated the span set ────────────────────

test("BYPASS BLOCKED — plate-class work refuses before user span validation", () => {
  const ctx = sandbox("classified");
  refuses(
    () =>
      plateOperation({
        spanId: "span-02",
        operation: "background-plate",
        stateOrPath: ctx.statePath,
      }),
    "stage-not-reached",
  );
});

test("BYPASS BLOCKED — the downstream handoff refuses before user span validation", () => {
  const ctx = sandbox("classified");
  refuses(() => downstreamSpanSet(ctx.statePath), "stage-not-reached");
});

test("BYPASS BLOCKED — registration cannot be claimed before validation", () => {
  const ctx = sandbox("classified");
  refuses(
    () => markRegistered({ spanIds: ["span-02"], statePath: ctx.statePath }),
    "stage-not-reached",
  );
});

test("BYPASS BLOCKED — quality cannot be approved before validation", () => {
  const ctx = sandbox("classified");
  refuses(
    () => approveQuality({ metricsBySpan: { "span-02": GOOD_METRICS }, statePath: ctx.statePath }),
    "stage-not-reached",
  );
});

test("BYPASS BLOCKED — an intake that never started refuses every entry point", () => {
  const dir = makeTempDir("pd-intake-");
  const statePath = path.join(dir, "intake-state.json");
  refuses(() => downstreamSpanSet(statePath), "no-intake-state");
  refuses(() => plateOperation({ spanId: "span-02", stateOrPath: statePath }), "no-intake-state");
});

// ── BYPASS: a span set nobody selected ───────────────────────────────────────

test("BYPASS BLOCKED — mixed footage cannot be consumed without a user selection", () => {
  const ctx = sandbox("classified");
  // Three regimes and an ambiguous boundary: the clip-level refusal fires until the user picks.
  refuses(
    () => validateSpanSelection({ selectedIds: [], statePath: ctx.statePath }),
    "mixed-or-ambiguous-footage-requires-user-validated-spans",
  );
  refuses(
    () => validateSpanSelection({ selectedIds: ["span-99"], statePath: ctx.statePath }),
    "mixed-or-ambiguous-footage-requires-user-validated-spans",
  );
  // A selection naming a span this clip never produced is refused at the id level, even alongside a
  // real one — an unknown id is an error, never a silent no-op.
  refuses(
    () => validateSpanSelection({ selectedIds: ["span-02", "span-99"], statePath: ctx.statePath }),
    "span-selection-refused",
  );
});

test("BYPASS BLOCKED — a span outside the validated set is refused plate-class work", () => {
  const ctx = sandbox("spans-validated");
  refuses(
    () => plateOperation({ spanId: "span-01", stateOrPath: ctx.statePath }),
    "unvalidated-span",
  );
  refuses(
    () => markRegistered({ spanIds: ["span-03"], statePath: ctx.statePath }),
    "unvalidated-span",
  );
});

test("BYPASS BLOCKED — a shake-only span refuses plate work until registration has run", () => {
  const ctx = sandbox("spans-validated");
  refuses(
    () =>
      plateOperation({
        spanId: "span-02",
        operation: "temporal-median",
        stateOrPath: ctx.statePath,
      }),
    "plate-operation-refused",
  );
  markRegistered({ spanIds: ["span-02"], statePath: ctx.statePath });
  assert.equal(plateOperation({ spanId: "span-02", stateOrPath: ctx.statePath }).ok, true);
});

// ── BYPASS: emitting downstream before post-registration quality approval ────

test("BYPASS BLOCKED — the downstream handoff refuses before quality approval", () => {
  const ctx = sandbox("registered");
  refuses(() => downstreamSpanSet(ctx.statePath), "stage-not-reached");
  // …and plate-class work is still allowed at this stage: they are different permissions.
  assert.equal(plateOperation({ spanId: "span-02", stateOrPath: ctx.statePath }).ok, true);
});

test("BYPASS BLOCKED — an UNMEASURED quality metric drops the span, and nothing is emitted", () => {
  const ctx = sandbox("registered");
  refuses(
    () =>
      approveQuality({
        metricsBySpan: { "span-02": { ...GOOD_METRICS, ghosting: undefined } },
        statePath: ctx.statePath,
      }),
    "all-spans-dropped",
  );
  refuses(() => downstreamSpanSet(ctx.statePath), "stage-not-reached");
});

test("BYPASS BLOCKED — quality approval refuses over an unregistered span that needs registration", () => {
  const ctx = sandbox("spans-validated");
  refuses(
    () => approveQuality({ metricsBySpan: { "span-02": GOOD_METRICS }, statePath: ctx.statePath }),
    "registration-missing",
  );
});

// ── BYPASS: hand-written state ───────────────────────────────────────────────

test("BYPASS BLOCKED — a hand-stamped stage with no token is refused", () => {
  const ctx = sandbox("classified");
  const s = state(ctx);
  s.stage = "quality-approved";
  s.selected = ["span-02"];
  write(ctx, s);
  refuses(() => downstreamSpanSet(ctx.statePath), "no-token");
  refuses(() => plateOperation({ spanId: "span-02", stateOrPath: ctx.statePath }), "no-token");
});

test("BYPASS BLOCKED — a selection edited after the gate invalidates the token", () => {
  const ctx = sandbox("quality-approved");
  const s = state(ctx);
  s.selected = ["span-01", "span-02"]; // quietly widen the approved set
  write(ctx, s);
  refuses(() => downstreamSpanSet(ctx.statePath), "token-mismatch");
});

test("BYPASS BLOCKED — a hand-edited registration list invalidates the token", () => {
  const ctx = sandbox("spans-validated");
  const s = state(ctx);
  s.registered = ["span-02"]; // claim registration without running it
  write(ctx, s);
  refuses(
    () => plateOperation({ spanId: "span-02", stateOrPath: ctx.statePath }),
    "token-mismatch",
  );
});

test("BYPASS BLOCKED — re-classifying after validation drops every permission", () => {
  const ctx = sandbox("quality-approved");
  recordClassifications({
    classifications: { ...CLASSIFICATIONS, "span-02": { regime: "static", shakeOnly: false } },
    statePath: ctx.statePath,
  });
  refuses(() => downstreamSpanSet(ctx.statePath), "stage-not-reached");
});

test("BYPASS BLOCKED — a state whose token does not match the ANALYSIS on disk is refused", () => {
  const ctx = sandbox("quality-approved");
  // The analysis is re-cut (different boundaries) after the user validated the old one.
  const recut = { ...ANALYSIS, spans: ANALYSIS.spans.map((s) => ({ ...s, endS: s.endS + 1 })) };
  writeFileSync(ctx.analysisPath, JSON.stringify(recut, null, 2));
  refuses(() => downstreamSpanSet(ctx.statePath), "analysis-changed");
  refuses(
    () => plateOperation({ spanId: "span-02", stateOrPath: ctx.statePath }),
    "analysis-changed",
  );
});

test("BYPASS BLOCKED — a state pointing at a deleted analysis cannot be validated", () => {
  const ctx = sandbox("quality-approved");
  const s = state(ctx);
  s.analysisPath = path.join(ctx.dir, "gone.json");
  write(ctx, s);
  refuses(() => downstreamSpanSet(ctx.statePath), "analysis-missing");
});

test("a token forged for the wrong stage does not satisfy the stage it is filed under", () => {
  const ctx = sandbox("registered");
  const s = state(ctx);
  s.stage = "quality-approved";
  s.tokens["quality-approved"] = computeToken(s, "spans-validated"); // copy the earlier permission
  write(ctx, s);
  refuses(() => downstreamSpanSet(ctx.statePath), "token-mismatch");
});

test("requireValidatedSpans is the one gate, and it refuses an unknown stage rather than passing", () => {
  const ctx = sandbox("quality-approved");
  refuses(() => requireValidatedSpans(ctx.statePath, { stage: "whatever" }), "unknown-stage");
  assert.equal(requireValidatedSpans(ctx.statePath).spans.length, 1);
});

// ── the CLI is an operational entry point too ────────────────────────────────

test("the CLI refuses (exit 1, named refusal) instead of emitting an unvalidated span set", () => {
  const ctx = sandbox("classified");
  let code = 0;
  let stderr = "";
  try {
    execFileSync(process.execPath, [CLI, "downstream", "--state", ctx.statePath], {
      windowsHide: true,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (e) {
    code = e.status;
    stderr = String(e.stderr);
  }
  assert.equal(code, 1);
  assert.match(stderr, /intake REFUSED \(stage-not-reached\)/);
});

test("the CLI emits the span set once every gate has actually run", () => {
  const ctx = sandbox("quality-approved");
  const out = execFileSync(process.execPath, [CLI, "downstream", "--state", ctx.statePath], {
    windowsHide: true,
    encoding: "utf8",
  });
  const doc = JSON.parse(out);
  assert.equal(doc.ok, true);
  assert.deepEqual(
    doc.spans.map((s) => s.id),
    ["span-02"],
  );
});

// ── THE MULTI-CLIP CORPUS ────────────────────────────────────────────────────
//
// The token hashed ONE analysis file. On a four-clip corpus that meant editing or swapping any of
// the other three left the `quality-approved` token verifying clean — the exact failure the token
// exists to prevent. Every test below drives the real entry points.

// A second clip's analysis, with CLIP-QUALIFIED ids so the corpus does not collide.
const CLIP2 = (clipId) => ({
  ok: true,
  video: `${clipId}.mp4`,
  clipId,
  source: { durationS: 24, fps: 30, width: 1080, height: 1920 },
  spans: [
    {
      id: `${clipId}-span-01`,
      startS: 0,
      endS: 9,
      openedBy: "clip-start",
      cutStrength: 1,
      ambiguous: false,
    },
    {
      id: `${clipId}-span-02`,
      startS: 9,
      endS: 24,
      openedBy: "scene-cut",
      cutStrength: 0.9,
      ambiguous: false,
    },
  ],
  validated: false,
});

function corpusSandbox({ collide = false } = {}) {
  const dir = makeTempDir("pd-corpus-");
  const statePath = path.join(dir, "intake-state.json");
  const aPath = path.join(dir, "footage-analysis-clip-01.json");
  const bPath = path.join(dir, "footage-analysis-clip-02.json");
  writeFileSync(aPath, JSON.stringify({ ...ANALYSIS, clipId: "clip-01" }, null, 2));
  writeFileSync(
    bPath,
    JSON.stringify(collide ? { ...ANALYSIS, clipId: "clip-02" } : CLIP2("clip-02"), null, 2),
  );
  return { dir, statePath, aPath, bPath };
}

test("BACK-COMPAT: a legacy single-analysis state hashes to the SAME token as before", () => {
  const ctx = sandbox("quality-approved");
  const legacy = state(ctx);
  assert.equal(legacy.analyses, undefined, "a single-analysis state grows no corpus field");
  assert.deepEqual(corpusEntries(legacy), [], "no corpus, no corpus line");
  // The pre-port derivation, reproduced literally: no corpus clause in the hashed string.
  const before = createHash("sha256")
    .update(
      [
        "pd-intake-v1",
        "quality-approved",
        legacy.analysisSha,
        [...legacy.selected].sort().join(","),
        [...legacy.registered].sort().join(","),
        Object.entries(legacy.classifications)
          .map(([id, c]) => `${id}:${c?.regime ?? "unknown"}:${c?.shakeOnly ? 1 : 0}`)
          .sort()
          .join("|"),
        [...legacy.droppedByQuality].sort().join(","),
      ].join("\n"),
      "utf8",
    )
    .digest("hex");
  assert.equal(computeToken(legacy, "quality-approved"), before);
  assert.equal(legacy.tokens["quality-approved"], before, "the stamped token is unchanged too");
});

test("a corpus records every analysis, and the token moves when any of them does", () => {
  const ctx = corpusSandbox();
  beginIntake({
    analyses: [
      { clipId: "clip-01", path: ctx.aPath },
      { clipId: "clip-02", path: ctx.bPath },
    ],
    statePath: ctx.statePath,
  });
  const s0 = state(ctx);
  assert.deepEqual(
    corpusEntries(s0).map((a) => a.clipId),
    ["clip-01", "clip-02"],
  );
  assert.deepEqual(corpusPaths(s0), [ctx.aPath, ctx.bPath]);
  assert.deepEqual(
    corpusSpans(s0).map((sp) => sp.id),
    ["span-01", "span-02", "span-03", "clip-02-span-01", "clip-02-span-02"],
    "the whole corpus is enumerable, not just the primary",
  );

  const token = computeToken(s0, "spans-validated");
  // Edit the SECOND clip — the one the old token never touched.
  const mutated = JSON.parse(JSON.stringify(s0));
  mutated.analyses[1].sha = `${"0".repeat(63)}1`;
  assert.notEqual(computeToken(mutated, "spans-validated"), token);
});

// FIRES: this is the bug. Approve the corpus, then edit a NON-PRIMARY clip's analysis on disk.
test("FIRES: editing any clip of the corpus invalidates the permission, not just the first", () => {
  const ctx = corpusSandbox();
  beginIntake({
    analyses: [
      { clipId: "clip-01", path: ctx.aPath },
      { clipId: "clip-02", path: ctx.bPath },
    ],
    statePath: ctx.statePath,
  });
  recordClassifications({ classifications: CLASSIFICATIONS, statePath: ctx.statePath });
  validateSpanSelection({ selectedIds: ["span-02"], statePath: ctx.statePath });
  assert.equal(requireValidatedSpans(ctx.statePath).ok, true, "sanity: the corpus verifies clean");

  const swapped = CLIP2("clip-02");
  swapped.spans[1].endS = 23.5; // a different window under the same id
  writeFileSync(ctx.bPath, JSON.stringify(swapped, null, 2));
  refuses(() => requireValidatedSpans(ctx.statePath), "analysis-changed");
  assert.throws(
    () => requireValidatedSpans(ctx.statePath),
    /clip-02.*least-checked member/s,
    "the refusal names the clip that moved",
  );
});

test("a corpus whose span ids COLLIDE is refused at beginIntake, not at the first citation", () => {
  const ctx = corpusSandbox({ collide: true });
  refuses(
    () =>
      beginIntake({
        analyses: [
          { clipId: "clip-01", path: ctx.aPath },
          { clipId: "clip-02", path: ctx.bPath },
        ],
        statePath: ctx.statePath,
      }),
    "span-id-collision",
  );
});

test("beginIntake with neither an analysis nor a corpus refuses instead of writing an empty state", () => {
  const dir = makeTempDir("pd-corpus-");
  refuses(() => beginIntake({ statePath: path.join(dir, "intake-state.json") }), "no-analysis");
});

test("the CLI accepts --corpus clipId=path pairs", () => {
  const ctx = corpusSandbox();
  const out = execFileSync(
    process.execPath,
    [
      CLI,
      "begin",
      "--corpus",
      `clip-01=${ctx.aPath},clip-02=${ctx.bPath}`,
      "--state",
      ctx.statePath,
    ],
    { windowsHide: true, encoding: "utf8" },
  );
  const parsed = JSON.parse(out);
  assert.equal(parsed.analyses.length, 2);
  assert.deepEqual(
    parsed.analyses.map((a) => a.clipId),
    ["clip-01", "clip-02"],
  );
});
