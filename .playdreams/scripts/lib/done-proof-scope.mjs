// done-proof-scope — WHEN the "done" checks apply (lane, stage, status, engine, project markers) and the
// turn-end message for missing records. Split out of done-proof.mjs (300-line cap); re-exported by
// hooks/verify-feature-gate.mjs.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { footageRemedy } from "../../hooks/footage-remedy.mjs";
import { resolveGameRoot } from "../game-dir.mjs";
import { FEATURE_VERIFY } from "../paths.mjs";
import { checksRemedy } from "../verify-feature-checks.mjs";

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
  if (stage !== "implementation" && (referenceProject || engine === "web"))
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
  return { run: true, reason: "production feature marked done — verifying" };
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

// terra R3: the web marker is under the CONFIGURED game root (resolveGameRoot), not the repo root.
export function packageJsonPresent(cwd) {
  try {
    return nodeFs.existsSync(nodePath.join(resolveGameRoot(cwd), "package.json"));
  } catch {
    return false; // fail open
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
