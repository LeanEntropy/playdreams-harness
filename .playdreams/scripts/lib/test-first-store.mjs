// Test-first record per feature (plan 8.1, safeguards 2 + 3): the durable ledger behind
// `test-first.mjs`. One JSON file per feature under .playdreams/var/state/test-first/<ID>.json:
//   implDispatches  — every implementer dispatch that declared the feature (feature-dispatch-gate)
//   reds            — each recorded RED run: the command, its runner evidence (cases) and a snapshot of
//                     every acceptance-test file it ran (lib/test-integrity.mjs). CUMULATIVE: a later
//                     red never replaces an earlier one's obligations.
//   checks          — each `check`: ok, the violations, the uncovered clauses, the problems
// ENROLLMENT is persisted apart from the evidence (review fix #1): a marker file under
// var/state/test-first-enrolled/<ID> plus `feature.testFirst` on the ledger. Losing, clearing or
// corrupting the evidence file therefore never grandfathers an enrolled feature: an absent record of an
// enrolled feature, or any unreadable/invalid record, is UNVERIFIABLE — a block with the remedy.
// A feature never enrolled and with no record is not under the rule (back-compat: never trapped).
// UNITY OPTS IN PER FEATURE: its runner (unity-test.mjs) came after the first Unity features. A feature
// enrolled as new since then has a second line, `runner=unity-test`, in its marker file and is held to
// the whole rule. Any other Unity feature keeps a stated "not verified" notice, never a pass, for good;
// a damaged record or a weakened recorded test still blocks it.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { STATE_DIR } from "../paths.mjs";
import { withFileLock, writeFileAtomic } from "../sprint-status.mjs";
import { contractRel, readContract } from "./feature-contract-store.mjs";
import { readConfig, readScopeState } from "./game-dir-config.mjs";
import { formatViolations, integrityViolations } from "./test-integrity.mjs";
import { hasRunner } from "./test-runners.mjs";

export const TEST_FIRST_DIR = `${STATE_DIR}/test-first`;
export const ENROLL_DIR = `${STATE_DIR}/test-first-enrolled`;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export function recordPath(root, id) {
  if (!ID_RE.test(String(id ?? ""))) throw new Error(`bad feature id: ${id}`);
  return join(root, TEST_FIRST_DIR, `${id}.json`);
}
const enrollPath = (root, id) => join(root, ENROLL_DIR, id);

const isObj = (x) => !!x && typeof x === "object" && !Array.isArray(x);

/** Schema check of a parsed record. -> null when valid, else why not. */
export function validateRecord(rec, id) {
  if (!isObj(rec)) return "not a JSON object";
  if (rec.version !== 1) return `unknown version ${JSON.stringify(rec.version)}`;
  if (rec.feature !== id) return `record names feature ${JSON.stringify(rec.feature)}, not ${id}`;
  for (const k of ["implDispatches", "reds", "checks"])
    if (!Array.isArray(rec[k])) return `field ${k} is missing or not a list`;
  for (const [i, r] of rec.reds.entries()) {
    if (!isObj(r) || typeof r.at !== "string" || !Array.isArray(r.cmd) || !Array.isArray(r.tests))
      return `reds[${i}] is malformed`;
    if (r.tests.some((t) => !isObj(t) || typeof t.file !== "string" || !isObj(t.snapshot)))
      return `reds[${i}].tests is malformed`;
  }
  for (const [i, c] of rec.checks.entries())
    if (!isObj(c) || typeof c.at !== "string" || typeof c.ok !== "boolean")
      return `checks[${i}] is malformed`;
  return null;
}

/** -> { state: "absent"|"unreadable"|"invalid"|"ok", record?, reason? }. Never throws on content. */
export function loadRecord(root, id) {
  const p = recordPath(root, id);
  let text;
  try {
    text = readFileSync(p, "utf8");
  } catch (e) {
    if (e?.code === "ENOENT") return { state: "absent" };
    return { state: "unreadable", reason: `cannot read ${p}: ${e.message}` };
  }
  let rec;
  try {
    rec = JSON.parse(text);
  } catch (e) {
    return { state: "unreadable", reason: `${p} is not valid JSON (${e.message})` };
  }
  const bad = validateRecord(rec, id);
  return bad ? { state: "invalid", reason: `${p}: ${bad}` } : { state: "ok", record: rec };
}

/** The record when it is present and valid, else null (status display; gates use loadRecord). */
export function readRecord(root, id) {
  const r = loadRecord(root, id);
  return r.state === "ok" ? r.record : null;
}

const blank = (id) => ({ version: 1, feature: id, implDispatches: [], reds: [], checks: [] });
const damagedRemedy = (id) =>
  `the user types \`! rm ${TEST_FIRST_DIR}/${id}.json\` in the prompt (or can restore it from version control), ` +
  `then re-record the feature's REDs with test-first.mjs red --feature ${id}`;

/** Read-modify-write one feature's record under its lock. Refuses to overwrite a damaged record. */
export function updateRecord(root, id, fn) {
  const p = recordPath(root, id);
  mkdirSync(dirname(p), { recursive: true });
  const held = withFileLock(p, () => {
    const cur = loadRecord(root, id);
    if (cur.state === "unreadable" || cur.state === "invalid")
      throw new Error(`test-first record is damaged (${cur.reason}) — ${damagedRemedy(id)}`);
    const rec = cur.record ?? blank(id);
    const out = fn(rec) ?? rec;
    writeFileAtomic(p, `${JSON.stringify(out, null, 2)}\n`);
    return out;
  });
  if (!held.ok) throw new Error(`test-first record ${p} is locked (${held.reason})`);
  return held.value;
}

const RUNNER_LINE = "runner=unity-test";
const engineOf = (root, state) => state?.engine?.engine ?? readConfig(root)?.engine;

/** Is this feature new to test-first: no marker, no record and no work on the ledger? Ask BEFORE an
 * implementer dispatch moves the ledger. */
export function isNewFeature(root, id, state = readScopeState(root)) {
  if (existsSync(enrollPath(root, id)) || loadRecord(root, id).state !== "absent") return false;
  const f = state?.feature;
  return f?.id !== id || (f.testFirst !== true && [null, undefined, "planned"].includes(f.status));
}

/** Persist enrollment apart from the evidence file (idempotent: an existing marker never changes).
 * `fresh` (isNewFeature) puts a feature under its engine's opt-in runner. */
export function enroll(root, id, at = new Date().toISOString(), { fresh = false } = {}) {
  const p = enrollPath(root, id);
  recordPath(root, id); // validates the id
  if (existsSync(p)) return;
  mkdirSync(dirname(p), { recursive: true });
  const optIn = fresh && !hasRunner(engineOf(root, readScopeState(root)));
  writeFileSync(p, optIn ? `${at}\n${RUNNER_LINE}\n` : `${at}\n`);
}

/** Enrolled = a marker file, or the ledger's active feature flagged testFirst. */
export function isEnrolled(root, id, state) {
  if (state?.feature?.id === id && state.feature.testFirst === true) return true;
  return existsSync(enrollPath(root, id));
}

export function recordImplDispatch(
  root,
  id,
  { dispatchId = null, at = new Date().toISOString(), fresh = isNewFeature(root, id) } = {},
) {
  enroll(root, id, at, { fresh }); // first: a failed record write below still leaves the feature enrolled
  return updateRecord(root, id, (r) => {
    r.implDispatches.push({ at, dispatchId });
    return r;
  });
}

/** Active + exception clause ids of the feature's contract (none when it has no contract). */
export function contractClauseIds(root, id) {
  if (!existsSync(join(root, contractRel(id)))) return [];
  const c = readContract(root, id);
  return (c?.clauses ?? []).filter((k) => k.status !== "superseded").map((k) => k.id);
}

const TAG_RE = /\bAC:\s*([A-Za-z0-9_.\-/]+(?:\s*,\s*[A-Za-z0-9_.\-/]+)*)/g;

/** Clause ids tagged `AC: <clause>` (or `AC: <FEATURE>/<clause>`) anywhere in the text. */
export function taggedClauses(text, id) {
  const out = new Set();
  for (const m of String(text ?? "").matchAll(TAG_RE))
    for (const part of m[1].split(",")) {
      const p = part.trim();
      out.add(p.startsWith(`${id}/`) ? p.slice(id.length + 1) : p);
    }
  return out;
}

/** Every red-recorded test file -> EVERY snapshot of it (cumulative obligations, oldest first). */
export function redFiles(rec) {
  const m = new Map();
  for (const red of rec?.reds ?? [])
    for (const t of red.tests ?? []) m.set(t.file, [...(m.get(t.file) ?? []), t.snapshot]);
  return m;
}

const readOrNull = (p) => {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return null;
  }
};

/** { violations, uncovered } of the record's red-recorded files as they are NOW under `cwd`. */
export function auditRecord(root, cwd, id, rec) {
  const violations = [];
  const seen = new Set();
  const tagged = new Set();
  for (const [file, snaps] of redFiles(rec)) {
    const text = readOrNull(join(cwd, file));
    for (const snap of snaps)
      for (const v of integrityViolations(file, snap, text)) {
        const k = `${v.kind}|${v.detail}`;
        if (!seen.has(`${file}|${k}`)) violations.push(v);
        seen.add(`${file}|${k}`);
      }
    for (const c of taggedClauses(text, id)) tagged.add(c);
  }
  const uncovered = contractClauseIds(root, id).filter((c) => !tagged.has(c));
  return { violations, uncovered };
}

const optedIn = (root, id) =>
  ID_RE.test(id ?? "") &&
  (readOrNull(enrollPath(root, id)) ?? "").split(/\r?\n/).slice(1).includes(RUNNER_LINE);

/** The "not verified" sentence for a feature on an engine whose runner it did not opt in to, else null. */
export function noRunnerNote(root, id, state = readScopeState(root)) {
  return hasRunner(engineOf(root, state)) || optedIn(root, id)
    ? null
    : "test-first: not verified, no Unity runner";
}

const underRule = (root, id, state, rec) =>
  isEnrolled(root, id, state) || rec?.implDispatches?.length > 0;

const weakenedReason = (id, violations) =>
  violations.length
    ? `acceptance tests for ${id} were weakened after their red run:\n${formatViolations(violations)}`
    : null;

/**
 * The turn-end verdict for a feature claimed done: null when satisfied or not under the rule,
 * else a reason string. A damaged record, or a missing record of an enrolled feature, is UNVERIFIABLE.
 */
export function testFirstReason(root, cwd, state) {
  const id = state?.feature?.id;
  if (!id || !ID_RE.test(id)) return null;
  const loaded = loadRecord(root, id);
  if (loaded.state === "unreadable" || loaded.state === "invalid")
    return `UNVERIFIABLE — the test-first record for ${id} is damaged (${loaded.reason}); ${damagedRemedy(id)}`;
  const rec = loaded.record;
  if (!underRule(root, id, state, rec)) return null;
  if (noRunnerNote(root, id, state))
    return weakenedReason(id, auditRecord(root, cwd, id, rec).violations);
  if (!rec)
    return `UNVERIFIABLE — ${id} is enrolled under test-first but its record is missing; re-record its REDs with test-first.mjs red --feature ${id}`;
  if (!rec.reds.length)
    return `no RED run recorded for ${id} — every acceptance test must fail before the code exists (test-first.mjs red)`;
  const last = rec.checks.at(-1);
  if (!last?.ok)
    return `no passing test-first check for ${id} (test-first.mjs check --feature ${id})`;
  const epoch = state.feature.startedAt;
  if (epoch && last.at < epoch)
    return `the last test-first check for ${id} predates the current verify epoch (${epoch}) — re-run test-first.mjs check`;
  if (last.at < rec.reds.at(-1).at)
    return `a RED was recorded after the last check for ${id} — re-run test-first.mjs check`;
  const { violations, uncovered } = auditRecord(root, cwd, id, rec);
  if (violations.length) return weakenedReason(id, violations);
  if (uncovered.length)
    return `contract clause(s) with no red-recorded test tagged AC: <clause> for ${id}: ${uncovered.join(", ")}`;
  return null;
}

/** The Stop-hook block for a test-first reason (Claude Code reads {decision:"block", reason}). */
export function testFirstPayload(reason) {
  return {
    decision: "block",
    reason:
      `Feature marked done but test-first acceptance does not hold: ${reason}. ` +
      "Records come from the tool, never by hand: `node .playdreams/scripts/test-first.mjs red --feature <ID> --tests <files> -- <cmd>` " +
      "before the code, then `test-first.mjs check --feature <ID>`. Fix the implementation; never weaken, skip or delete a test.",
  };
}

/** verify-feature-gate's step: { block: true, payload, featureId } when the record fails, else
 * { block: false }, with a `warning` when the rule applies but the feature has no runner. */
export function testFirstBlock(cwd, state, featureId) {
  const reason = testFirstReason(cwd, cwd, state);
  if (reason) return { block: true, payload: testFirstPayload(reason), featureId };
  const id = state?.feature?.id;
  const ruled = ID_RE.test(id ?? "") && underRule(cwd, id, state, readRecord(cwd, id));
  const warning = ruled ? noRunnerNote(cwd, id, state) : null;
  return warning ? { block: false, warning } : { block: false };
}
