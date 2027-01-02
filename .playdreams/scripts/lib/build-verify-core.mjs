// build-verify-core — what one build is verified against. Pure over its inputs except for the check
// runner and git, both injectable. Called twice per export by build-verify.mjs: before Godot runs
// (`verifyBuild`) and after (`snapshot` again; the digest must not have moved).
//
//   checks       every REQUIRED check of every `in-progress`/`shipped` contract, plus every check an
//                active acceptance links to; cached by (check, snapshotDigest, contractRevision,
//                referenceId, scenario-spec sha) so an unchanged snapshot never re-runs.
//   integrity    feature-contract-validate over all contracts; verifyIntegratedReference for every
//                contract that records an integrated reference.
//   acceptances  `accepted-for-release` for this release (or every release when the label is
//                unknown) with acceptedAt <= build start and not withdrawn by then. Linked checks:
//                those on the accepted clauses (and their successors), or the scenario checks of an
//                accepted reference that is still the integrated one. No linked check = unresolved.
//                A named commit's ancestry is a DIAGNOSTIC only (a revert passes it, a cherry-pick
//                fails it); the behavioural checks decide.
//   ownership    feature-owner over files changed since the last distribution build (all snapshot
//                files when there is none); `unresolved` blocks only with
//                config featureContracts.unresolvedBlocks: true.
//   pins         revalidate every featurePins entry the dispatch log carries since the last build.
//   trace        feature-trace.mjs per contract — INFORMATION only, never a failure (a link is not
//                proof; the checks above are).

import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { validateAll } from "../feature-contract-validate.mjs";
import { loadOwnership, resolveOwners } from "../feature-owner.mjs";
import { traceAll } from "../feature-trace.mjs";
import { readConfig } from "../game-dir.mjs";
import { RUN_LOG } from "../paths.mjs";
import { changedSince, isAncestor } from "./build-snapshot.mjs";
import { cacheKey, LABELS } from "./build-verify-store.mjs";
import { revalidateReport } from "./feature-contract-provenance.mjs";
import { listContractIds, readContract } from "./feature-contract-store.mjs";
import { sha256, verifyIntegratedReference } from "./feature-reference-core.mjs";

export const ACTIVE_STATUS = ["in-progress", "shipped"];

/** Clauses an accepted clause stands for now: itself and every successor along supersededBy. */
function liveClauses(contract, ids) {
  const out = new Set();
  for (const id of ids) {
    let cur = id;
    for (let hop = 0; cur && hop < 50 && !out.has(cur); hop++) {
      out.add(cur);
      cur = contract.clauses?.find((k) => k.id === cur)?.supersededBy ?? null;
    }
  }
  return out;
}

/** The check ids an acceptance links to in `contract` (null contract -> none). */
export function linkedChecks(acc, contract) {
  if (!contract) return [];
  if (acc.clauses?.length) {
    const live = liveClauses(contract, acc.clauses);
    return (contract.checks ?? [])
      .filter((c) => (c.clauses ?? []).some((k) => live.has(k)))
      .map((c) => c.id);
  }
  if (acc.reference && contract.reference?.integrated?.id === acc.reference)
    return (contract.checks ?? []).filter((c) => c.kind === "scenario").map((c) => c.id);
  return [];
}

/** Acceptances in force at `startedAt` for `release` (null = every release). */
export function activeAcceptances(events, { release, startedAt }) {
  const t = Date.parse(startedAt);
  const withdrawn = new Set(
    events
      .filter((e) => e.kind === "acceptance-withdrawn" && Date.parse(e.at) <= t)
      .map((e) => e.withdraws),
  );
  return events.filter(
    (e) =>
      e.kind === "accepted-for-release" &&
      (release == null || e.release === release) &&
      Date.parse(e.acceptedAt ?? e.at) <= t &&
      !withdrawn.has(e.seq),
  );
}

function readJsonl(p) {
  let raw = "";
  try {
    raw = readFileSync(p, "utf8");
  } catch {
    return [];
  }
  return raw.split("\n").flatMap((l) => {
    try {
      return l.trim() ? [JSON.parse(l)] : [];
    } catch {
      return [];
    }
  });
}

const targetSha = (root, ch) => {
  if (ch.kind === "gut") return null;
  try {
    return sha256(readFileSync(join(root, ch.target)));
  } catch {
    return null;
  }
};

/**
 * Verify one build. opts: { root, projectDir, snap, events, release, distribution, startedAt,
 * records (ledger so far), engine, runCheck(contract, checkId) -> result, cache, git }.
 * Returns the record body (no buildId/artifact) plus `newCache` entries to persist.
 */
export async function verifyBuild(opts) {
  const { root, projectDir, snap, events, release = null, startedAt, records = [] } = opts;
  const failures = [];
  const ids = listContractIds(root);
  const contracts = Object.fromEntries(ids.map((id) => [id, readContract(root, id)]));
  const noContracts = ids.length === 0;

  // integrity
  if (!noContracts) {
    const v = validateAll(root);
    for (const [id, r] of Object.entries(v.results))
      for (const e of r.errors) failures.push(`contract ${id}: ${e}`);
  }
  const trace = noContracts ? {} : traceAll(root).results;
  const references = {};
  for (const [id, c] of Object.entries(contracts)) {
    if (!c?.reference?.integrated?.id) continue;
    const r = verifyIntegratedReference(root, c, events);
    references[id] = r.status === "pass" ? c.reference.integrated.id : null;
    if (r.status !== "pass") failures.push(`reference ${id}: ${r.problems.join("; ")}`);
  }

  // acceptances -> which checks they need
  const accs = activeAcceptances(events, { release, startedAt }).map((a) => ({
    a,
    links: linkedChecks(a, contracts[a.feature]),
  }));

  // checks to run
  const wanted = new Map();
  for (const [id, c] of Object.entries(contracts))
    if (c && ACTIVE_STATUS.includes(c.status))
      for (const ch of c.checks ?? [])
        if (ch.required !== false) wanted.set(`${id}/${ch.id}`, [id, ch]);
  for (const { a, links } of accs)
    for (const cid of links) {
      const ch = contracts[a.feature].checks.find((k) => k.id === cid);
      wanted.set(`${a.feature}/${cid}`, [a.feature, ch]);
    }
  const cache = opts.cache?.entries ?? {};
  const newCache = {};
  const checks = [];
  for (const [key, [fid, ch]] of wanted) {
    const c = contracts[fid];
    const k = cacheKey({
      checkId: key,
      snapshotDigest: snap.snapshotDigest,
      contractRevision: c.revision ?? 0,
      referenceId: c.reference?.integrated?.id ?? null,
      target: targetSha(root, ch),
    });
    let r = cache[k];
    const cached = !!r;
    if (!r) {
      const res = await opts.runCheck(c, ch.id);
      r = { verdict: res.status, reason: res.reason, resultDigest: res.digest ?? null };
      newCache[k] = r;
    }
    checks.push({ id: key, feature: fid, required: ch.required !== false, cached, ...r });
    if (r.verdict !== "pass") failures.push(`check ${key} ${r.verdict}: ${r.reason}`);
  }

  // acceptance verdicts + ancestry diagnostics
  const byId = new Map(checks.map((c) => [c.id, c]));
  const acceptances = [];
  const ancestry = [];
  for (const { a, links } of accs) {
    let status = "unresolved";
    if (links.length) {
      const vs = links.map((cid) => byId.get(`${a.feature}/${cid}`)?.verdict ?? "unverifiable");
      status = vs.includes("fail")
        ? "fail"
        : vs.every((v) => v === "pass")
          ? "pass"
          : "unverifiable";
    }
    acceptances.push({ seq: a.seq, feature: a.feature, release: a.release, status, checks: links });
    if (status !== "pass")
      failures.push(
        `acceptance seq ${a.seq} (${a.feature} ${a.release}) ${status}${links.length ? "" : ": no linked check"}`,
      );
    if (a.commit)
      ancestry.push({
        seq: a.seq,
        commit: a.commit,
        ancestor: isAncestor(projectDir, a.commit, opts),
      });
  }

  // ownership
  const lastDist = records.findLast((r) => r.label === LABELS.distribution);
  const changed = lastDist ? changedSince(projectDir, lastDist.commit, snap, opts) : null;
  const rels = (changed ?? snap.files.filter((f) => f.sha256 !== "deleted").map((f) => f.path)).map(
    (p) => relative(root, join(projectDir, p)).replaceAll("\\", "/"),
  );
  const own = noContracts ? { unresolved: [] } : resolveOwners(rels, loadOwnership(root));
  const unresolvedBlocks = readConfig(root)?.featureContracts?.unresolvedBlocks === true;
  if (unresolvedBlocks && own.unresolved.length)
    failures.push(`unresolved file ownership: ${own.unresolved.slice(0, 10).join(", ")}`);

  // pins since the last build
  const since = Date.parse(records.at(-1)?.at ?? "1970-01-01T00:00:00Z");
  const seen = new Set();
  const pinDrift = [];
  for (const row of opts.dispatchRows ?? readJsonl(join(root, RUN_LOG))) {
    if (!(Date.parse(row.ts) > since) || !Array.isArray(row.featurePins)) continue;
    for (const p of row.featurePins) {
      const tag = `${p.feature}@${p.revision}`;
      const c = contracts[p.feature];
      if (seen.has(tag) || !c || !Number.isInteger(p.revision)) continue;
      seen.add(tag);
      const r = revalidateReport(c, p.revision);
      if (r.changed)
        pinDrift.push({
          feature: p.feature,
          pinned: p.revision,
          current: c.revision,
          lines: r.lines,
        });
    }
  }

  return {
    ok: failures.length === 0,
    failures,
    noContracts,
    contracts: Object.fromEntries(
      Object.entries(contracts).map(([id, c]) => [id, c?.revision ?? null]),
    ),
    references,
    checks,
    acceptances,
    unresolvedPaths: own.unresolved,
    unresolvedBlocks,
    ownershipScope: changed ? "changed-since-last-distribution" : "all-files",
    ancestry,
    pinDrift,
    trace,
    newCache,
  };
}
