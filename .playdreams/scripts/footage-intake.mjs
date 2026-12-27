#!/usr/bin/env node
// footage-intake — THE intake state machine for reference footage (plan v2 I1). It is the ONLY
// thing that may issue permission to proceed, and every operational entry point in this lane goes
// through it.
//
// WHY IT EXISTS (adversarial review 2026-08-03, finding #6). footage-refusals.mjs held the whole
// safety property of I1 — registration refusal, output-quality refusal, mixed-footage/user-selection
// refusal — as pure predicates that only the tests ever called. A caller could take
// footage-camera.mjs' classifications and act on them without ever consulting a refusal. The tests
// proved the predicate's ANSWER; nothing proved every path had to ask. So the predicates stayed, and
// this module became the boundary: progression is a STAGE, permission is a TOKEN, and the functions
// that do plate-class work or emit anything downstream refuse without one.
//
// WHAT THE TOKEN IS AND IS NOT. It is a digest over the analysis file's actual bytes, the user's
// selected span ids and the classifications the state records. So a state file that drifted from the
// analysis on disk, a selection edited after the fact, or a stage stamped by hand without going
// through the gate is REJECTED. It is NOT keyed and there is no secret: anyone who can write the
// state file can also run sha256, so this is TAMPER-EVIDENCE AGAINST ACCIDENT, STALENESS AND SKIPPED
// STEPS — not adversarial authorization. Do not describe it as a capability that cannot be forged.
//
// CLI:
//   node footage-intake.mjs begin      --analysis <footage-analysis.json>
//   node footage-intake.mjs classify   --classifications <json>
//   node footage-intake.mjs validate   --select span-02,span-05
//   node footage-intake.mjs register   --spans span-05
//   node footage-intake.mjs approve    --metrics <json>
//   node footage-intake.mjs plate-op   --span span-02 --operation background-plate
//   node footage-intake.mjs downstream
import "./lib/script-run.mjs";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  plateOperationDecision,
  requiresRegistration,
  spanQualityGate,
  spanSetDecision,
} from "./footage-refusals.mjs";
import { selectSpans } from "./footage-spans.mjs";
import { REFERENCE_DIR } from "./paths.mjs";

export const INTAKE_STATE = `${REFERENCE_DIR}/intake-state.json`;
export const TOKEN_VERSION = "pd-intake-v1";
// Progression is linear and every step is earned. A stage cannot be reached by writing its name.
export const STAGES = [
  "analysed",
  "classified",
  "spans-validated",
  "registered",
  "quality-approved",
];
const rank = (s) => STAGES.indexOf(s);

// A refusal is a THROW, not a return code a caller can forget to read.
export class IntakeRefusal extends Error {
  constructor(refusal, reason) {
    super(`${refusal}: ${reason}`);
    this.name = "IntakeRefusal";
    this.refusal = refusal;
    this.reason = reason;
  }
}

const sha = (s) => createHash("sha256").update(String(s), "utf8").digest("hex");
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));

// The digest of the analysis file's ACTUAL BYTES. Re-taken on every gated call, so editing the
// analysis after the user validated it invalidates every token derived from it.
export function analysisDigest(analysisPath) {
  if (!existsSync(analysisPath))
    throw new IntakeRefusal("analysis-missing", `no analysis file at ${analysisPath}`);
  return createHash("sha256").update(readFileSync(analysisPath)).digest("hex");
}

// ── THE CORPUS, not one file ─────────────────────────────────────────────────
//
// The token used to be a hash over ONE analysis file, so it could not attest a multi-clip corpus.
// Measured on a real run: four analysis files existed and the recorded intake state hashed exactly
// one of them, so editing or swapping any of the other three left the `quality-approved` token
// verifying clean — the failure mode the token exists to make impossible.
//
// `state.analyses` is the corpus: `[{ clipId, path, sha }]`. It is OPTIONAL, and its absence is
// what keeps every already-stamped single-analysis state valid: `corpusLine()` returns "" for a
// legacy state, so `computeToken` hashes the identical string it always did. Nothing already in a
// project is invalidated to gain the multi-clip property.
export function corpusEntries(state) {
  return (state?.analyses ?? []).map((a) => ({
    clipId: a?.clipId ?? null,
    path: a?.path ?? null,
    sha: a?.sha ?? null,
  }));
}

function corpusLine(state) {
  const list = corpusEntries(state);
  if (!list.length) return "";
  return list
    .map((a) => `${a.clipId ?? "?"}:${a.path ?? "?"}:${a.sha ?? "?"}`)
    .sort()
    .join("|");
}

/** Every analysis file this intake stands on, deduped, primary first. */
export function corpusPaths(state) {
  const out = [];
  if (state?.analysisPath) out.push(state.analysisPath);
  for (const a of corpusEntries(state)) if (a.path && !out.includes(a.path)) out.push(a.path);
  return out;
}

/**
 * The candidate spans of the WHOLE corpus, each tagged with the clip it came from.
 *
 * A colliding id is a REFUSAL rather than a last-writer-wins merge: one id naming a different
 * window in two analysis files means silently picking one of them is how a validated selection
 * ends up pointing at footage nobody looked at.
 */
export function corpusSpans(state) {
  const byId = new Map();
  const out = [];
  for (const p of corpusPaths(state)) {
    const doc = readJson(p);
    const clipId = doc?.clipId ?? corpusEntries(state).find((a) => a.path === p)?.clipId ?? null;
    for (const s of doc?.spans ?? []) {
      if (!s?.id) continue;
      const prior = byId.get(s.id);
      if (prior && prior.path !== p)
        throw new IntakeRefusal(
          "span-id-collision",
          `span id "${s.id}" appears in both ${prior.path} and ${p} — candidate ids restart at span-01 for every clip, so the same token names two different windows. Re-cut the analyses with "footage-spans.mjs --clip-id <id>" before validating a corpus.`,
        );
      byId.set(s.id, { path: p });
      out.push(clipId ? { ...s, clipId } : s);
    }
  }
  return out;
}

// The token a stage issues. Derived from what the gate actually decided — never from the stage name.
export function computeToken(state, stage) {
  const cls = Object.entries(state.classifications ?? {})
    .map(([id, c]) => `${id}:${c?.regime ?? "unknown"}:${c?.shakeOnly ? 1 : 0}`)
    .sort()
    .join("|");
  const selected = [...(state.selected ?? [])].sort().join(",");
  const registered = [...(state.registered ?? [])].sort().join(",");
  const dropped = [...(state.droppedByQuality ?? [])].sort().join(",");
  const parts = [TOKEN_VERSION, stage, state.analysisSha, selected, registered, cls, dropped];
  const corpus = corpusLine(state);
  if (corpus) parts.push(corpus); // legacy single-analysis states hash exactly as before
  return sha(parts.join("\n"));
}

export function loadState(statePath = INTAKE_STATE) {
  if (!existsSync(statePath))
    throw new IntakeRefusal(
      "no-intake-state",
      `intake has not started (${statePath} does not exist)`,
    );
  return readJson(statePath);
}

export function saveState(state, statePath = INTAKE_STATE) {
  mkdirSync(path.dirname(statePath), { recursive: true });
  writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`);
  return state;
}

// ── THE GATE every downstream stage must pass ────────────────────────────────

// Throws unless the state on disk earned `stage` — the analysis still hashes to what was validated,
// the recorded stage has reached it, and the stage's token matches what the recorded decisions
// re-derive. Returns the validated span objects, read from the ANALYSIS, never from the state.
export function requireValidatedSpans(
  stateOrPath = INTAKE_STATE,
  { stage = "spans-validated" } = {},
) {
  const state = typeof stateOrPath === "string" ? loadState(stateOrPath) : stateOrPath;
  if (rank(stage) < 0) throw new IntakeRefusal("unknown-stage", `no such intake stage "${stage}"`);
  if (rank(state.stage) < rank(stage))
    throw new IntakeRefusal(
      "stage-not-reached",
      `intake is at "${state.stage}" and this needs "${stage}" — the step in between is the refusal, not a formality`,
    );
  const onDisk = analysisDigest(state.analysisPath);
  if (onDisk !== state.analysisSha)
    throw new IntakeRefusal(
      "analysis-changed",
      `${state.analysisPath} no longer hashes to what the user validated (${state.analysisSha.slice(0, 12)} != ${onDisk.slice(0, 12)}) — re-run intake`,
    );
  // EVERY analysis in the corpus is re-hashed, not just the first. A token that attests one file of
  // seven is a token that says nothing about six of them.
  for (const a of corpusEntries(state)) {
    if (!a.path) continue;
    const now = analysisDigest(a.path);
    if (now !== a.sha)
      throw new IntakeRefusal(
        "analysis-changed",
        `${a.path}${a.clipId ? ` (${a.clipId})` : ""} no longer hashes to what the user validated (${String(a.sha).slice(0, 12)} != ${now.slice(0, 12)}) — one clip of the corpus changed, and a corpus is only as validated as its least-checked member`,
      );
  }
  const token = state.tokens?.[stage];
  if (!token)
    throw new IntakeRefusal(
      "no-token",
      `the state carries no "${stage}" token — that stage never ran`,
    );
  if (token !== computeToken(state, stage))
    throw new IntakeRefusal(
      "token-mismatch",
      `the "${stage}" token does not match the selection and classifications recorded beside it — the state was edited, not earned`,
    );
  const spans = corpusSpans(state);
  const selected = spans.filter((s) => (state.selected ?? []).includes(s.id));
  if (!selected.length)
    throw new IntakeRefusal("empty-span-set", "no validated span survives in the analysis on disk");
  return { ok: true, stage, token, state, spans: selected };
}

// ── the stages ───────────────────────────────────────────────────────────────

/**
 * Start an intake over ONE analysis (legacy) or a CORPUS of them.
 *
 *   beginIntake({ analysisPath })                        // unchanged, single clip
 *   beginIntake({ analyses: [{ clipId, path }, ...] })   // the multi-clip corpus
 *
 * `analysisPath`/`analysisSha` keep pointing at the FIRST analysis so every existing reader — and
 * the legacy token derivation — keeps working; `analyses` carries the rest.
 */
export function beginIntake({ analysisPath, analyses, statePath = INTAKE_STATE } = {}) {
  const list = (Array.isArray(analyses) ? analyses : [])
    .map((a) => (typeof a === "string" ? { path: a } : a))
    .filter((a) => a?.path);
  if (!list.length && analysisPath) list.push({ path: analysisPath });
  if (!list.length)
    throw new IntakeRefusal(
      "no-analysis",
      "beginIntake needs --analysis <file> or a corpus of them",
    );
  const corpus = list.map((a) => {
    const resolvedPath = path.resolve(a.path);
    const digest = analysisDigest(resolvedPath);
    const doc = readJson(resolvedPath);
    if (!(doc.spans ?? []).length)
      throw new IntakeRefusal("no-spans", `${resolvedPath} carries no candidate spans to validate`);
    return { clipId: a.clipId ?? doc.clipId ?? null, path: resolvedPath, sha: digest };
  });
  const resolved = corpus[0].path;
  const analysisSha = corpus[0].sha;
  // Fire the collision refusal HERE, at the cheapest possible moment, rather than at the first
  // downstream citation: a corpus whose ids collide cannot produce an unambiguous selection at all.
  if (corpus.length > 1) corpusSpans({ analysisPath: resolved, analyses: corpus });
  return saveState(
    {
      schemaVersion: 1,
      analysisPath: resolved,
      analysisSha,
      // Only written for a real corpus — a single-analysis state stays byte-identical to what this
      // function always produced, so its token derivation is unchanged.
      ...(corpus.length > 1 ? { analyses: corpus } : {}),
      stage: "analysed",
      classifications: {},
      selected: [],
      registered: [],
      droppedByQuality: [],
      quality: {},
      tokens: {},
      history: [
        {
          at: new Date().toISOString(),
          event: "analysed",
          detail: corpus.map((c) => c.path).join(", "),
        },
      ],
    },
    statePath,
  );
}

export function recordClassifications({ classifications, statePath = INTAKE_STATE } = {}) {
  const state = loadState(statePath);
  const spans = corpusSpans(state);
  for (const id of Object.keys(classifications ?? {}))
    if (!spans.some((s) => s.id === id))
      throw new IntakeRefusal("unknown-span", `"${id}" is not a span this clip produced`);
  state.classifications = classifications ?? {};
  state.stage = "classified";
  state.tokens = {}; // a re-classification invalidates every permission derived from the old one
  state.history.push({
    at: new Date().toISOString(),
    event: "classified",
    detail: Object.keys(state.classifications).join(","),
  });
  return saveState(state, statePath);
}

// The USER-VALIDATION gate. Both refusals run here and neither is optional: selectSpans refuses an
// unknown or empty selection, spanSetDecision refuses mixed/ambiguous footage without one.
export function validateSpanSelection({ selectedIds, statePath = INTAKE_STATE } = {}) {
  const state = loadState(statePath);
  if (rank(state.stage) < rank("classified"))
    throw new IntakeRefusal(
      "not-classified",
      "classify the spans before asking the user to validate them",
    );
  const spans = corpusSpans(state);
  // Clip level first — "may we act on this clip at all" — then id level. Both refusals are
  // load-bearing: the first rejects mixed/ambiguous footage with no user selection behind it, the
  // second rejects a selection naming a span this clip never produced.
  const decision = spanSetDecision({ spans, classifications: state.classifications, selectedIds });
  if (!decision.ok) throw new IntakeRefusal(decision.refusal, decision.reason);
  const picked = selectSpans(spans, selectedIds);
  if (!picked.ok) throw new IntakeRefusal("span-selection-refused", picked.errors.join("; "));
  state.selected = picked.selected.map((s) => s.id);
  state.stage = "spans-validated";
  state.tokens = {};
  state.tokens["spans-validated"] = computeToken(state, "spans-validated");
  state.history.push({
    at: new Date().toISOString(),
    event: "spans-validated",
    detail: state.selected.join(","),
  });
  return saveState(state, statePath);
}

export function markRegistered({ spanIds, statePath = INTAKE_STATE } = {}) {
  const state = loadState(statePath);
  requireValidatedSpans(state, { stage: "spans-validated" });
  for (const id of spanIds ?? [])
    if (!state.selected.includes(id))
      throw new IntakeRefusal("unvalidated-span", `"${id}" is not in the user-validated span set`);
  state.registered = [...new Set([...(state.registered ?? []), ...(spanIds ?? [])])];
  if (rank(state.stage) < rank("registered")) state.stage = "registered";
  // Registration feeds the token, so a hand-edited `registered` list invalidates the permission
  // rather than quietly satisfying the plate-class refusal.
  state.tokens["spans-validated"] = computeToken(state, "spans-validated");
  state.history.push({
    at: new Date().toISOString(),
    event: "registered",
    detail: state.registered.join(","),
  });
  return saveState(state, statePath);
}

// Post-registration output quality. A span whose metrics fail — or were never measured — is DROPPED
// with its reason; if nothing survives, there is no approval to issue.
export function approveQuality({ metricsBySpan, statePath = INTAKE_STATE } = {}) {
  const state = loadState(statePath);
  requireValidatedSpans(state, { stage: "spans-validated" });
  const kept = [];
  const dropped = [];
  for (const id of state.selected) {
    const cls = state.classifications?.[id];
    if (requiresRegistration(cls) && !(state.registered ?? []).includes(id))
      throw new IntakeRefusal(
        "registration-missing",
        `${id} is ${cls?.regime ?? "unclassified"}${cls?.shakeOnly ? " (shake-only)" : ""} and registration has not run — quality cannot be approved over an unregistered span`,
      );
    const gate = spanQualityGate(metricsBySpan?.[id] ?? {});
    state.quality[id] = { ok: gate.ok, reasons: gate.reasons };
    (gate.ok ? kept : dropped).push(id);
  }
  if (!kept.length)
    throw new IntakeRefusal(
      "all-spans-dropped",
      `every validated span failed the output-quality gate: ${dropped.map((id) => `${id} (${state.quality[id].reasons.join("; ")})`).join(" | ")}`,
    );
  state.droppedByQuality = dropped;
  state.selected = kept;
  state.stage = "quality-approved";
  state.tokens["spans-validated"] = computeToken(state, "spans-validated");
  state.tokens["quality-approved"] = computeToken(state, "quality-approved");
  state.history.push({
    at: new Date().toISOString(),
    event: "quality-approved",
    detail: `kept ${kept.join(",")} dropped ${dropped.join(",") || "none"}`,
  });
  return saveState(state, statePath);
}

// ── the operational entry points (they consume the token, never raw classifications) ──

// Every plate-class operation — background plate, temporal median, palette extraction, mask
// stability — enters here. The registration refusal is asked on the state's own classification.
export function plateOperation({
  spanId,
  operation = "plate-class work",
  stateOrPath = INTAKE_STATE,
} = {}) {
  const { state } = requireValidatedSpans(stateOrPath, { stage: "spans-validated" });
  if (!state.selected.includes(spanId))
    throw new IntakeRefusal(
      "unvalidated-span",
      `${operation} refused: "${spanId}" is not in the user-validated span set`,
    );
  const decision = plateOperationDecision(state.classifications?.[spanId], {
    registered: (state.registered ?? []).includes(spanId),
  });
  if (!decision.allowed)
    throw new IntakeRefusal("plate-operation-refused", `${operation}: ${decision.reason}`);
  return { ok: true, spanId, operation, reason: decision.reason };
}

// The handoff to trace/design stages. It needs the POST-QUALITY token: a span set the user picked is
// not yet a span set anything may be built from.
export function downstreamSpanSet(stateOrPath = INTAKE_STATE) {
  const { state, spans, token } = requireValidatedSpans(stateOrPath, { stage: "quality-approved" });
  return {
    ok: true,
    token,
    analysisPath: state.analysisPath,
    analysisSha: state.analysisSha,
    spans: spans.map((s) => ({ ...s, classification: state.classifications?.[s.id] ?? null })),
    droppedByQuality: state.droppedByQuality ?? [],
  };
}

// ── CLI ──────────────────────────────────────────────────────────────────────
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const list = (n) =>
    flag(n)
      ? flag(n)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
  const statePath = flag("state") ?? INTAKE_STATE;
  try {
    const out = {
      // `--corpus clip-01=<file>,clip-02=<file>` is the multi-clip form; `--analysis <file>` is the
      // single-clip one and behaves exactly as it always did.
      begin: () =>
        beginIntake({
          analysisPath: flag("analysis"),
          analyses: list("corpus").map((item) => {
            const at = item.indexOf("=");
            return at < 0
              ? { path: item }
              : { clipId: item.slice(0, at).trim(), path: item.slice(at + 1).trim() };
          }),
          statePath,
        }),
      classify: () =>
        recordClassifications({ classifications: readJson(flag("classifications")), statePath }),
      validate: () => validateSpanSelection({ selectedIds: list("select"), statePath }),
      register: () => markRegistered({ spanIds: list("spans"), statePath }),
      approve: () => approveQuality({ metricsBySpan: readJson(flag("metrics")), statePath }),
      "plate-op": () =>
        plateOperation({
          spanId: flag("span"),
          operation: flag("operation"),
          stateOrPath: statePath,
        }),
      downstream: () => downstreamSpanSet(statePath),
    }[cmd];
    if (!out) {
      console.error(
        `[X] unknown command "${cmd ?? ""}" — begin|classify|validate|register|approve|plate-op|downstream`,
      );
      process.exit(2);
    }
    console.log(JSON.stringify(out(), null, 2));
    process.exit(0);
  } catch (e) {
    if (e instanceof IntakeRefusal) console.error(`[X] intake REFUSED (${e.refusal}): ${e.reason}`);
    else console.error(`[X] ${e?.stack ?? e}`);
    process.exit(1);
  }
}
