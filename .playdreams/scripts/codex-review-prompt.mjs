// Prompt construction for the external Codex review wrapper (codex-review.mjs) — builds the
// review prompt for both shapes the harness commissions, `plan` and `code`, in either output mode
// (`legacy` prose lines or `schema` JSON, lib/codex-review-output.mjs). Pure string building, no
// I/O, so every framing decision is testable without spawning anything.
//
// ORDERING IS LOAD-BEARING. One canonical STABLE PREFIX per (output mode, review shape) is emitted
// first and the per-run specifics LAST: a measured run cached 48,384 of 65,317 input tokens (74%),
// and that only holds while the leading bytes are identical across reviews. The output-mode
// instructions sit in that prefix, never below the divider. Never interpolate a run value above
// the "THIS RUN" divider.
import { LIMITS, OUTPUT_MODES, REFUSAL_TOKEN } from "./lib/codex-review-output.mjs";

// Pasted verbatim into every prompt. The structural half of containment is the caller's
// `git status --porcelain` diff — this clause is the cheap half, not the guarantee.
export const READ_ONLY_CLAUSE =
  "READ-ONLY REVIEW. You have filesystem access. Do not create, modify, move or delete any " +
  "file, and do not run any command that writes, commits, stages, stashes or pushes. Read " +
  "whatever you need, then report findings only. The caller snapshots `git status --porcelain` " +
  "before and after this run and reports every file that changed.";

// The two proof lines a LEGACY report must open with. Kept here (not in the verifier) so the text
// the model is asked for and the text the verifier parses are authored side by side.
export const PROOF_FORMAT = [
  "  LOCAL-READ-PROOF: <the token inside the probe file named below>",
  "  TARGET-WITNESS: <the witness path named below, exactly as written> bytes=<its exact size in bytes>",
].join("\n");

const HEAD = `You are an external adversarial reviewer for the PlayDreams harness. You were commissioned
deliberately for cross-provider independence: you are not the model that authored this work, and
your value is finding what the authoring model could not see. Be direct and specific. Do not
compliment the work, and do not summarise it back — the caller has read it.

${READ_ONLY_CLAUSE}

PROOF OF LOCAL READ (mandatory).
A blocked filesystem sandbox does not stop you answering. It makes you answer from a connected
remote source (a pushed git remote) instead, which is NOT the tree under review: every uncommitted
change is invisible there and nothing in your answer would say so. Read the probe file, and
measure the witness file's byte size with a real command on this machine
(\`(Get-Item <path>).Length\` on Windows, \`wc -c < <path>\` elsewhere). Do not guess either value,
do not infer it, and do not reconstruct it from a remote copy. The caller verifies every proof
value against ground truth and discards the review if any is wrong — a fabricated proof wastes
the whole run.`;

const LEGACY_OUTPUT = `OUTPUT FORMAT: PROSE REPORT.
Your report MUST BEGIN with exactly these two lines, before any prose, heading or code fence:

${PROOF_FORMAT}

If you cannot read local files, do NOT fabricate the lines: write ${REFUSAL_TOKEN} as the first
line and stop.
- Severity. HIGH = a correctness bug, a runtime failure, security or secret exposure, data loss, a
  broken acceptance criterion, a silently-disabled gate, or a direct contradiction of a stated
  requirement. MEDIUM = real but non-blocking. LOW = optional.
- Close with exactly one verdict line, on its own line, as the last line of the report:
  VERDICT: pass | VERDICT: conditional-pass | VERDICT: fail`;

const L = LIMITS.strings;
const SCHEMA_OUTPUT = `OUTPUT FORMAT: ONE JSON OBJECT.
Your final message is exactly one JSON object conforming to the output schema supplied with this
run, and nothing else: no prose, heading or code fence before or after it. Output that is not
valid JSON, or does not conform, voids the whole run — there is no fallback to reading prose.
- proof: token = the token inside the probe file named below; witnessPath = the witness path named
  below, exactly as written; witnessBytes = its exact size in bytes (an integer); manifestHash =
  the manifest hash named below, copied exactly, or null when this run names no manifest. If you
  cannot read local files, do NOT fabricate: set proof.token to "${REFUSAL_TOKEN}", leave findings
  empty, and stop.
- verdict: "pass" | "conditional-pass" | "fail". summary: at most ${L.summary} characters.
- findings[]: severity "P0" (blocking: runtime failure, security or secret exposure, data loss, a
  silently-disabled gate) | "P1" (high: a correctness bug, a broken acceptance criterion, a direct
  contradiction of a stated requirement) | "P2" (real but non-blocking) | "P3" (optional);
  confidence "high" | "medium" | "low"; file = a path exactly as it sits under the review root
  (repository-relative; only a file this run gives you) or null; line = a positive integer or null;
  section = the heading a plan finding is about, or null; then title, requirement (the violated
  requirement), scenario (the concrete failure) and fix (the specific correction).
- Limits (characters): title ${L.title}, file ${L.file}, section ${L.section},
  requirement ${L.requirement}, scenario ${L.scenario}, fix ${L.fix}; at most ${LIMITS.findings} findings.
- unconfirmed[]: unverified hypotheses, at most ${LIMITS.unconfirmed}, each at most
  ${L.unconfirmed} characters; they are not findings.
- Contradictions void the run: verdict "pass" with any P0 or P1 finding, or "fail" with no findings.`;

const METHOD = `HOW TO REVIEW
- Two passes. Pass 1 (coverage): enumerate every plausible issue, with no severity filtering — a
  reviewer told up front to report only high-severity findings suppresses real defects. Pass 2
  (evidence): try to CONFIRM each candidate against the artifact itself, then publish only what is
  reproducible or strongly evidenced. Probing beats reading.
- Every published finding carries: severity - confidence - file:line (or section) - the violated
  requirement - the concrete failure scenario - a specific correction. A finding with no failure
  scenario is a suggestion, not a finding.
- Cap the noise, not the hunt. At most the 5 most consequential non-blocking findings in the main
  report; put the remainder in a short appendix (schema mode: as P3). Blocking findings are never
  capped. Unverified hypotheses go in a clearly-labelled "Unconfirmed" section (max 5; schema
  mode: the unconfirmed array) and are not counted as findings.`;

const OUTPUTS = Object.freeze({ legacy: LEGACY_OUTPUT, schema: SCHEMA_OUTPUT });

const PLAN_FRAMING = `REVIEW SHAPE: PLAN.
The artifact is a design or implementation plan, not shipped code. The question is whether
following it would actually work. Hunt specifically for: unstated assumptions the plan rests on;
failure modes it never names; wrong sequencing (a step needing something a later step produces);
steps whose completion cannot be verified; irreversible actions with no rollback; hidden coupling
between steps declared independent; scope that is not actually bounded; and any claim about the
existing code that the code contradicts — check each such claim against the files this run gives
you (listed under THIS RUN), never take the plan's word for it. When the code a claim names is not
among those files, do not guess: record it as unconfirmed, naming the file you would need.
Do NOT rewrite the plan, and do not propose a different plan wholesale. Report on this one.`;

const CODE_FRAMING = `REVIEW SHAPE: CODE.
The artifact is a change to a working repository. Read the diff AND the surrounding code it
touches — a diff read in isolation hides the defects that matter most. Hunt for: correctness bugs;
error paths and edge cases the change opens; a check whose subject is a discovered or enumerated
set and which therefore reports success in proportion to how badly its discovery broke (a vacuous
pass); a gate that records a result without any consumer requiring it; tests that assert the
implementation rather than the requirement; a changed pre-existing assertion with no stated
justification (that can make a real bug permanent and test-defended); concurrency and ordering
assumptions; and resource or platform assumptions — this repository ships on Windows, Linux and
macOS. Verify claims rather than trusting them. Do NOT edit anything.`;

export const FRAMINGS = Object.freeze({ plan: PLAN_FRAMING, code: CODE_FRAMING });
export const MODES = Object.freeze(Object.keys(FRAMINGS));

// What a snapshot holds, stated exactly: the reviewer must not assume the rest of the repository
// is there (a plan review captures only the plan unless --context adds the code it names).
function snapshotContents(s, targets, contexts) {
  const parts = [];
  if (s.patchPath)
    parts.push(`the patch and the ${s.changed ?? "changed"} changed file(s) it touches`);
  if (targets.length) parts.push(`${targets.length} file(s) under review`);
  if (contexts.length) parts.push(`${contexts.length} context file(s)`);
  parts.push("the manifest and the probe file under _codex-review/");
  return [
    `This snapshot contains ONLY: ${parts.join("; ")}. Nothing else from the repository is present`,
    "(no other source file, no git history). A claim about any file not listed here cannot be",
    "checked in this run: record it as unconfirmed, naming the file, instead of guessing.",
  ];
}

// The default review shape: an immutable snapshot (lib/codex-snapshot.mjs). The reviewer is told
// what the snapshot is and that it is not a git repository, so it reads the captured patch instead
// of running git against a tree that is not there.
function snapshotBlock({ snapshot: s, targets = [], contexts = [] }) {
  const lines = [
    `Review root (an IMMUTABLE SNAPSHOT of exactly what is under review; review this, not any live repository): ${s.root}`,
    `Manifest (every captured file with its sha256, and the commit ids it was taken from): ${s.manifestPath}`,
    `Manifest hash (sha256 of the manifest file): ${s.manifestHash}`,
    "The snapshot is not a git repository. Files sit at their repository-relative paths under the",
    "review root; cite findings by those paths.",
    ...snapshotContents(s, targets, contexts),
  ];
  if (s.patchPath) {
    const refs = s.refs?.base
      ? `\`git diff ${s.refs.base.sha}...${s.refs.head.sha}\` (${s.refs.base.ref}...HEAD at launch)`
      : `\`git diff ${s.refs?.head?.sha ?? "HEAD"}\` plus untracked files (the uncommitted change)`;
    lines.push(`Diff under review: the exact patch ${refs}, captured at ${s.patchPath}.`);
    lines.push("The changed files' contents are in the snapshot; read the patch AND those files.");
  }
  if (targets.length) {
    lines.push("Files under review (absolute paths inside the snapshot):");
    for (const t of targets) lines.push(`  - ${t}`);
  }
  if (contexts.length) {
    lines.push("Context (read as needed to judge the change; not itself under review):");
    for (const c of contexts) lines.push(`  - ${c}`);
  }
  return lines.join("\n");
}

function targetBlock({ targets = [], contexts = [], base, uncommitted }) {
  const lines = [];
  if (uncommitted) {
    lines.push("Diff under review: the UNCOMMITTED working-tree diff (`git diff HEAD`, plus any");
    lines.push("untracked files listed by `git status --porcelain`).");
  }
  if (base)
    lines.push(
      `Diff under review: \`git diff ${base}...HEAD\` (also read \`git log ${base}..HEAD\`).`,
    );
  if (targets.length) {
    lines.push("Files under review (absolute paths, read them directly):");
    for (const t of targets) lines.push(`  - ${t}`);
  }
  if (contexts.length) {
    lines.push("Context (read as needed to judge the change; not itself under review):");
    for (const c of contexts) lines.push(`  - ${c}`);
  }
  return lines.join("\n");
}

/**
 * Build the full review prompt. Everything above the "THIS RUN" divider is byte-identical across
 * runs of the same review shape and output mode; everything below it is this run's material.
 *
 * @param {object} o
 * @param {"plan"|"code"} o.mode
 * @param {string} o.repoRoot absolute repository root
 * @param {string} o.probePath absolute path to the probe file holding the token
 * @param {{path:string, bytes:number}} o.witness the file whose size proves a local read
 * @param {string[]} [o.targets] absolute paths under review
 * @param {string} [o.base] git ref to diff against (code mode)
 * @param {boolean} [o.uncommitted] review the uncommitted diff (code mode)
 * @param {string[]} [o.contexts] absolute context paths (read as needed, not under review)
 * @param {object} [o.snapshot] {root, manifestPath, manifestHash, patchPath, refs}: the immutable
 *   snapshot the review reads; absent = a --live review of repoRoot
 * @param {string} [o.focus] the caller's request-specific framing, emitted last
 * @param {string} [o.authoredBy] the authoring tier, for the reviewer floor
 * @param {"legacy"|"schema"} [o.outputMode] the output contract (lib/codex-review-output.mjs)
 */
export function buildPrompt(o) {
  const { mode, repoRoot, probePath, witness, outputMode = "legacy" } = o;
  if (!FRAMINGS[mode])
    throw new TypeError(
      `unknown review mode: ${JSON.stringify(mode)} (valid: ${MODES.join(", ")})`,
    );
  if (!OUTPUT_MODES.includes(outputMode))
    throw new TypeError(
      `unknown output mode: ${JSON.stringify(outputMode)} (valid: ${OUTPUT_MODES.join(", ")})`,
    );
  if (!repoRoot) throw new TypeError("buildPrompt: repoRoot is required");
  if (!probePath) throw new TypeError("buildPrompt: probePath is required");
  if (!witness?.path || !Number.isInteger(witness?.bytes))
    throw new TypeError("buildPrompt: witness {path, bytes:int} is required");
  const targets = o.snapshot ? snapshotBlock(o) : targetBlock(o);
  const run = [
    "── THIS RUN ─────────────────────────────────────────────────────────────────",
    o.authoredBy ? `AUTHORED-BY: ${o.authoredBy}` : null,
    o.snapshot ? null : `Repository root (absolute, a LIVE tree): ${repoRoot}`,
    `Probe file (read it — it contains one line, \`PROBE-TOKEN: <token>\`): ${probePath}`,
    `Witness file (measure its byte size): ${witness.path}`,
    "",
    targets || "Scope: the repository at the root above.",
    o.focus ? `\nWhat this review is FOR (answer this specifically):\n${o.focus}` : null,
  ]
    .filter((l) => l !== null)
    .join("\n");
  return `${HEAD}\n\n${OUTPUTS[outputMode]}\n\n${METHOD}\n\n${FRAMINGS[mode]}\n\n${run}\n`;
}
