#!/usr/bin/env node
// feature-accept — records a release acceptance in the authoritative event store
// (lib/feature-events-store.mjs), from any worktree, into the main checkout. The orchestrator runs it
// in the main session when the owner accepts a feature for a release.
//
//   --feature <ID> --release <ver> (--clauses <C…> | --reference <refId>) (--source <seq|feedback id> | --source-quote @-)
//     [--commit <sha>]              -> appends `accepted-for-release` with acceptedAt = now
//   --withdraw <seq> --reason "…"   -> appends `acceptance-withdrawn` for that acceptance
//   [--root <dir>]
//
// There is deliberately NO --at / --accepted-at flag: an acceptance is stamped with the clock at
// the write and cannot be back-dated (an unknown flag is refused). The source must resolve to an
// event already in the store (the owner's feedback, or an approval event), and named clauses must
// exist in the feature's contract and not be superseded. A source is an OWNER statement only:
// hook-captured owner feedback, a reference/asset approval, or --source-quote <owner's words>
// matched against the prompt hashes (feature-events.mjs ownerSource). CLI-appended feedback is
// unverified and refused.
//
// Exit (verdict.mjs EXIT): 0 recorded · 1 refused or usage · 2 lock busy.
import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import { isEntrypoint } from "./entrypoint.mjs";
import { need, ownerSource, parseFlags, usage } from "./feature-events.mjs";
import { assertFeatureId } from "./lib/feature-contract-core.mjs";
import { readContract } from "./lib/feature-contract-store.mjs";
import { appendEvents, eventsRoot } from "./lib/feature-events-store.mjs";
import { EXIT } from "./verdict.mjs";

const SHA_RE = /^[0-9a-f]{7,40}$/i;
const RELEASE_RE = /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,39}$/;
const FLAGS = [
  "root",
  "feature",
  "release",
  "clauses",
  "reference",
  "source",
  "source-quote",
  "commit",
  "withdraw",
  "reason",
];

function acceptRow(root, flags, existing, at, readStdin) {
  const feature = assertFeatureId(need(flags, "feature", "accept"));
  const release = need(flags, "release", "accept");
  if (!RELEASE_RE.test(release)) throw usage(`--release ${release}: not a release label`);
  const clauses = flags.clauses ? flags.clauses.split(/[,\s]+/).filter(Boolean) : null;
  const reference = flags.reference ?? null;
  if (!clauses?.length === !reference)
    throw usage("give exactly one of --clauses <C…> or --reference <refId>");
  if (flags.commit && !SHA_RE.test(flags.commit)) throw usage("--commit must be a commit sha");
  const src = ownerSource(root, existing, flags, readStdin, "accept");
  const contract = readContract(root, feature);
  if (clauses) {
    if (!contract) throw usage(`no contract for ${feature}: clauses cannot be accepted`);
    for (const cid of clauses) {
      const k = contract.clauses.find((x) => x.id === cid);
      if (!k) throw usage(`--clauses ${cid}: no such clause in ${feature}`);
      if (k.status === "superseded")
        throw usage(`--clauses ${cid} is superseded by ${k.supersededBy}; accept the live clause`);
    }
  }
  return {
    kind: "accepted-for-release",
    feature,
    release,
    clauses,
    reference,
    sourceSeq: src.sourceSeq,
    sourcePrompt: src.sourcePrompt,
    commit: flags.commit ?? null,
    contractRevision: contract?.revision ?? null,
    acceptedAt: at,
  };
}

function withdrawRow(flags, existing) {
  const seq = Number(flags.withdraw);
  if (!Number.isInteger(seq) || seq < 1) throw usage("--withdraw needs the acceptance's seq");
  const reason = need(flags, "reason", "--withdraw");
  if (!reason.trim()) throw usage("--withdraw needs a non-empty --reason");
  const target = existing.find((e) => e.seq === seq);
  if (target?.kind !== "accepted-for-release")
    throw usage(`--withdraw ${seq}: no accepted-for-release event with that seq`);
  if (existing.some((e) => e.kind === "acceptance-withdrawn" && e.withdraws === seq))
    throw usage(`--withdraw ${seq}: that acceptance is already withdrawn`);
  return {
    kind: "acceptance-withdrawn",
    feature: target.feature,
    withdraws: seq,
    release: target.release,
    reason,
  };
}

/** Run once. Returns { code, out, err }; never exits (testable in-process). */
export function run(
  argv,
  { cwd = process.cwd(), now, lockOpts, readStdin = () => readFileSync(0, "utf8") } = {},
) {
  try {
    const { flags } = parseFlags(["accept", ...argv], FLAGS, [], ["clauses"]);
    const root = eventsRoot(flags.root ?? cwd);
    const [row] = appendEvents(
      root,
      (existing, at) => [
        flags.withdraw != null
          ? withdrawRow(flags, existing)
          : acceptRow(root, flags, existing, at, readStdin),
      ],
      { ...(now ? { now } : {}), lockOpts },
    );
    if (row.kind === "acceptance-withdrawn")
      return ok(
        `withdrew acceptance seq ${row.withdraws} (${row.feature} ${row.release}) as seq ${row.seq}`,
      );
    const what = row.clauses ? `clauses ${row.clauses.join(", ")}` : `reference ${row.reference}`;
    return ok(
      `accepted ${row.feature} ${what} for ${row.release} at ${row.at} (seq ${row.seq}, source seq ${row.sourceSeq})`,
    );
  } catch (e) {
    const lock = e.code === "LOCK_BUSY" || e.code === "LOCK_UNVERIFIABLE";
    return {
      code: lock ? EXIT.unverifiable : EXIT.fail,
      out: "",
      err: `feature-accept: ${e.message}`,
    };
  }
}

const ok = (out) => ({ code: EXIT.pass, out, err: "" });

if (isEntrypoint(import.meta.url)) {
  const r = run(process.argv.slice(2));
  if (r.out) process.stdout.write(`${r.out}\n`);
  if (r.err) process.stderr.write(`${r.err}\n`);
  process.exitCode = r.code;
}
