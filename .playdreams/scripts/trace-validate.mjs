#!/usr/bin/env node
// trace-validate — schema + semantic validation for reference-trace.json (plan
// v2 I2). The schema catches shape; these rules catch the failure modes a schema
// cannot express, and every one of them is a REFUSAL the plan names explicitly:
//
//   - a claim with an empty refs[] is rejected (a claim with no evidence is not
//     in the trace);
//   - a claim citing a URL the dispatch's tool-result log never returned is
//     rejected (the sharpest failure mode: a fabricated citation);
//   - an expectation pointing at a claim id that does not exist is rejected;
//   - `unknown: true` without a `reason` is rejected — "unknown with a reason"
//     is the contract, and a bare unknown is just a hole;
//   - a claim asserted with a value AND unknown:true is a contradiction;
//   - an `ambiguous` action confidence is rejected unless the action carries a
//     human note resolving it — two onsets in one window is never a pick;
//   - an `untestable` entry on a LOAD-BEARING claim BLOCKS (§5.2 rule 4);
//   - a DURATION claim that does not declare the pixel region it was measured
//     from, the signal edges that bounded the interval, and the capture rate it
//     was measured at is rejected — a number with no region is not bound to any
//     event (trace-durations.mjs, FIX 1);
//   - a duration claim named for a subject moving from A to B but measured
//     entirely inside B BLOCKS: either the region or the name is wrong and only
//     a human knows which.
//
// Deps-free: reuses the draft-07-subset validateNode exported by vfx-validate.mjs,
// the same posture as growth-validate/economy-validate.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { regionBinding } from "./trace-durations.mjs";
import { validateNode } from "./vfx-validate.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const TRACE_SCHEMA = join(HERE, "..", "ui-schemas", "reference-trace-schema.json");
export const SCHEMA_VERSION = 1;

// Normalise a URL for comparison against a tool-result log: scheme+host+path,
// query and fragment dropped, trailing slash dropped, case-folded. A citation
// must match a fetched resource, not a string that merely looks like one.
export function normalizeUrl(u) {
  const s = String(u ?? "").trim();
  if (!s) return "";
  return s
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "")
    .toLowerCase();
}

// The provenance check. `toolLog` is the list of URLs the dispatch actually
// fetched. Passing `null` DISABLES the check and says so in `warnings` — it is
// never silently skipped, because a skipped provenance check is indistinguishable
// from a passing one in a report.
export function checkRefProvenance(trace, toolLog) {
  const errors = [];
  const warnings = [];
  if (toolLog == null) {
    warnings.push(
      "ref provenance NOT checked: no tool-result log supplied — citations in this trace are unverified",
    );
    return { errors, warnings };
  }
  const seen = new Set(toolLog.map(normalizeUrl).filter(Boolean));
  for (const c of trace?.claims ?? [])
    for (const r of c.refs ?? []) {
      const n = normalizeUrl(r.sourceUrl);
      if (n && !seen.has(n))
        errors.push(
          `${c.id}: cites "${r.sourceUrl}", which the dispatch's tool-result log never returned`,
        );
    }
  return { errors, warnings };
}

// Semantic rules, over an already-shape-valid trace.
export function validateTraceSemantics(trace) {
  const errors = [];
  const warnings = [];
  const blocking = [];
  const claims = trace?.claims ?? [];
  const byId = new Map();
  for (const c of claims) {
    if (byId.has(c.id)) errors.push(`duplicate claim id "${c.id}"`);
    byId.set(c.id, c);
    if (!Array.isArray(c.refs) || c.refs.length === 0)
      errors.push(`${c.id}: empty refs[] — a claim with no evidence is not in the trace`);
    if (c.unknown === true && !c.reason)
      errors.push(`${c.id}: unknown:true with no reason — "unknown with a reason" is the contract`);
    if (c.unknown === true && c.value !== undefined)
      errors.push(`${c.id}: carries both a value and unknown:true — one of them is a lie`);
    if (c.unknown !== true && c.value === undefined)
      errors.push(`${c.id}: no value and not marked unknown — a claim must assert or abstain`);
    if (c.riskClass === "uncertain")
      blocking.push(`${c.id}: riskClass "uncertain" blocks (plan v2 §10)`);
    if (c.loadBearing && c.confidence === "ambiguous" && c.unknown !== true)
      errors.push(`${c.id}: load-bearing and ambiguous, but still asserts a value`);
  }
  const seenActions = new Set();
  for (const a of trace?.actions ?? []) {
    if (seenActions.has(a.id)) errors.push(`duplicate action id "${a.id}"`);
    seenActions.add(a.id);
    if (a.evidence?.confidence === "ambiguous" && !a.evidence?.note)
      errors.push(
        `${a.id}: ambiguous attribution with no resolving note — two onsets in one window is never a pick`,
      );
    if (a.evidence?.labelledBy === "candidate")
      errors.push(`${a.id}: still a candidate — every action in a trace is human-confirmed`);
    for (const e of a.expect ?? []) {
      const c = byId.get(e.claimId);
      if (!c) {
        errors.push(`${a.id}: expects claim "${e.claimId}", which the trace does not define`);
        continue;
      }
      if (c.unknown === true)
        errors.push(`${a.id}: expects "${e.claimId}", which the trace marks unknown`);
      if (e.kind === "input-lockout" && e.bound !== "upper")
        errors.push(
          `${a.id}/${e.claimId}: input-lockout must be compared as an upper bound (§5.2 rule 3)`,
        );
      if (e.kind !== "duration") continue;
      const bind = regionBinding(c, e);
      // Missing information is an ERROR (mechanically fixable by re-measuring);
      // an inconsistent region BLOCKS (a human decides whether the region or the
      // claim's name is the wrong one — the comparator refuses it either way).
      if (bind.code === "subject-region-mismatch")
        blocking.push(`${a.id}/${e.claimId}: ${bind.detail}`);
      else if (!bind.ok) errors.push(`${a.id}/${e.claimId}: ${bind.detail}`);
      else if (bind.warning) warnings.push(`${a.id}/${e.claimId}: ${bind.warning}`);
      if (!(Number(e.captureFps ?? c.captureFps) > 0))
        errors.push(
          `${a.id}/${e.claimId}: no captureFps — every duration claim records the capture rate it was measured at. This is PROVENANCE, not an input: since the 0.5 s perceptual floor the tolerance no longer depends on the frame interval, but a reader still has to know how the number was obtained`,
        );
    }
  }
  for (const u of trace?.untestable ?? []) {
    const c = byId.get(u.claimId);
    if (!c) {
      warnings.push(`untestable entry for unknown claim "${u.claimId}"`);
      continue;
    }
    if (c.loadBearing)
      blocking.push(
        `${u.claimId} is LOAD-BEARING and untestable: ${u.reason} — this blocks the slice (§5.2 rule 4)`,
      );
    else warnings.push(`${u.claimId} untestable (carried, not load-bearing): ${u.reason}`);
  }
  if (trace?.limits?.capturePrecisionExceedsTolerance)
    warnings.push(
      `capture rate limits every duration in this trace: ${trace.limits.note ?? "one frame interval exceeds the tolerance"}`,
    );
  return { errors, warnings, blocking };
}

// The whole check: shape, then semantics, then provenance.
export function validateTrace(trace, schema, { toolLog = null } = {}) {
  const shape = schema ? validateNode(trace, schema, schema) : [];
  if (shape.length) return { ok: false, errors: shape, warnings: [], blocking: [] };
  const sem = validateTraceSemantics(trace);
  const prov = checkRefProvenance(trace, toolLog);
  const errors = [...sem.errors, ...prov.errors];
  return {
    ok: errors.length === 0 && sem.blocking.length === 0,
    errors,
    warnings: [...sem.warnings, ...prov.warnings],
    blocking: sem.blocking,
  };
}

export function validateTraceFile({
  tracePath,
  schemaPath = TRACE_SCHEMA,
  toolLog = null,
  fs = nodeFs,
} = {}) {
  if (!tracePath || !fs.existsSync(tracePath))
    return {
      ok: false,
      errors: [`no reference trace at ${tracePath}`],
      warnings: [],
      blocking: [],
    };
  let trace;
  let schema = null;
  try {
    trace = JSON.parse(fs.readFileSync(tracePath, "utf8"));
  } catch (e) {
    return { ok: false, errors: [`unreadable trace: ${e.message}`], warnings: [], blocking: [] };
  }
  if (fs.existsSync(schemaPath)) schema = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
  const res = validateTrace(trace, schema, { toolLog });
  if (!schema) res.warnings.push(`schema not found at ${schemaPath} — shape NOT validated`);
  if (trace?.schemaVersion !== SCHEMA_VERSION)
    res.warnings.push(
      `trace schemaVersion ${trace?.schemaVersion} != ${SCHEMA_VERSION} — re-author rather than guess`,
    );
  return { ...res, tracePath };
}

// CLI: node trace-validate.mjs --trace <json> [--tool-log <json array of urls>]
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const tracePath = flag("trace");
  if (!tracePath) {
    console.error(
      "usage: trace-validate.mjs --trace <reference-trace.json> [--tool-log <urls.json>]",
    );
    process.exit(1);
  }
  const logPath = flag("tool-log");
  const toolLog = logPath ? JSON.parse(nodeFs.readFileSync(logPath, "utf8")) : null;
  const res = validateTraceFile({ tracePath, toolLog });
  console.log(JSON.stringify(res, null, 2));
  process.exit(res.ok ? 0 : 1);
}
