// @policy-test
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { mandatedLineCount } from "./line-cap-frozen.mjs";

// THE 300-LINE CAP, made a RATCHET rather than a sentence (doctrine Non-negotiable #8). Every file
// already over the cap freezes at a CEILING measured today; the test fails the moment one grows past
// it, so an oversized file can only ever get smaller. New modules carry no legacy and owe the flat
// 300. Counting is `readFileSync(...).split("\n").length` — the same measure the plan set the numbers
// with, and no shell pipe (which truncates silently).
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
// Minus the mandated one-line stamp / help gate (line-cap-frozen.mjs mandatedLineCount) — not module code.
const lineCount = (rel) => {
  const text = readFileSync(join(REPO_ROOT, rel), "utf8");
  return text.split("\n").length - mandatedLineCount(text);
};

// Files already over 300, each frozen at its current height. LOWER an entry when the file shrinks;
// it may never be raised without a reason.
const CEILINGS = {
  // Perception touched these two oversized files without growing them (counted with the trailing newline, 2026-12-09).
  ".playdreams/scripts/jen-generate.mjs": 768,
  ".playdreams/scripts/jen-generate-cli.mjs": 637,
  // Lowered 773 -> 717 (Task 1.7 synthetic extraction), raised -> 723 for the D10 controls-witness
  // context threading (engine + record path in `c`, completion map entry). Raised 723 -> 729 for Task
  // 2.7: the agent-mediated provenance overlay (retain the resolved adapter + call `provenancePass`).
  ".playdreams/scripts/reference-route.mjs": 729,
  // A DATA manifest that grows one entry per verifier row; the controls-witness row (D10, Task 1.10)
  // pushed it over the flat 300. Frozen here like reference-route.mjs — a row is not extractable.
  // Raised 325 -> 340 for Task 1.12: the controls-witness row's `unverifiedWhen` now also names the
  // missing/malformed play-witness.json gap (a producer existing is not a witness being measured).
  // Raised 340 -> 348 for Task 2.7: the `agent-mediated` UNVERIFIED_CLASS + its doc, and the
  // `provenanceSensitive` flag on the three capture-dependent rows.
  ".playdreams/scripts/reference-route-manifest.mjs": 348,
  ".playdreams/scripts/art-wired.mjs": 383,
  ".playdreams/scripts/materiality.mjs": 615,
  // Raised 2207 -> 2209: the empty-container refusal (A09); its logic lives in lib/required-fields.mjs,
  // only the import and the one call land here.
  ".playdreams/scripts/reference-measurements.mjs": 2181,
  ".playdreams/scripts/capability-matrix.mjs": 280,
  ".playdreams/scripts/footage-sweep.mjs": 638,
  // Lowered for Task 1.7's seam extractions (CLIs -> run-*-cli.mjs; CHECKS -> verify-feature-checks.mjs).
  // Raised 269 -> 271 for Task 1.12: the resolved result now also carries `stdout` (the controls
  // witness parses [WITNESS] lines from a PNG-less run) — a two-line runtime addition, not extractable.
  // Raised 271 -> 275 for idx37: per-run isolated user:// wiring (import + userDirFn param +
  // withIsolatedUser destructure + finalize(run)). The logic itself was EXTRACTED to
  // lib/isolated-user-dir.mjs; only this non-extractable call-site wiring remains.
  // Lowered 275 -> 252 (Wave 5 terra fixes): checkCaptureDims moved to lib/capture-size.mjs.
  ".playdreams/scripts/run-capture.mjs": 252,
  // Raised 499 -> 503 for idx37: the same per-run isolated user:// wiring (import + userDirFn param +
  // withIsolatedUser destructure + finalize(run)); the helpers live in lib/isolated-user-dir.mjs.
  // Lowered 503 -> 372 (Wave 4): the import warmup and boot-only mode were extracted
  // (lib/godot-import.mjs, run-smoke-boot-only.mjs). Lowered 372 -> 351: parseGutTotals moved to
  // lib/gut-totals.mjs.
  ".playdreams/scripts/run-smoke.mjs": 351,
  ".playdreams/scripts/verify-feature.mjs": 174,
  ".playdreams/hooks/verify-feature-gate.mjs": 294,
  ".playdreams/scripts/leakage-canary.mjs": 710,
  // Lowered 490 -> 393 (Task 2.3): the CLI driver moved to player-driven-cli.mjs.
  // Lowered 393 -> 380: changedAreaFraction moved to motion-verdict.mjs.
  ".playdreams/scripts/player-driven.mjs": 380,
  ".playdreams/scripts/plan-lint.mjs": 222,
  ".playdreams/scripts/reference-vocabulary.mjs": 325,
};

for (const [file, ceiling] of Object.entries(CEILINGS)) {
  test(`line budget: ${file} <= ${ceiling}`, () => {
    const n = lineCount(file);
    assert.ok(
      n <= ceiling,
      `${file} is ${n} lines, over its frozen ceiling of ${ceiling}. Extract, do not raise the ceiling.`,
    );
  });
}

// The engine-agnostic reference-route seam modules carry no legacy — the flat 300 applies from their
// first commit. Only the ones already on disk are checked, so this test tracks the arc as its later
// modules land.
const NEW_MODULES = [
  ".playdreams/scripts/materiality-engines.mjs",
  ".playdreams/scripts/art-wired-cli.mjs",
  ".playdreams/scripts/source-fingerprint.mjs",
  ".playdreams/scripts/reference-engine-adapter.mjs",
  ".playdreams/scripts/art-scene-binding-select.mjs",
  ".playdreams/scripts/art-scene-binding-unity.mjs",
  ".playdreams/hooks/reference-completion-gate.mjs",
  ".playdreams/hooks/footage-remedy.mjs",
  ".playdreams/scripts/plan-lint-cli.mjs",
  ".playdreams/scripts/design-provenance.mjs",
  ".playdreams/scripts/plan-lint-reference.mjs",
  ".playdreams/scripts/reference-completion-checks.mjs",
  ".playdreams/scripts/reference-stage-order.mjs",
  ".playdreams/scripts/lib/reference-stage-fixture.mjs",
  ".playdreams/scripts/verify-feature-checks.mjs",
  ".playdreams/scripts/run-capture-cli.mjs",
  ".playdreams/scripts/run-smoke-cli.mjs",
  ".playdreams/scripts/run-smoke-boot-only.mjs",
  ".playdreams/scripts/reference-route-synthetic.mjs",
  ".playdreams/scripts/footage-sweep-cli.mjs",
  ".playdreams/scripts/footage-sweep-rate.mjs",
  ".playdreams/scripts/reference-measurements-lookup.mjs",
  ".playdreams/scripts/capability-matrix-table.mjs",
  ".playdreams/scripts/play-witness.mjs",
  ".playdreams/scripts/controls-witness-godot.mjs",
  ".playdreams/scripts/player-driven-cli.mjs",
  ".playdreams/scripts/player-driven-unity.mjs",
  ".playdreams/scripts/leakage-canary-decl.mjs",
  ".playdreams/scripts/leakage-canary-terms-cli.mjs",
  ".playdreams/hooks/unity-mcp-action-gate.mjs",
  ".playdreams/scripts/balancing-seed.mjs",
  ".playdreams/scripts/balancing-validate.mjs",
  ".playdreams/scripts/gdd-values-lint.mjs",
  ".playdreams/hooks/gdd-balancing-gate.mjs",
  // Nano Banana 3 perception (2026-12-09)
  ".playdreams/scripts/art-gen-args.mjs",
  ".playdreams/scripts/art-gen-job-plan.mjs",
  ".playdreams/scripts/art-gen-job.mjs",
  ".playdreams/scripts/art-gen-args-perceive.mjs",
  ".playdreams/scripts/art-gen-perceive.mjs",
  ".playdreams/scripts/art-gen-perceive-decode.mjs",
  ".playdreams/scripts/art-gen-perceive-deliver.mjs",
  ".playdreams/scripts/art-gen-price.mjs",
  ".playdreams/scripts/jen-generate-perceive.mjs",
  ".playdreams/scripts/perception-prompts.mjs",
  ".playdreams/scripts/perception-geometry.mjs",
  ".playdreams/scripts/perception-decode.mjs",
  ".playdreams/scripts/perception-depth.mjs",
  ".playdreams/scripts/perception-outputs.mjs",
  ".playdreams/scripts/png-codec.mjs",
  ".playdreams/scripts/playdreams-mcp/actions-art-extract.mjs",
];

test("every new reference-seam module on disk is within the flat 300-line cap", () => {
  const over = NEW_MODULES.filter((f) => existsSync(join(REPO_ROOT, f))).filter(
    (f) => lineCount(f) > 300,
  );
  assert.deepEqual(over, [], `these new modules exceed the 300-line cap: ${over.join(", ")}`);
});
