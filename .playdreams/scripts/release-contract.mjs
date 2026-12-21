// release-contract.mjs — the FROZEN, approved contract a release is graded against.
//
// The 2026-08-03 adversarial review's finding #7: a conformance verdict that does not name WHICH
// trace produced it is not evidence. `recordConformanceGate` reserved a `referenceTraceSha` field
// that nothing populated and nothing required, and `compareTraces` answered `ok: true` for a trace
// with zero expectations. An empty or quietly-edited trace could therefore mint a pass.
//
// So the approved contract is frozen ONCE, on disk, and every production verdict must carry digests
// that match it:
//   referenceTraceSha    the whole approved trace
//   scenarioSetSha       the golden scenario id set the trace is graded over
//   tolerancePolicySha   the duration-tolerance constants + the trace's own declared tolerances
//   loadBearingMapSha    which claims are load-bearing (so demoting a claim is a contract change)
//   budgetDigest         the device-class performance budgets the perf verdict was measured against
//
// HONEST SCOPE (same posture as the placeholder ledger and the probe channel): this is ordinary
// local JSON. It detects ACCIDENTAL drift — a re-authored trace, a demoted claim, a swapped device
// class, a stale verdict carried forward — and it is NOT an attestation. Anyone who can write the
// repo can rewrite the contract. What it buys is that a verdict and the thing it graded can no
// longer disagree silently.
//
//   node release-contract.mjs freeze --trace <reference-trace.json> --by <who> [--device-class <c>]
//   node release-contract.mjs show [--json]
import "./lib/script-run.mjs";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { budgetDigest, DEFAULT_DEVICE_CLASS, resolveBudgets } from "./device-perf-verdict.mjs";
import { repoRoot, STATE_DIR } from "./paths.mjs";
import { canonicalStringify } from "./release-verify-core.mjs";
import {
  GATING_MIN_CLAIM_S,
  PERCEPTUAL_FLOOR_S,
  TOLERANCE_POLICY_VERSION,
  TOLERANCE_RELATIVE_P,
} from "./trace-durations.mjs";
import { SCENARIOS } from "./trace-golden.mjs";

export const RELEASE_CONTRACT = `${STATE_DIR}/release-contract.json`;
export const CONTRACT_VERSION = 1;
export const HARNESS_ROOT = repoRoot(import.meta.url);
export const contractPathFor = (root = HARNESS_ROOT) => path.join(root, RELEASE_CONTRACT);

// Digest over a canonical (recursively key-sorted) serialization, so key order can never change an
// answer. `sha256:` prefixed to match the ledger's convention everywhere else.
export function sha256Json(value) {
  return `sha256:${createHash("sha256").update(canonicalStringify(value)).digest("hex")}`;
}

// The four trace-side digests. Each one isolates a DIFFERENT way the graded contract can move:
// the trace itself, the scenario set it is graded over, the tolerance policy, and which claims are
// load-bearing. Reporting them separately means a mismatch says WHAT changed, not merely "changed".
export function traceContractDigests(trace, { scenarios = SCENARIOS } = {}) {
  const claims = [...(trace?.claims ?? [])]
    .map((c) => [String(c?.id ?? ""), !!c?.loadBearing])
    .sort((a, b) => a[0].localeCompare(b[0]));
  return {
    referenceTraceSha: sha256Json(trace ?? null),
    scenarioSetSha: sha256Json([...scenarios.map((s) => s.id)].sort()),
    tolerancePolicySha: sha256Json({
      policyVersion: TOLERANCE_POLICY_VERSION,
      floorS: PERCEPTUAL_FLOOR_S,
      gatingMinClaimS: GATING_MIN_CLAIM_S,
      p: TOLERANCE_RELATIVE_P,
      declared: trace?.tolerances ?? null,
    }),
    loadBearingMapSha: sha256Json(claims),
    mandatoryClaims: claims.filter(([, lb]) => lb).length,
  };
}

// The perf-side digest is owned by device-perf-verdict.mjs (which owns the budgets themselves) and
// re-exported here so the contract has one import site. Dependency direction matters: the contract
// depends on the budget module, never the reverse.
export { budgetDigest };

export function freezeContract({
  trace,
  deviceClass = DEFAULT_DEVICE_CLASS,
  overrides = {},
  by,
  note,
  minCoverage = 0.6,
  now = () => new Date(),
} = {}) {
  if (!by) throw new Error("freezeContract: --by <who> is required (a contract is attributable)");
  if (!trace || typeof trace !== "object")
    throw new Error("freezeContract: a reference trace object is required");
  const budget = resolveBudgets(deviceClass, overrides);
  return {
    contractVersion: CONTRACT_VERSION,
    frozenAt: now().toISOString(),
    frozenBy: by,
    ...(note ? { note } : {}),
    ...traceContractDigests(trace),
    minCoverage,
    perf: {
      deviceClasses: [deviceClass],
      budgetDigest: budgetDigest(budget.budgets),
      budgets: Object.fromEntries(Object.entries(budget.budgets).map(([k, v]) => [k, v.value])),
    },
  };
}

// Absent contract returns null — the policy evaluator treats that as a BLOCK on production, never
// as "no contract, nothing to check".
export function readContract(root = HARNESS_ROOT) {
  const p = contractPathFor(root);
  if (!existsSync(p)) return null;
  try {
    const parsed = JSON.parse(readFileSync(p, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function writeContract(root, contract) {
  const target = contractPathFor(root);
  mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.tmp.${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(contract, null, 2)}\n`);
  renameSync(tmp, target);
  return target;
}

// Compare what a recorded verdict claims it graded against what was frozen. Returns the list of
// MISMATCHED digest names (empty = agreement). A field the record does not carry is a mismatch, not
// a pass: an unstamped verdict is exactly the unbound verdict finding #7 is about.
export function contractMismatches(recorded = {}, contract = null, keys = null) {
  const check = keys ?? [
    "referenceTraceSha",
    "scenarioSetSha",
    "tolerancePolicySha",
    "loadBearingMapSha",
  ];
  if (!contract) return ["no-frozen-contract"];
  const out = [];
  for (const k of check) {
    if (!recorded?.[k]) out.push(`${k}:absent-in-record`);
    else if (recorded[k] !== contract[k]) out.push(`${k}:differs-from-frozen-contract`);
  }
  return out;
}

// ── CLI ──────────────────────────────────────────────────────────────────────
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const cmd = argv.find((a) => !a.startsWith("--"));
  const root = flag("project") ? path.resolve(flag("project")) : HARNESS_ROOT;
  try {
    if (cmd === "freeze") {
      const tracePath = flag("trace");
      if (!tracePath) throw new Error("freeze needs --trace <reference-trace.json>");
      const trace = JSON.parse(readFileSync(path.resolve(tracePath), "utf8"));
      const contract = freezeContract({
        trace,
        by: flag("by"),
        deviceClass: flag("device-class") ?? DEFAULT_DEVICE_CLASS,
        note: flag("note"),
        minCoverage: flag("min-coverage") != null ? Number(flag("min-coverage")) : 0.6,
      });
      const p = writeContract(root, contract);
      console.log(`[V] froze release contract → ${p}`);
      console.log(JSON.stringify(contract, null, 2));
    } else if (cmd === "show") {
      const c = readContract(root);
      if (!c) {
        console.error(`[release-contract] no frozen contract at ${contractPathFor(root)}`);
        process.exit(1);
      }
      console.log(JSON.stringify(c, null, 2));
    } else {
      console.error("usage: release-contract.mjs freeze --trace <t> --by <who> | show");
      process.exit(2);
    }
  } catch (e) {
    console.error(`[release-contract] ${String(e?.message ?? e)}`);
    process.exit(1);
  }
}
