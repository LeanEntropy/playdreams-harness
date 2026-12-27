// Stop hook for completed production features. Godot can be configured or on PATH.
// Missing Godot warns and records unavailable verification for release. Web and Unity
// still require their project markers. The gate checks runner evidence against the code.
// The checks themselves live in scripts/lib/done-proof.mjs, shared with the command that closes a
// feature; this file keeps what only a turn end does: save the toolchain record, block once per code
// version, and respect an owner's "done, not verified" (scripts/lib/verify-override.mjs).
import nodeFs from "node:fs";
import nodePath from "node:path";
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { stampFreshness, writeVerifyRecord } from "../scripts/feature-verify-record.mjs";
import { doneProof, proofSteps } from "../scripts/lib/done-proof.mjs";
import {
  ACCEPT,
  blockOnce,
  codeRevision,
  limitBlock,
  staleBlock,
} from "../scripts/lib/proof-freshness.mjs";
import {
  activeOverride,
  covers,
  overrideLabel,
  overrideSubject,
  settleOverrides,
} from "../scripts/lib/verify-override.mjs";
import { FEATURE_VERIFY, readJsonSafe as readJson, SCOPE_STATE } from "../scripts/paths.mjs";
import { isReferenceProject } from "../scripts/scope-state-reference.mjs";
import { writeFileAtomic } from "../scripts/sprint-status.mjs";
import {
  analysedRoot,
  checkCoherence,
  hookRootOf,
  incoherenceDiagnostic,
  standDownNote,
} from "./hook-coherence.mjs";
import { unverifiablePayload } from "./reference-completion-gate.mjs";

export {
  blockPayload,
  gateDecision,
  unityProjectPresent,
} from "../scripts/lib/done-proof-scope.mjs";
export {
  completionBlockPayload,
  referenceCompletionDecision,
  unvalidatedTerminalPayload,
} from "./reference-completion-gate.mjs";

// No Godot: warn, and leave a record the release check reads.
function toolchainMissing(reason, { cwd, state, featureId }) {
  const status = "unverifiable";
  const old = readJson(nodePath.join(cwd, FEATURE_VERIFY))?.toolchain;
  if (state?.stage !== "implementation" && old?.status === status && old.featureId === featureId)
    return { block: false, status, featureId }; // said once; release still sees the record
  const mark = stampFreshness({ status, reason }, { featureId });
  const saved = writeVerifyRecord("toolchain", mark, { root: cwd });
  const warning = reason + (saved.ok ? "" : " — could not save verification status");
  return { block: false, status, warning, featureId };
}

// The first check that stands decides; the others are not asked.
function turnVerdict(ctx, stopHookActive) {
  const { cwd, state } = ctx;
  const featureId = state?.feature?.id ?? "";
  const warnings = [];
  let engine;
  for (const step of proofSteps(ctx)) {
    if (step.skip) return { block: false, skipReason: step.skip };
    if (step.unavailable) return toolchainMissing(step.unavailable, { cwd, state, featureId });
    engine ??= step.engine;
    const s = step.age ? staleBlock(step.age, { cwd, state, engine, stopHookActive }) : step;
    if (s.payload) {
      const at = { payload: s.payload, featureId: step.featureId ?? featureId };
      return { block: true, ...(s.counted ? { counted: true } : {}), ...at };
    }
    if (s.warning) warnings.push(s.warning);
  }
  const old = readJson(nodePath.join(cwd, FEATURE_VERIFY))?.toolchain;
  if (engine === "godot" && old?.status === "unverifiable") {
    const mark = stampFreshness({ status: "available" }, { featureId });
    writeVerifyRecord("toolchain", mark, { root: cwd });
  }
  return { block: false, ...(warnings.length ? { warning: warnings.join("\n") } : {}) };
}

// Full proof arrived: the label goes. Re-read first, so another writer's field is never undone.
function removeLabel(scopePath) {
  const now = readJson(scopePath);
  if (settleOverrides(now)) writeFileAtomic(scopePath, `${JSON.stringify(now, null, 2)}\n`);
}

// The owner closed this feature "not verified". What they accepted only warns; a new kind of failure
// stops the turn once per code version. null = the normal rules decide (proven, or nothing to ask).
function overrideVerdict(override, ctx, stopHookActive) {
  const { cwd, state } = ctx;
  const { skip, unavailable, findings, warnings } = doneProof(ctx);
  if (skip || unavailable) return null;
  if (!findings.length) {
    removeLabel(nodePath.join(cwd, SCOPE_STATE));
    return null;
  }
  const featureId = state?.feature?.id ?? "";
  const label = `${overrideSubject(override)} is ${overrideLabel(override)}`;
  const found = findings
    .filter((f) => !f.commandOnly && !covers(override, f.id))
    .map((f) => `${f.id.split(":")[0]}: ${f.why}${f.run ? ` (${f.run})` : ""}`)
    .join("; ");
  if (found) {
    let first = false;
    try {
      const { revision } = codeRevision({ root: cwd });
      const key = { root: cwd, featureId: `${featureId}@${override.at}`, revision };
      first = blockOnce({ ...key, stamp: !stopHookActive });
    } catch {
      /* no code version to count by: say it, never block every turn */
    }
    const reason = `A new problem since ${label}. ${found}. Fix it and run it again, ${ACCEPT}.`;
    if (first) return { block: true, payload: { decision: "block", reason }, featureId };
  }
  const also = found ? `. Also NOT verified: ${found}` : "";
  return { block: false, featureId, warning: [`${label}${also}`, ...warnings].join("\n") };
}

// The whole gate, called in-process by the Stop dispatcher. Under stopHookActive no block is spent.
export function runVerifyGate({ cwd = process.cwd(), env = process.env, ...opts } = {}) {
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
  const ctx = { cwd, env, state, onPath: opts.onPath };
  const override = activeOverride(state);
  const accepted = override && overrideVerdict(override, ctx, opts.stopHookActive);
  if (accepted) return accepted;
  const verdict = turnVerdict(ctx, opts.stopHookActive);
  return isReferenceProject(state) ? verdict : limitBlock(verdict, { cwd, state, ...opts });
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
    const r = runVerifyGate({ cwd, env: process.env, stopHookActive });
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
