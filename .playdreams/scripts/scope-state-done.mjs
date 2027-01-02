// The two ledger commands that can call something done: `set-feature --status <s>` and `set-stage --to
// <stage>` (scope-state-cli.mjs runs them). Both ask lib/done-proof.mjs before they save, refuse on
// EVERY finding, every time, and save nothing while asking. The owner may close anyway with
// `--unverified "<reason>"`: the findings and their words are saved together with the status
// (lib/verify-override.mjs), and "done, not verified" shows until full proof exists.
//
// LIMIT: the check is in these commands. setFeatureStatus / setStage only change data in memory, and a
// hand edit of the ledger file is not checked. The rule that only the owner uses --unverified is
// hooks/self-unlock-guard.mjs: a guardrail against mistakes, not a wall.
import { fixBudgetOf } from "./fix-budget.mjs";
import { inCodexSession } from "./lib/host.mjs";
import { codeRevision } from "./lib/proof-freshness.mjs";
import { openRejection } from "./lib/review-findings.mjs";
import {
  activeOverride,
  covers,
  overrideLabel,
  recordUnverified,
  settleOverrides,
} from "./lib/verify-override.mjs";
import { saveState, setFeatureStatus, setStage } from "./scope-state.mjs";
import { emit, learn } from "./scope-state-events.mjs";

const IN_FLIGHT = new Set(["built", "reviewed", "fixed"]);
const words = (v) => (v?.trim() && !v.trim().startsWith("--") ? v.trim() : null);
const note = (text) => console.error(`[scope] ${text}`);

function refuse(lines) {
  for (const l of lines) note(l);
  process.exit(1);
}

function refusal(subject, findings, command) {
  return [
    `${subject} is not verified, so it was not marked done. What is missing:`,
    ...findings.map((f) => `  - ${f.id.split(":")[0]}: ${f.why}${f.run ? ` Run: ${f.run}` : ""}`),
    `Run what is named above, then run this again: node .playdreams/scripts/scope-state.mjs ${command}`,
    `Only the USER may close it without proof, in their own words, in a terminal of their own:`,
    `  node .playdreams/scripts/scope-state.mjs ${command} --unverified "<reason>"`,
  ];
}

// On Codex the agent's commands are not told apart from the user's, so the user's word is given outside
// it (as in secret-in-build.mjs).
function ownWord(argv) {
  const used = ["--unverified", "--override-rejection"].find((f) => argv.includes(f));
  if (used && inCodexSession())
    refuse([`${used} is the user's: they type it in a terminal of their own, not inside Codex.`]);
}

const codeVersionNow = () => {
  try {
    return codeRevision({ root: process.cwd(), save: false }).revision;
  } catch {
    return null; // the engine is unknown: the entry says so
  }
};

/**
 * May `next` (the ledger as it would be) be saved? Exits 1 with the list when not. Under --unverified it
 * adds the override to `next`. `accepted` is an override already in force: the owner is not asked twice
 * about what they accepted. Returns the label to print, or null.
 */
async function requireProof(next, { argv, flag, subject, command, at, accepted = null }) {
  const asked = argv.includes("--unverified");
  const reason = words(flag("unverified"));
  if (asked && !reason) refuse([`--unverified needs a reason: --unverified "<reason>"`]);
  const { doneProof } = await import("./lib/done-proof.mjs");
  // Finishing the project calls a feature still in work done too.
  const status = IN_FLIGHT.has(next.feature?.status) ? "done" : next.feature?.status;
  const state = { ...next, feature: { ...next.feature, status } };
  const proof = doneProof({ cwd: process.cwd(), env: process.env, state });
  const { findings, unavailable, skip } = proof;
  for (const w of proof.warnings) note(w);
  const unknown = unavailable ?? (/cannot verify|unknown engine/.test(skip ?? "") ? skip : null);
  if (unknown) note(`${subject} could not be verified: ${unknown}`);
  if (!findings.length) {
    if (asked) note("--unverified was not needed and is not recorded.");
    if (!unavailable && !skip) settleOverrides(next, at);
    return null;
  }
  if (reason) {
    const ids = findings.map((f) => f.id);
    recordUnverified(next, { findings: ids, codeVersion: codeVersionNow(), reason, at });
    return overrideLabel(next.verifyOverrides.at(-1));
  }
  const open = accepted ? findings.filter((f) => !covers(accepted, f.id)) : findings;
  if (open.length) refuse(refusal(subject, open, command));
  note(`${subject} is ${overrideLabel(accepted)}`);
  return null;
}

/** `set-stage --to <stage>` */
export async function runSetStage(argv, { flag, needState }) {
  ownWord(argv);
  const s = needState();
  const to = flag("to");
  const next = setStage(s, to);
  let label = null;
  if (to === "done")
    label = await requireProof(next, {
      argv,
      flag,
      subject: next.feature?.id ? `The project (feature ${next.feature.id})` : "The project",
      command: "set-stage --to done",
      at: next.stageEnteredAt,
      accepted: activeOverride(s),
    });
  saveState(next);
  await emit("stage", { from: s.stage, to, stagedAt: next.stageEnteredAt });
  console.log(`[scope] stage ${s.stage} -> ${label ?? to}`);
}

/** `set-feature --status <s> [--override-rejection "<reason>"] [--unverified "<reason>"]` */
export async function runSetFeatureStatus(argv, { flag, needState }) {
  ownWord(argv);
  const s = needState();
  const status = flag("status");
  const id = s.feature?.id;
  const rejected = status === "done" && openRejection(".", id).open;
  const reason = flag("override-rejection");
  if (rejected && !words(reason))
    refuse([
      `Feature ${id} has an open rejection. A passing re-review is required. ` +
        'Only the USER may override with --override-rejection "<reason>" in their own words.',
    ]);
  const next = setFeatureStatus(s, status);
  let label = null;
  if (status === "done")
    label = await requireProof(next, {
      argv,
      flag,
      subject: `Feature ${id}`,
      command: "set-feature --status done",
      at: next.updatedAt,
    });
  if (rejected) {
    const entry = { feature: id, reason, at: next.updatedAt };
    next.rejectionOverrides = [...(next.rejectionOverrides ?? []), entry];
  }
  saveState(next);
  await learn("feature", s, next);
  if (status === "fixed")
    await emit("play-iter", {
      featureId: next.feature?.id ?? "",
      attempt: next.feature?.fixAttempts ?? 0,
      reason: flag("reason") ?? "review",
    });
  const fix =
    next.feature?.fixAttempts > 0 ? ` (fix ${next.feature.fixAttempts}/${fixBudgetOf(next)})` : "";
  console.log(`[scope] feature ${next.feature?.id ?? "?"}: ${label ?? status}${fix}`);
}
