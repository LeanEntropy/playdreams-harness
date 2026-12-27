// The ordered PreToolUse cores for Bash|PowerShell|NotebookEdit — pretool-dispatch.mjs loads this
// module only for those tools (A14). Order and entries are the dispatcher's.
import { observeBypass } from "../scripts/auto-insights.mjs";
import { decide as artActorGate } from "./art-actor-gate.mjs";
import { decide as artBypassGate } from "./art-bypass-gate.mjs";
import { decide as artRecordGuard } from "./art-record-guard.mjs";
import { decide as attemptVerdictGuard } from "./attempt-verdict-guard.mjs";
import { decide as codexExecGuard } from "./codex-exec-guard.mjs";
import { decide as codexModelsGuard } from "./codex-models-guard.mjs";
import { decide as compatPolicyGuard } from "./compat-policy-guard.mjs";
import { decide as designLogCommitGate } from "./design-log-commit-gate.mjs";
import { decide as ownershipGuard } from "./ownership-guard.mjs";
import { decide as psEncodingAdvisory } from "./ps-encoding-advisory.mjs";
import { decide as teardownLeakGate } from "./teardown-leak-gate.mjs";
import { decide as worktreeRemoveGate } from "./worktree-remove-gate.mjs";

export function shellChecks() {
  // NotebookEdit: same single-writer decision over notebook_path (and the grant-store guard).
  // A shell redirect/heredoc writing an OWNED file (`cat > owned.gd <<EOF`, `echo … >> owned.gd`)
  // bypasses the Write/Edit ownership guard entirely. Run the same single-writer decision over the
  // command's WRITE targets. Self-filters and fails open on anything the extractor cannot resolve.
  // Then the reference-teardown leak scan on `git commit`: warns and gitignores, never blocks.
  const own = { name: "ownership-guard", run: (p) => ownershipGuard(p) };
  const td = { name: "teardown-leak-gate", run: (p) => teardownLeakGate(p) };
  // art-record-guard: only Jen runs jen-verdict.mjs; no shell hand-writes the verify state.
  const art = {
    name: "art-record-guard",
    run: (p) => artRecordGuard(p),
    telemetryGate: "art-record",
  };
  // Art provenance (_art-studio.md § Enforcement): stamp the actor onto a generator command (deny a
  // forged one), then deny a raw paid-API call. Both sit BEFORE the observer, so a denied call files
  // its insight only when `artRegistry.bypass: "warn"` downgrades the deny.
  const artActor = {
    name: "art-actor-gate",
    run: (p) => artActorGate(p),
    telemetryGate: "art-actor",
  };
  const artBypass = {
    name: "art-bypass-gate",
    run: (p) => artBypassGate(p),
    telemetryGate: "art-bypass",
  };
  // NEVER blocks: a paid generation API reached from outside the harness files one `tool-gap`
  // insight per session (provider/model only, never the command). Writes nothing on a non-match.
  const bypass = { name: "bypass-observer", run: (p) => observeBypass(p) };
  // NEVER blocks: PowerShell 5.1 file writers without -Encoding utf8 corrupt em dashes.
  const enc = { name: "ps-encoding-advisory", run: (p) => psEncodingAdvisory(p) };
  // Reserve reviewer policy changes and signing for the owner. Direct Codex launches are allowed.
  // PROTECTED (as are models and policy below): a crash denies via guardErrorReason, which names
  // the `!` override, instead of letting the call through.
  const codex = {
    name: "codex-exec-guard",
    protected: true,
    quiet: true, // its refusal never repeats the option it refuses
    run: (p) => codexExecGuard(p),
    telemetryGate: "codex-exec",
  };
  // The Codex reviewer selection file is wrapper-authored (NotebookEdit and shell writes of it).
  const models = {
    name: "codex-models-guard",
    protected: true,
    run: (p) => codexModelsGuard(p),
    telemetryGate: "codex-models",
  };
  // The signed tool-compat policy and its public keys are tool-authored (compat.mjs, version.mjs).
  const policy = {
    name: "compat-policy-guard",
    protected: true,
    run: (p) => compatPolicyGuard(p),
    telemetryGate: "compat-policy",
  };
  // A forced `git worktree remove` of a nested worktree follows junctions into the main tree (I223).
  const wtRemove = {
    name: "worktree-remove-gate",
    run: (p) => worktreeRemoveGate(p),
    telemetryGate: "worktree-remove",
  };
  // A design-log commit may not drop committed rulings nor add a duplicate (C60).
  const dlog = {
    name: "design-log-commit-gate",
    run: (p) => designLogCommitGate(p),
    telemetryGate: "design-log-commit",
  };
  // Phase 2.3: a subagent never records a verdict on an attempt (its report is only a claim).
  const verdict = {
    name: "attempt-verdict-guard",
    run: (p) => attemptVerdictGuard(p),
    telemetryGate: "attempt-verdict",
  };
  return [
    art,
    verdict,
    { ...own, prefix: "BLOCKED (ownership): " },
    codex,
    models,
    policy,
    wtRemove,
    dlog,
    td,
    artActor,
    artBypass,
    bypass,
    enc,
  ];
}
