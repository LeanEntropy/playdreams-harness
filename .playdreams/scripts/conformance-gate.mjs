// conformance-gate — the PURE half of Gate 1 (plan v2 §11 I4): turn what a build exposed into the
// comparator's observation shapes, and decide the run against the frozen reference trace. Every
// decision this module makes is a function of its arguments, so all of it is unit-testable without a
// device, a project, or a ledger; conformance-run.mjs owns the two impure SOURCES and the CLI and
// re-exports this whole surface, so callers keep one import site.
//
// Three refusals live here, one per finding of the 2026-08-03 adversarial review:
//   #2  an observation is built ONLY from what the build said — the expected value is never
//       substituted for a field the build did not expose;
//   #7  a verdict is refused unless the trace validates, asserts something load-bearing, was
//       actually exercised, and matches the frozen approved contract;
//   #1  the digests a release policy needs in order to require any of the above are computed here
//       and travel with every verdict.
import { compareTraces } from "./conformance-compare.mjs";
import { contractMismatches, traceContractDigests } from "./release-contract.mjs";
import { groupByScenario, SCENARIOS } from "./trace-golden.mjs";

// ── pure: driver output → the comparator's observation shapes ────────────────

// The build-side driver answers in the SAME vocabulary the generated GUT suite reads
// (`observed.get("<field>")`), so the game side stays dumb and every claim→shape decision is made
// here, where it is unit-tested. A scenario the build did not run, or a field it did not expose,
// yields NO observation — which the comparator scores `untestable`, never `pass`.
//
// FINDING #2 (2026-08-03 review). This function reads `expect` ONLY to know WHICH field to pull —
// never for a VALUE. The previous `from: fields.state_from ?? expect.from` let the oracle supply the
// answer when the build did not expose it, so "A -> B by 50 ms" passed on a build exposing nothing
// but `state = B`. An observation now carries exactly what the build said, including `undefined`;
// deciding what a missing field means is the comparator's job, and its answer is `untestable`.
export function observationFor(expect, fields) {
  if (!fields || typeof fields !== "object") return undefined;
  const key = expect.field ?? expect.claimId;
  if (expect.kind === "state-transition") {
    const to = fields.state;
    if (to === undefined) return undefined;
    return { from: fields.state_from, to, atS: fields.state_at_s };
  }
  if (expect.kind === "input-lockout") {
    const v = fields.input_lockout_s;
    return v === undefined ? undefined : { forS: Number(v) };
  }
  const raw = fields[key];
  if (raw === undefined) return undefined;
  // A duration observation carries the build's answer VERBATIM (`raw`) plus the scenario-level
  // evidence label, because whether that answer is a MEASUREMENT or a config echo is the whole
  // question for this kind — and it is decided in duration-evidence.mjs, not here. `valueS` is
  // still normalized so every existing consumer of the shape keeps working.
  if (expect.kind === "duration")
    return {
      valueS: Number(raw?.valueS ?? raw),
      raw,
      scenarioEvidence: fields._durationEvidence ?? null,
    };
  return { value: raw };
}

// Map every expectation in the trace onto the scenario that is supposed to exercise it — the SAME
// grouping trace-golden.mjs uses to emit the GUT suite, so Layer B and Layer C cannot drift apart.
export function buildObservations(reference, scenarioResults = {}) {
  const groups = groupByScenario(reference);
  const observations = {};
  const missing = new Set();
  const exposed = new Set();
  for (const [scenarioId, items] of groups) {
    const fields = scenarioResults[scenarioId];
    for (const e of items) {
      // groupByScenario carries the owning action id, so a claim asserted in two kinds across two
      // actions keeps two distinct keys — the comparator reads the per-action key first.
      const obs = observationFor(e, fields);
      if (obs === undefined) missing.add(e.claimId);
      else {
        observations[`${e.actionId}/${e.claimId}`] = obs;
        exposed.add(e.claimId);
      }
    }
  }
  // `unexposed` is a CLAIM-level switch in the comparator, so it may only list claims the build
  // exposed NOWHERE — otherwise one missing scenario would silently blank a claim the build did
  // answer somewhere else.
  // `scenariosObserved`, NOT `scenarios`: the probe's own `scenarios` payload (driver output per
  // scenario) must survive into the run document rather than being clobbered by a key list.
  return {
    observations,
    unexposed: [...missing].filter((id) => !exposed.has(id)),
    scenariosObserved: Object.keys(scenarioResults),
  };
}

// ── pure: the gate ───────────────────────────────────────────────────────────

// The artifact-binding rule, stated once. `expectedArtifactHash` is the digest the placeholder gate
// and the launch smoke bound to; a run that names a different one (or none) cannot speak for it.
export function bindingVerdict(run, expectedArtifactHash) {
  if (run?.binding !== "artifact")
    return {
      ok: false,
      reason: `this run is binding:"${run?.binding ?? "none"}" — a source-project replay grades the SOURCE, not the packaged artifact, and can never satisfy the artifact-bound gate`,
    };
  if (!run.artifactHash) return { ok: false, reason: "the run records no artifact digest" };
  if (expectedArtifactHash && run.artifactHash !== expectedArtifactHash)
    return {
      ok: false,
      reason: `the run is bound to ${run.artifactHash} but the gate was asked about ${expectedArtifactHash} — a conformance pass on a different build is not evidence about this one`,
    };
  return { ok: true, artifactHash: run.artifactHash };
}

// FINDING #7. A verdict is only about a trace if it says WHICH trace, and only meaningful if that
// trace asserts something. `compareTraces` answered `ok: true` for a trace with zero expectations,
// and nothing validated the trace before grading against it — so an empty or edited trace could mint
// a pass. This gate runs BEFORE any comparison and refuses:
//   - a trace that fails its own validator (trace-validate's schema + semantic rules);
//   - a trace with no load-bearing claims (nothing in it can block, so nothing in it is a contract);
//   - a run that did not exercise the golden scenario set the trace is graded over.
// It returns `unverifiable`, not `fail`: the build is not the thing that is wrong here.
export function traceGate(reference, { run = null, scenarios = SCENARIOS, validate = null } = {}) {
  const problems = [];
  if (validate) {
    const v = validate(reference);
    if (!v.ok)
      problems.push(
        `the reference trace does not validate: ${[...(v.errors ?? []), ...(v.blocking ?? [])].slice(0, 4).join("; ")}`,
      );
  }
  const claims = reference?.claims ?? [];
  const mandatory = claims.filter((c) => c?.loadBearing).length;
  if (!claims.length) problems.push("the reference trace carries no claims");
  else if (mandatory === 0)
    problems.push(
      "the reference trace declares no load-bearing claims — a trace in which nothing blocks is not a contract",
    );
  const expectations = (reference?.actions ?? []).reduce((n, a) => n + (a.expect ?? []).length, 0);
  if (!expectations)
    problems.push("the reference trace carries no expectations to compare against");
  if (run) {
    const asked = [...groupByScenario(reference)]
      .filter(([, items]) => items.length > 0)
      .map(([id]) => id);
    const observed = new Set(run.scenariosObserved ?? Object.keys(run.scenarios ?? {}));
    const skipped = asked.filter((id) => !observed.has(id));
    // Only a run that exercised NOTHING is a gate problem. PARTIAL coverage is already handled, and
    // handled better, by the comparator: each unexposed claim scores `untestable`, counts against
    // coverage, and BLOCKS when load-bearing. Re-labelling that as `unverifiable` here would throw
    // away the per-claim table and turn "the build does not implement this" into "we could not
    // measure", which is a worse answer, not a stricter one.
    if (asked.length && skipped.length === asked.length)
      problems.push(
        `the run exercised none of the ${asked.length} golden scenario(s) the trace is graded over`,
      );
    const unknown = [...observed].filter((id) => !scenarios.some((s) => s.id === id));
    if (unknown.length)
      problems.push(
        `the run reports scenario(s) the golden set does not define: ${unknown.join(", ")}`,
      );
  }
  return {
    ok: problems.length === 0,
    mandatoryClaims: mandatory,
    expectationCount: expectations,
    problems,
    reason: problems.length ? problems.join(" | ") : null,
  };
}

export function gateConformance({
  reference,
  run,
  expectedArtifactHash = null,
  validate = null,
  contract = null,
} = {}) {
  const digests = traceContractDigests(reference ?? null);
  const traced = traceGate(reference, { run, validate });
  if (!traced.ok)
    return {
      ok: false,
      status: "unverifiable",
      binding: run?.binding ?? "none",
      reason: traced.reason,
      traceGate: traced,
      digests,
      compare: null,
    };
  // The digests must also match the FROZEN contract when one exists, so a re-authored trace cannot
  // quietly become the thing a production upload is graded against.
  const mismatches = contract ? contractMismatches(digests, contract) : [];
  if (mismatches.length)
    return {
      ok: false,
      status: "unverifiable",
      binding: run?.binding ?? "none",
      reason: `this trace is not the frozen approved contract (${mismatches.join("; ")})`,
      traceGate: traced,
      digests,
      compare: null,
    };
  const compare = compareTraces(reference, run ?? {});
  const bind = bindingVerdict(run, expectedArtifactHash);
  if (!bind.ok)
    return {
      ok: false,
      status: "unverifiable",
      binding: run?.binding ?? "none",
      reason: bind.reason,
      traceGate: traced,
      digests,
      compare,
    };
  return {
    ok: compare.ok,
    status: compare.ok ? "pass" : "fail",
    binding: "artifact",
    artifactHash: bind.artifactHash,
    reason: compare.ok ? null : (compare.emptiness ?? null),
    traceGate: traced,
    digests,
    compare,
  };
}
