// feature-reference-approve — `feature-reference.mjs approve`: promote a proposed candidate to the
// approved integrated reference. Everything is checked against the candidate's `reference-proposed`
// event (frozen manifest digests + review page sha256), never the writable candidate dir, and the
// source must approve exactly that proposal (lib/feature-reference-core.mjs approvalSourceProblem).
import { existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ownerSource, readText, usage } from "../feature-events.mjs";
import { writeContract } from "./feature-contract-store.mjs";
import { appendEvents, eventsRoot } from "./feature-events-store.mjs";
import * as R from "./feature-reference-core.mjs";

export function approve(root, flags, readStdin) {
  const feature = flags.feature;
  const n = Number(flags.candidate);
  if (!Number.isInteger(n) || n < 1) throw usage("approve needs --candidate <n>");
  const dir = join(root, R.candidateRel(feature, n));
  // Everything is checked against the PROPOSAL EVENT, never the writable candidate.json.
  const verify = (base, proposal) => {
    const bad = R.scenarioNamesProblem(proposal.scenarios);
    if (bad) return [bad];
    return Object.entries(proposal.scenarios).flatMap(([s, sha]) =>
      R.scenarioDirProblems(join(base, s), sha),
    );
  };
  // Read a stdin quote ONCE, outside the lock: the token check needs the words, ownerSource the match.
  const quote =
    flags["source-quote"] != null
      ? readText(flags["source-quote"], readStdin, "--source-quote")
      : null;
  let proposal = null;
  const [row] = appendEvents(eventsRoot(root), (existing) => {
    proposal = R.proposalOf(existing, feature, n);
    if (!proposal)
      throw usage(
        `candidate ${n} of ${feature} has no reference-proposed event — propose it with feature-reference.mjs propose`,
      );
    const problems = verify(dir, proposal);
    if (problems.length)
      throw usage(
        `candidate ${n} differs from what was proposed (seq ${proposal.seq}): ${problems.join("; ")}`,
      );
    const pageSha = existsSync(join(dir, "review.html"))
      ? R.sha256(readFileSync(join(dir, "review.html")))
      : null;
    if (pageSha !== proposal.pageSha256)
      throw usage(
        `candidate ${n}'s review page differs from the one proposed (seq ${proposal.seq})`,
      );
    const src = ownerSource(
      root,
      existing,
      { ...flags, "source-quote": quote ?? undefined },
      readStdin,
      "approve",
    );
    const why = R.approvalSourceProblem(existing, proposal, src, { quote });
    if (why) throw usage(`the source cannot approve candidate ${n}: ${why}`);
    if (quote != null) src.approvalToken = R.approvalToken(feature, n);
    return [
      {
        kind: "reference-approved",
        feature,
        reference: R.referenceId(feature, n, proposal.scenarios),
        commit: proposal.commit ?? null,
        proposalSeq: proposal.seq,
        ...src,
        note: `candidate-${n}`,
      },
    ];
  });
  const appr = join(root, R.approvedRel(feature));
  rmSync(appr, { recursive: true, force: true });
  renameSync(dir, appr);
  const after = verify(appr, proposal);
  if (after.length)
    throw usage(
      `the promoted reference changed during approval; the contract was NOT updated: ${after.join("; ")}`,
    );
  writeContract(root, feature, (c) =>
    R.setIntegratedReference(c, {
      id: row.reference,
      commit: row.commit,
      approvalEvent: row.seq,
      scenarios: proposal.scenarios,
    }),
  );
  return `approved ${row.reference} (event seq ${row.seq}, proposal seq ${proposal.seq}); candidate-${n} promoted to ${R.approvedRel(feature)}`;
}
