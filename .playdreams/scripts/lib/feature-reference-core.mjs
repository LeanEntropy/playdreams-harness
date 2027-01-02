// feature-reference-core — the on-disk shape of an integrated-screen reference and the checks that
// bind it to an owner approval. Shared by feature-reference.mjs (writer), feature-checks.mjs (reader)
// and the Stage 5 build verifier (verifyIntegratedReference).
//
//   docs/features/<ID>/reference/candidate-<n>/candidate.json      { feature, n, commit, at, scenarios }
//   docs/features/<ID>/reference/candidate-<n>/<scenario>/f000.png  downscaled burst frames
//   docs/features/<ID>/reference/candidate-<n>/<scenario>/events.json  { fixedFps, frames:[{png,frame,tMs}], events }
//   docs/features/<ID>/reference/candidate-<n>/<scenario>/manifest.json { schema, files: { name: sha256 } }
//   docs/features/<ID>/reference/approved/…                         the promoted candidate (same shape)
//
// The contract's `reference.integrated.scenarios[<scenario>]` holds the sha256 of that scenario's
// manifest.json bytes. A reference is GOOD only when every file still hashes to its manifest, every
// manifest still hashes to the contract, and the contract's approvalEvent is a `reference-approved`
// row for this feature and reference id that names its `reference-proposed` event (the digests the
// owner was shown) and whose source is owner feedback on the same feature recorded after that
// proposal, or an owner prompt typed after it. Scenario names are validated before any path join.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isOwnerFeedback } from "./feature-events-store.mjs";
import { SCENARIO_NAME_RE } from "./feature-scenario.mjs";

export const MANIFEST_SCHEMA = "feature-reference-manifest/1";
export const referenceRel = (feature) => `docs/features/${feature}/reference`;
export const candidateRel = (feature, n) => `${referenceRel(feature)}/candidate-${n}`;
export const approvedRel = (feature) => `${referenceRel(feature)}/approved`;
export const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const FILE_RE = /^[A-Za-z0-9._-]+$/;

/** The manifest object for a scenario dir: every plain file except manifest.json, sorted. */
export function buildManifest(dir) {
  const files = {};
  for (const name of readdirSync(dir).sort()) {
    if (name === "manifest.json" || !FILE_RE.test(name)) continue;
    files[name] = sha256(readFileSync(join(dir, name)));
  }
  return { schema: MANIFEST_SCHEMA, files };
}

export const manifestText = (m) => `${JSON.stringify(m, null, 2)}\n`;

/** Problems with one scenario dir against an expected manifest sha (null = do not compare). */
export function scenarioDirProblems(dir, expectedSha = null) {
  const mp = join(dir, "manifest.json");
  if (!existsSync(mp)) return [`${dir}: no manifest.json`];
  const raw = readFileSync(mp);
  const problems = [];
  if (expectedSha && sha256(raw) !== expectedSha)
    problems.push(
      `${dir}/manifest.json sha256 ${sha256(raw).slice(0, 12)} != contract ${expectedSha.slice(0, 12)}`,
    );
  let m;
  try {
    m = JSON.parse(String(raw));
  } catch {
    return [...problems, `${dir}/manifest.json is not JSON`];
  }
  const now = buildManifest(dir).files;
  const want = m?.files ?? {};
  for (const [name, sha] of Object.entries(want))
    if (now[name] !== sha)
      problems.push(`${dir}/${name} ${now[name] ? "changed" : "is missing"} since the manifest`);
  for (const name of Object.keys(now))
    if (!(name in want)) problems.push(`${dir}/${name} is not in the manifest`);
  return problems;
}

/** The reference id for a set of per-scenario manifest shas: stable, content-derived. */
export function referenceId(feature, n, scenarios) {
  const keyed = Object.keys(scenarios)
    .sort()
    .map((k) => `${k}:${scenarios[k]}`)
    .join("\n");
  return `${feature}-ref${n}-${sha256(keyed).slice(0, 12)}`;
}

/** The `reference-proposed` event for (feature, candidate n): the LAST one, since numbers can recur. */
export function proposalOf(events, feature, n) {
  return (
    events.findLast(
      (e) => e.kind === "reference-proposed" && e.feature === feature && e.candidate === n,
    ) ?? null
  );
}

/** The words an owner approval must contain: names the feature AND the candidate it approves. */
export const approvalToken = (feature, n) => `approve ${feature}/candidate-${n}`;

const norm = (t) =>
  String(t ?? "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
/** The token must be a WHOLE LINE (trimmed, whitespace-collapsed, case-insensitive), never a
 *  substring: "approve F-X/candidate-12" and "don't approve F-X/candidate-1" do not match. */
export const hasToken = (text, token) =>
  String(text ?? "")
    .split(/\r?\n/)
    .some((line) => norm(line) === norm(token));

/** The proposal for the same feature that came after `proposal` (it closes the approval window). */
export const nextProposal = (events, proposal) =>
  events.find(
    (e) =>
      e.kind === "reference-proposed" && e.feature === proposal.feature && e.seq > proposal.seq,
  ) ?? null;

/**
 * Is the source an owner statement that approves exactly `proposal`? Bound to its subject:
 *   - feedback: hook-captured owner feedback on the SAME feature, recorded after this proposal and
 *     before the next proposal for the feature, whose text has approvalToken(feature, n) as a whole line;
 *   - prompt (`--source-quote`): an owner prompt typed in the same window, whose quote has the
 *     token as a whole line. At approve time `quote` is the matched text; a recorded event carries `approvalToken`.
 * Another approval event (any feature, any reference) is never an eligible source.
 * Returns null when eligible, else the reason.
 */
export function approvalSourceProblem(events, proposal, src, { quote = null } = {}) {
  if (!proposal)
    return "no reference-proposed event — the candidate was never proposed through feature-reference.mjs";
  const token = approvalToken(proposal.feature, proposal.candidate);
  const next = nextProposal(events, proposal);
  if (src?.sourcePrompt) {
    const at = Date.parse(src.sourcePrompt.at ?? "");
    if (!(Number.isFinite(at) && at >= Date.parse(proposal.at)))
      return "the owner prompt predates the proposal: the owner cannot have approved this candidate";
    if (next && at >= Date.parse(next.at))
      return `the owner prompt came after a newer proposal (seq ${next.seq})`;
    const ok = quote != null ? hasToken(quote, token) : src.approvalToken === token;
    return ok
      ? null
      : `the owner's quote must contain "${token}" as a line on its own (a generic "yes" approves nothing in particular)`;
  }
  const sourceSeq = src?.sourceSeq ?? null;
  const fb = events.find((e) => e.seq === sourceSeq);
  if (!isOwnerFeedback(fb)) return `source seq ${sourceSeq} is not hook-captured owner feedback`;
  if (fb.feature !== proposal.feature)
    return `source seq ${sourceSeq} is feedback on ${fb.feature}, not ${proposal.feature}`;
  if (fb.seq <= proposal.seq)
    return `source seq ${sourceSeq} was recorded before the proposal (seq ${proposal.seq})`;
  if (next && fb.seq >= next.seq)
    return `source seq ${sourceSeq} came after a newer proposal (seq ${next.seq})`;
  if (!hasToken(fb.text, token))
    return `source seq ${sourceSeq} does not contain "${token}" as a line on its own`;
  return null;
}

/**
 * Does `reference-approved` event `ev` approve exactly what its proposal showed? Its proposal must be
 * a `reference-proposed` row of the same feature whose content id equals ev.reference, and its source
 * must pass approvalSourceProblem. Returns null when eligible, else the reason.
 */
export function approvalProblem(events, ev) {
  const proposal = events.find((e) => e.seq === ev?.proposalSeq);
  if (proposal?.kind !== "reference-proposed" || proposal.feature !== ev.feature)
    return `approval seq ${ev?.seq} names no reference-proposed event of ${ev?.feature}`;
  if (
    !scenarioNamesProblem(proposal.scenarios) &&
    referenceId(proposal.feature, proposal.candidate, proposal.scenarios) !== ev.reference
  )
    return `approval seq ${ev.seq} is for ${ev.reference}, not the proposed content`;
  return approvalSourceProblem(events, proposal, ev);
}

/** Scenario-name keys must be plain names before any path join (no traversal). */
export function scenarioNamesProblem(scenarios) {
  const keys = Object.keys(scenarios ?? {});
  if (!keys.length) return "no scenarios recorded";
  const bad = keys.filter((k) => !SCENARIO_NAME_RE.test(k));
  return bad.length
    ? `invalid scenario name(s): ${bad.map((k) => JSON.stringify(k)).join(", ")}`
    : null;
}

/**
 * THE VERIFIER (exported for Stage 5). Recomputes the approved reference of `contract` under `root`
 * and checks its approval in `events`. Returns { status: "pass"|"fail"|"absent", problems, scenarios }.
 * `absent` = no integrated reference recorded (never a pass for a reference).
 */
export function verifyIntegratedReference(root, contract, events) {
  const ref = contract?.reference?.integrated ?? {};
  const feature = contract?.feature;
  const names = Object.keys(ref.scenarios ?? {});
  if (!ref.id || !names.length)
    return {
      status: "absent",
      problems: [`${feature}: no approved integrated reference`],
      scenarios: [],
    };
  const badNames = scenarioNamesProblem(ref.scenarios);
  if (badNames)
    return { status: "fail", problems: [`reference.integrated: ${badNames}`], scenarios: [] };
  const problems = [];
  const base = join(root, approvedRel(feature));
  for (const s of names) problems.push(...scenarioDirProblems(join(base, s), ref.scenarios[s]));
  const ev = events.find((e) => e.seq === ref.approvalEvent);
  if (ev?.kind !== "reference-approved" || ev.feature !== feature || ev.reference !== ref.id)
    problems.push(
      `approvalEvent ${ref.approvalEvent} is not a reference-approved event for ${feature} reference ${ref.id}`,
    );
  else {
    const why = approvalProblem(events, ev);
    if (why) problems.push(`approvalEvent ${ref.approvalEvent}: ${why}`);
    const proposed = events.find((e) => e.seq === ev.proposalSeq)?.scenarios ?? {};
    const same =
      names.length === Object.keys(proposed).length &&
      names.every((k) => proposed[k] === ref.scenarios[k]);
    if (!why && !same)
      problems.push("reference.integrated scenarios differ from the proposal the owner approved");
  }
  return { status: problems.length ? "fail" : "pass", problems, scenarios: names };
}

/** Contract mutator: the integrated reference block (used through writeContract). */
export function setIntegratedReference(c, { id, commit, approvalEvent, scenarios }) {
  c.reference = c.reference ?? { integrated: {}, assets: [] };
  c.reference.integrated = { id, commit, approvalEvent, scenarios: { ...scenarios } };
  return c.reference.integrated;
}

/** Contract mutator: add or replace one approved asset entry by path. */
export function upsertAsset(c, { path, sha256: sha, approvalEvent }) {
  c.reference = c.reference ?? { integrated: {}, assets: [] };
  const list = (c.reference.assets ?? []).filter((a) => a.path !== path);
  const entry = { path, sha256: sha, approvalEvent };
  list.push(entry);
  c.reference.assets = list;
  return entry;
}
