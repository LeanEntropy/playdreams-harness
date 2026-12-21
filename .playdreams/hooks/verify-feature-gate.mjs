// Stop hook for completed production features. Godot can be configured or on PATH.
// Missing Godot warns and records unavailable verification for release. Web and Unity
// still require their project markers. With tools present the gate checks runner evidence.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { stampFreshness, writeVerifyRecord } from "../scripts/feature-verify-record.mjs";
import { gameDirRel, readConfig, resolveGameRoot } from "../scripts/game-dir.mjs";
import { EnvConfigError } from "../scripts/lib/env-layers.mjs";
import { resolveGodotBin } from "../scripts/lib/godot-bin.mjs";
import { thenTestFirst } from "../scripts/lib/test-first-store.mjs";
import { FEATURE_VERIFY, readJsonSafe as readJson, SCOPE_STATE } from "../scripts/paths.mjs";
import { resolvedReferenceAdapter } from "../scripts/reference-engine-adapter.mjs";
import { requireStage, stageBlockReason } from "../scripts/reference-stage-order.mjs";
import { isReferenceProject } from "../scripts/scope-state-reference.mjs";
import { featureVerdict } from "../scripts/verify-feature.mjs";
import { checksRemedy, featureChecksRequirement } from "../scripts/verify-feature-checks.mjs";
import { withArtGate } from "./art-verdict-gate.mjs";
import { footageRemedy } from "./footage-remedy.mjs";
import {
  analysedRoot,
  checkCoherence,
  hookRootOf,
  incoherenceDiagnostic,
  standDownNote,
} from "./hook-coherence.mjs";
// The reference project's route-level completion gate (own module, 300-line cap; re-exported below).
import {
  captureStaleReason,
  completionBlockPayload,
  referenceCompletionDecision,
  runReferenceCompletion,
  unvalidatedTerminalPayload,
  unverifiablePayload,
} from "./reference-completion-gate.mjs";

export { completionBlockPayload, referenceCompletionDecision, unvalidatedTerminalPayload };

const CLAIMED_DONE = "done";

// Only a nullish engine defaults to Godot. Unknown engines block reference projects.
export function gateDecision({
  lane,
  stage,
  featureStatus,
  godotPresent,
  engine,
  packageJsonPresent,
  unityPresent,
  referenceProject,
} = {}) {
  if (lane !== "production")
    return { run: false, reason: `lane ${lane ?? "?"} (gate is production-only)` };
  if (stage !== "implementation")
    return { run: false, reason: `stage ${stage ?? "?"} (gate is implementation-only)` };
  if (featureStatus !== CLAIMED_DONE)
    return { run: false, reason: `feature not claimed done (status ${featureStatus ?? "none"})` };
  const e = engine ?? "godot";
  if (e === "godot") {
    if (!godotPresent)
      return {
        run: "unverifiable",
        reason: "feature checks are UNVERIFIABLE here: no Godot binary (set GODOT_BIN)",
      };
  } else if (e === "web") {
    if (!packageJsonPresent)
      return { run: false, reason: "no package.json — cannot verify; skipping" };
  } else if (e === "unity") {
    if (!unityPresent)
      return { run: false, reason: "no Unity project found — cannot verify; skipping" };
  } else {
    return referenceProject
      ? { run: "unverifiable", reason: `unknown engine ${e}` }
      : { run: false, reason: `unknown engine ${e}` };
  }
  return { run: true, reason: "production impl feature marked done — verifying" };
}

// Look for Unity markers under the runners' configured game root.
export function unityProjectPresent(cwd, existsFn = nodeFs.existsSync) {
  try {
    const root = resolveGameRoot(cwd);
    return (
      existsFn(nodePath.join(root, "ProjectSettings", "ProjectVersion.txt")) ||
      existsFn(nodePath.join(root, "Assets"))
    );
  } catch {
    return false;
  }
}

// The Stop-hook "block" message (Claude Code reads {decision:"block", reason}). The records are
// TOOL-AUTHORED — the fix is to RUN the runners, never to hand-write the JSON. `engine` steers the
// engine-aware footage remedy (footageRemedy); absent/unknown reads as its universal `--frames` path.
export function blockPayload(verdict, { engine } = {}) {
  return {
    decision: "block",
    reason:
      `Feature marked done but verification is incomplete (${verdict.reason}). ` +
      `The ${FEATURE_VERIFY} records are written by the RUNNERS — do not hand-write them. Run: ` +
      `boot-smoke (\`node .playdreams/scripts/run-smoke.mjs\` | \`run-web-smoke.mjs --dir <abs>\` | Unity \`tests-run\` piped through \`unity-verify-record.mjs\`), ` +
      `the test suite (\`run-smoke.mjs --record-tests\` | \`run-web-smoke.mjs --full\` | \`unity-verify-record.mjs --section tests\`), ` +
      `and capture (\`run-capture.mjs <scene> <label>\` | \`run-web-capture.mjs\` | \`unity-verify-record.mjs --png <p>\`), then finish.` +
      checksRemedy(verdict) +
      (verdict.missing?.some((m) => m === "playerDriven" || m === "artWired")
        ? footageRemedy(engine)
        : ""),
  };
}

// The whole gate as a library call (the Stop dispatcher runs it in-process).
export function runVerifyGate({ cwd = process.cwd(), env = process.env, onPath } = {}) {
  const scopePath = nodePath.join(cwd, SCOPE_STATE);
  const state = readJson(scopePath);
  // A PRESENT-but-unreadable ledger is NOT "no ledger" (terra C2): we cannot prove it is not a
  // reference project at stage done, so we refuse rather than skip the turn-end gate. Absent => the
  // isReferenceProject(null) path below keeps today's ordinary-repo behaviour.
  if (!state && nodeFs.existsSync(scopePath))
    return {
      block: true,
      payload: unverifiablePayload(
        new Error(
          `the scope ledger ${SCOPE_STATE} is present but unreadable — cannot prove this is not a reference project`,
        ),
      ),
      featureId: "",
    };
  let packageJsonPresent = false;
  try {
    // terra R3: the web marker is under the CONFIGURED game root (resolveGameRoot), not the repo root.
    packageJsonPresent = nodeFs.existsSync(nodePath.join(resolveGameRoot(cwd), "package.json"));
  } catch {} // fail open

  // Reference projects supply the ordered stage walk as finalCheck.
  const perFeature = (engine, referenceProject, finalCheck) => {
    const fid = state?.feature?.id ?? "";
    const godot = (engine ?? "godot") === "godot";
    let configError, godotPresent;
    if (godot) {
      try {
        godotPresent = !!resolveGodotBin({ root: cwd, env, onPath });
      } catch (e) {
        if (!(e instanceof EnvConfigError)) throw e;
        configError = e;
      }
    }
    const decision = gateDecision({
      lane: state?.lane ?? "production",
      stage: state?.stage,
      featureStatus: state?.feature?.status ?? null,
      godotPresent,
      engine,
      packageJsonPresent,
      unityPresent: engine === "unity" ? unityProjectPresent(cwd) : false,
      referenceProject,
    });
    if (decision.run === "unverifiable" && godot) {
      if (configError)
        return { block: true, payload: unverifiablePayload(configError), featureId: fid };
      const status = decision.run;
      const mark = stampFreshness({ status, reason: decision.reason }, { featureId: fid });
      const saved = writeVerifyRecord("toolchain", mark, { root: cwd });
      const warning = decision.reason + (saved.ok ? "" : " — could not save verification status");
      return { block: false, status, warning, featureId: fid };
    }
    if (decision.run === "unverifiable")
      return {
        block: true,
        payload: unverifiablePayload(
          new Error(`${decision.reason} — resolve it with /select-engine`),
        ),
        featureId: fid,
      };
    if (!decision.run) return { block: false, skipReason: decision.reason };
    const recorded = readJson(nodePath.join(cwd, FEATURE_VERIFY));
    const finish = (result) => {
      const checked = thenTestFirst(result, cwd, state, fid);
      const gate = withArtGate(checked, { cwd, state, recorded, engine });
      if (!gate.block && godot && recorded?.toolchain?.status === "unverifiable") {
        const mark = stampFreshness({ status: "available" }, { featureId: fid });
        writeVerifyRecord("toolchain", mark, { root: cwd });
      }
      return gate;
    };
    if (finalCheck) return finish(finalCheck());
    // Records bind to the ACTIVE feature and verify epoch (a prior feature's or pre-fix record fails).
    // A footage-derived build (validated reference intake) also owes player-driven + art-wired.
    const verdict = featureVerdict(recorded ?? { smoke: null, tests: null, capture: null }, {
      scopeFeatureId: state?.feature?.id ?? null,
      featureStartedAt: state?.feature?.startedAt ?? null,
      requireFootageGates: state?.referenceIntake?.status === "validated",
      featureChecks: featureChecksRequirement(cwd, state?.feature?.id ?? null),
    });
    if (!verdict.ok)
      return { block: true, payload: blockPayload(verdict, { engine }), featureId: fid };
    return finish({ block: false });
  };

  // Reference projects fail closed on unknown engines and validator errors.
  // Preserve the raw config engine so the adapter can refuse it by name.
  if (isReferenceProject(state)) {
    try {
      const cfg = readConfig(cwd);
      // C1: RESOLVED config engine + engine gate resolved — never the pre-seeded Godot default.
      // Throws EngineUnknownError (/select-engine) on an unresolved gate or unsupported engine.
      const adapter = resolvedReferenceAdapter({ cfg, state });
      const engine = cfg?.engine;
      const gameDir = gameDirRel(cfg);
      const completion = referenceCompletionDecision({
        referenceProject: true,
        stage: state?.stage,
      });
      if (completion.run) return runReferenceCompletion({ state, cwd, engine, gameDir, adapter });
      // The ordered stage walk also checks source freshness after the feature epoch.
      return perFeature(engine, true, () => {
        // Task 1.7: a stale-revision capture blocks with a precise STALE before the freshness walk.
        const stale = captureStaleReason({ cwd, engine, gameDir, readJson });
        const u = stale
          ? null
          : requireStage("feature-complete", { root: cwd, state, engine, gameDir, adapter });
        const reason = stale ?? (u ? stageBlockReason(u) : null);
        return reason
          ? {
              block: true,
              payload: { decision: "block", reason },
              featureId: state?.feature?.id ?? "",
            }
          : { block: false };
      });
    } catch (err) {
      return {
        block: true,
        payload: unverifiablePayload(err),
        featureId: state?.feature?.id ?? "",
      };
    }
  }

  return perFeature(state?.engine?.engine ?? null, false);
}

// KEPT as an executable entrypoint even though stop-dispatch.mjs now runs this gate in-process:
// .claude/settings.json is SEED_IF_ABSENT, so a project that customized its settings keeps
// pre-consolidation wiring pointing straight at this file FOREVER and never receives the
// dispatcher. Deleting it would silently disable the gate for exactly those projects — so instead
// it carries the same loop guard and the same coherence precondition the dispatcher has.
if (isEntrypoint(import.meta.url)) {
  try {
    const { readStdinJson, logHookGateEvent } = await import("./hook-io.mjs");
    const payload = await readStdinJson();
    // Strict `=== true`: a malformed payload degrades to {}, and anything truthy-but-not-true must
    // not silently disarm the gate.
    const stopHookActive = payload?.stop_hook_active === true;
    const cwd = analysedRoot(payload);
    const coherence = checkCoherence({ hookRoot: hookRootOf(import.meta.url), projectRoot: cwd });
    if (!coherence.coherent) {
      process.stderr.write(incoherenceDiagnostic(coherence, "verify-feature"));
      await logHookGateEvent("verify-feature", "not-evaluated", {
        root: cwd,
        hookRoot: coherence.hookRoot,
        projectRoot: coherence.projectRoot,
        hookVersion: coherence.hookVersion ?? "",
        projectVersion: coherence.projectVersion ?? "",
      });
      process.exit(0);
    }
    const r = runVerifyGate({ cwd, env: process.env });
    if (r.warning) process.stderr.write(`[verify-feature-gate] ${r.warning}\n`);
    if (r.skipReason) {
      process.stderr.write(`[verify-feature-gate] skip: ${r.skipReason}\n`);
      process.exit(0);
    }
    if (r.block) {
      if (stopHookActive) {
        process.stderr.write(
          standDownNote("[verify-feature-gate]", "verify-feature", r.featureId ?? ""),
        );
        await logHookGateEvent("verify-feature", "standdown", { root: cwd, file: r.featureId });
        process.exit(0);
      }
      await logHookGateEvent("verify-feature", "block", { root: cwd, file: r.featureId });
      process.stdout.write(JSON.stringify(r.payload));
      process.exit(0); // the JSON carries the block; do not also hard-fail
    }
    process.exit(0);
  } catch (err) {
    process.stderr.write(`[verify-feature-gate] non-fatal: ${err.message}\n`);
    process.exit(0);
  }
}
