// Replay records, coverage, and the blind judge pack / ingest. Pure (no browser, no I/O except crypto).
import crypto from "node:crypto";
import { mulberry32 } from "./plan.mjs";

export const RECORD_SCHEMA = 1;

/** Everything needed to re-pose a frame without re-sampling. */
export function makeRecord({
  shot,
  set,
  attempt,
  rejected,
  pose,
  probes,
  state,
  run,
  place,
  initialStateHash,
  image,
}) {
  return {
    schema: RECORD_SCHEMA,
    id: shot.id,
    set,
    seed: shot.seed,
    slot: shot.slot,
    stratum: shot.stratum,
    hour: shot.hour,
    camera: shot.camera,
    params: shot.params ?? null,
    attempt: attempt.i,
    candidate: attempt,
    rejected,
    pose,
    probes: probes ?? {},
    state: state ?? null,
    place: place ?? null,
    initialStateHash: initialStateHash ?? null,
    run,
    image,
  };
}

export const REQUIRED_RECORD_KEYS = [
  "schema",
  "id",
  "set",
  "seed",
  "stratum",
  "hour",
  "camera",
  "attempt",
  "candidate",
  "rejected",
  "pose",
  "place",
  "initialStateHash",
  "run",
  "image",
];

export function missingRecordKeys(rec) {
  const miss = REQUIRED_RECORD_KEYS.filter((k) => !(k in rec));
  for (const k of ["build", "configHash", "url", "adapter"])
    if (!rec.run || !(k in rec.run)) miss.push(`run.${k}`);
  return miss;
}

export function hashState(text) {
  return crypto
    .createHash("sha256")
    .update(String(text ?? ""))
    .digest("hex")
    .slice(0, 16);
}

/** Compare a replayed pose to the recorded one, numerically within tol. Returns list of differing paths. */
export function poseDiff(a, b, tol = 1e-3, prefix = "") {
  const out = [];
  if (typeof a === "number" && typeof b === "number") {
    if (Math.abs(a - b) > tol) out.push(`${prefix || "."}: ${a} != ${b}`);
    return out;
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)]))
      out.push(...poseDiff(a[k], b[k], tol, `${prefix}.${k}`));
    return out;
  }
  if (a !== b) out.push(`${prefix || "."}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
  return out;
}

const HOUR_BINS = [
  ["night", (h) => h < 5 || h >= 20],
  ["dawn", (h) => h >= 5 && h < 8],
  ["day", (h) => h >= 8 && h < 17],
  ["dusk", (h) => h >= 17 && h < 20],
];

/** Coverage per stratum and per set: planned, captured, shots with no valid candidate, rejected candidates by reason. */
export function buildCoverage({ planned, records, failures }) {
  const strata = {};
  const row = (id) =>
    (strata[id] ??= {
      planned: 0,
      captured: 0,
      noValidPose: 0,
      rejectedCandidates: 0,
      rejectReasons: {},
      attemptsUsed: [],
      hours: {},
    });
  for (const p of planned) row(p.stratum).planned++;
  for (const r of records) {
    const s = row(r.stratum);
    s.captured++;
    s.attemptsUsed.push(r.attempt + 1);
    for (const x of r.rejected ?? []) {
      s.rejectedCandidates++;
      s.rejectReasons[x.reason] = (s.rejectReasons[x.reason] ?? 0) + 1;
    }
    if (r.hour != null) {
      const bin = HOUR_BINS.find(([, f]) => f(r.hour))?.[0] ?? "?";
      s.hours[bin] = (s.hours[bin] ?? 0) + 1;
    }
  }
  for (const f of failures) {
    const s = row(f.stratum);
    s.noValidPose++;
    s.rejectedCandidates += f.rejected?.length ?? 0;
    for (const x of f.rejected ?? [])
      s.rejectReasons[x.reason] = (s.rejectReasons[x.reason] ?? 0) + 1;
  }
  for (const s of Object.values(strata)) {
    s.meanAttempt = s.attemptsUsed.length
      ? Math.round((s.attemptsUsed.reduce((a, b) => a + b, 0) / s.attemptsUsed.length) * 10) / 10
      : null;
    delete s.attemptsUsed;
  }
  const sets = {};
  for (const r of records) sets[r.set] = (sets[r.set] ?? 0) + 1;
  const uncovered = Object.entries(strata)
    .filter(([, s]) => s.captured === 0)
    .map(([id]) => id);
  return {
    strata,
    sets,
    uncovered,
    totals: { planned: planned.length, captured: records.length, failed: failures.length },
  };
}

export function coverageMarkdown(cov) {
  const L = [
    "# Coverage",
    "",
    `planned ${cov.totals.planned}, captured ${cov.totals.captured}, no valid pose ${cov.totals.failed}; sets: ${JSON.stringify(cov.sets)}`,
    "",
  ];
  L.push(
    "| stratum | planned | captured | no valid pose | rejected candidates | mean attempt | hours | top reject reasons |",
    "|---|---|---|---|---|---|---|---|",
  );
  for (const [id, s] of Object.entries(cov.strata)) {
    const reasons = Object.entries(s.rejectReasons)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([k, v]) => `${k} ${v}`)
      .join(", ");
    L.push(
      `| ${id} | ${s.planned} | ${s.captured} | ${s.noValidPose} | ${s.rejectedCandidates} | ${s.meanAttempt ?? "-"} | ${Object.entries(
        s.hours,
      )
        .map(([k, v]) => `${k} ${v}`)
        .join(", ")} | ${reasons} |`,
    );
  }
  if (cov.uncovered.length)
    L.push(
      "",
      `**Uncovered strata:** ${cov.uncovered.join(", ")}. A score over these frames says nothing about them.`,
    );
  return L.join("\n");
}

// ---------- blind judging ----------

/**
 * Build a blind pack. items: records (with image path) and optional calibration anchors {image, expected, label}.
 * Returns { entries:[{opaque, image, ref?}], key:{opaque -> {kind:'frame', id, set, seed, stratum} | {kind:'anchor', expected, label}} }.
 * The judge sees only opaque names, images and the rubric: no seed, stratum, set, hour or score history.
 */
export function makeBlindPack({ records, anchors = [], nonce, refFor = () => null }) {
  const salt = String(nonce ?? crypto.randomBytes(8).toString("hex"));
  const op = (s) => crypto.createHash("sha256").update(`${salt}:${s}`).digest("hex").slice(0, 10);
  const entries = [];
  const key = {};
  for (const r of records) {
    const o = op(`f:${r.id}`);
    entries.push({ opaque: o, image: r.image, ref: refFor(r) });
    key[o] = { kind: "frame", id: r.id, set: r.set, seed: r.seed, stratum: r.stratum };
  }
  anchors.forEach((a, i) => {
    const o = op(`a:${i}:${a.image}`);
    entries.push({ opaque: o, image: a.image, ref: a.ref ?? null });
    key[o] = { kind: "anchor", expected: a.expected, label: a.label ?? a.image };
  });
  const rand = mulberry32(Number.parseInt(op("order").slice(0, 8), 16));
  for (let i = entries.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [entries[i], entries[j]] = [entries[j], entries[i]];
  }
  return { salt, entries, key };
}

const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  if (!s.length) return null;
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/**
 * Unblind judge scores. scores: { opaque: { score: 0..10, notes } }. gate: { median, min, overfitGap, worstN, anchorTol }.
 * judge: { id, kind: 'subagent'|'external'|'self' }. A self-score is reported but never gates.
 */
export function ingestScores({ scores, key, gate = {}, judge = {}, flags = {} }) {
  const missing = Object.keys(key).filter((o) => !Number.isFinite(scores[o]?.score));
  const unknown = Object.keys(scores).filter((o) => !(o in key));
  const frames = [];
  const anchors = [];
  for (const [o, k] of Object.entries(key)) {
    const s = scores[o];
    if (!Number.isFinite(s?.score)) continue;
    if (k.kind === "anchor")
      anchors.push({ ...k, score: s.score, off: Math.abs(s.score - k.expected) });
    else frames.push({ ...k, score: s.score, notes: s.notes ?? "", flags: flags[k.id] ?? null });
  }
  const tol = gate.anchorTol ?? 1.5;
  const calibrated = anchors.length ? anchors.every((a) => a.off <= tol) : null;
  const bySet = {};
  for (const f of frames) {
    bySet[f.set] ??= [];
    bySet[f.set].push(f.score);
  }
  const sets = Object.fromEntries(
    Object.entries(bySet).map(([s, v]) => [
      s,
      {
        n: v.length,
        median: median(v),
        min: Math.min(...v),
        mean: Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 100) / 100,
        below: gate.min != null ? v.filter((x) => x < gate.min).length : null,
      },
    ]),
  );
  const worst = [...frames].sort((a, b) => a.score - b.score).slice(0, gate.worstN ?? 5);
  const verdictFor = (s) => {
    if (gate.median == null && gate.min == null) return "REPORT-ONLY (no project cutoffs set)";
    const okMed = gate.median == null || s.median >= gate.median;
    const okMin = gate.min == null || s.min >= gate.min;
    return okMed && okMin ? "PASS" : "FAIL";
  };
  const notes = [];
  if (judge.kind === "self")
    notes.push("self-scored: shown for information, never a gate result (use a blind judge)");
  if (calibrated === false)
    notes.push(`judge NOT calibrated: anchor scores off by more than ${tol}`);
  if (missing.length) notes.push(`${missing.length} item(s) unscored`);
  if (
    sets.fixed &&
    sets.heldout &&
    gate.overfitGap != null &&
    sets.fixed.median - sets.heldout.median > gate.overfitGap
  )
    notes.push(
      `overfitting signal: fixed-set median ${sets.fixed.median} exceeds held-out median ${sets.heldout.median} by more than ${gate.overfitGap}`,
    );
  const gating = judge.kind !== "self" && calibrated !== false && !missing.length;
  const verdicts = Object.fromEntries(
    Object.entries(sets).map(([s, v]) => [s, gating ? verdictFor(v) : "NOT A GATE RESULT"]),
  );
  return { judge, calibrated, anchors, sets, verdicts, worst, missing, unknown, notes, frames };
}
