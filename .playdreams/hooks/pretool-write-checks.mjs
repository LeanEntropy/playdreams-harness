// The ordered PreToolUse cores for a Write|Edit — pretool-dispatch.mjs loads this module only for
// those tools (A14: a Read never pays for these imports). Order and entries are the dispatcher's.
import { decide as domainWriteCheck } from "../scripts/lib/domain-write-check.mjs";
import { decide as artActorGate } from "./art-actor-gate.mjs";
import { decide as artRecordGuard } from "./art-record-guard.mjs";
import { decide as codexModelsGuard } from "./codex-models-guard.mjs";
import { decide as compatPolicyGuard } from "./compat-policy-guard.mjs";
import { decide as contractGuard } from "./contract-guard.mjs";
import { decide as engineGate } from "./engine-gate.mjs";
import { exportPresetsLint } from "./export-presets-check.mjs";
import { decide as gameContainmentGate } from "./game-containment-gate.mjs";
import { decide as guardGenerated } from "./guard-generated.mjs";
import { decide as materialityGate } from "./materiality-gate.mjs";
import { decide as ownershipGuard } from "./ownership-guard.mjs";
import { decide as referenceProductionGate } from "./reference-production-gate.mjs";
import { decide as templateScanGate } from "./template-scan-gate.mjs";
import { decide as treeConventionGate } from "./tree-convention-gate.mjs";
import { decide as validateGdscript } from "./validate-gdscript.mjs";
import { decide as webDecidableRules } from "./web-decidable-rules.mjs";

export function writeChecks() {
  return [
    { name: "guard-generated", run: (p) => guardGenerated(p) },
    // Verify state (feature-verify.json, the UI baseline + hash cache) is tool-authored; see its module.
    { name: "art-record-guard", run: (p) => artRecordGuard(p), telemetryGate: "art-record" },
    // The Codex reviewer selection (cost ceiling, owner attestations) is wrapper-authored.
    { name: "codex-models-guard", run: (p) => codexModelsGuard(p), telemetryGate: "codex-models" },
    // The signed tool-compat policy and its public keys are tool-authored (compat.mjs, version.mjs).
    {
      name: "compat-policy-guard",
      run: (p) => compatPolicyGuard(p),
      telemetryGate: "compat-policy",
    },
    { name: "contract-guard", run: (p) => contractGuard(p), telemetryGate: "contract" },
    { name: "validate-gdscript", run: (p) => validateGdscript(p) },
    { name: "engine-gate", run: (p) => engineGate(p), telemetryGate: "engine" },
    {
      name: "ownership-guard",
      run: (p) => ownershipGuard(p),
      prefix: "BLOCKED (ownership): ",
    },
    {
      name: "template-scan-gate",
      run: (p) => templateScanGate(p),
      telemetryGate: "template-scan",
    },
    // The game directory must be SELF-CONTAINED — copy it alone, no harness, and it
    // still compiles and runs. Blocks an escaping reference written into the game tree,
    // a harness file written inside it, and a marker that would root the game at a
    // harness-bearing repo root. The directory NAME is only an advisory warn.
    {
      name: "game-containment-gate",
      run: (p) => gameContainmentGate(p),
      telemetryGate: "game-containment",
    },
    // One kind of thing, one home. Fires ONLY when a write would create a
    // directory duplicating one the project already has (art/ beside assets/),
    // so it cannot fire on a layout that predates it, and it is inert outside
    // a real engine project.
    {
      name: "tree-convention-gate",
      run: (p) => treeConventionGate(p),
      telemetryGate: "tree-convention",
    },
    // Reference lane only, and inert everywhere else: a 2.5D/3D reference stops
    // after intake, and production may not start while a load-bearing coverage gap
    // is unresolved. Covers game code (new AND existing), art writes and design
    // documents — not just the first file.
    {
      name: "reference-production-gate",
      run: (p) => referenceProductionGate(p),
      telemetryGate: "reference-production",
    },
    // A game may not exist only at runtime. NOT lane-gated and NOT engine-gated: it fires on
    // every engine, and an unknown engine or an absent engine project is a violation rather
    // than an exemption — the inverse of the tree-convention gate, which no-opped on exactly
    // the condition it existed to catch and was inert for this project's whole life (G36).
    // Gates completion records, a second visual-asset root, and code that adds MORE
    // runtime-built visuals for a screen/piece the design names and the build has no file for.
    {
      name: "materiality-gate",
      run: (p) => materialityGate(p),
      telemetryGate: "materiality",
    },
    { name: "export-presets-lint", run: (p) => exportPresetsLint(p) },
    { name: "web-decidable-rules", run: (p) => webDecidableRules(p) },
    // NEVER blocks: a media write queues { path, actor, at } for the art scan. After every gate that
    // can deny, so a refused write never leaves a pending line behind.
    { name: "art-actor-gate", run: (p) => artActorGate(p) },
    // LAST, NEVER blocks: a write outside its domain owner records a domain-route event.
    { name: "domain-write-check", run: (p) => domainWriteCheck(p) },
  ];
}
