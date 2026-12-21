// Pure gate evaluation over an attempt manifest and its result files.
// Rules: every attempt counts; INCOMPLETE/FAILED attempts keep the verdict from PASS; runs not on the
// tier GPU or shorter than minWindowMs are REJECTED (listed, not evidence); the worst valid attempt
// decides; cold and warm, rAF and presented timing are reported separately; missing data is labelled.
import { absent, unverifiable, verdict } from "../../verdict.mjs";
import { checkBudgets, vsyncCapped } from "./analyze.mjs";

const METRICS = [
  ["raf.p95", (s) => s.raf?.p95],
  ["raf.p99", (s) => s.raf?.p99],
  ["over50", (s) => s.over50],
  ["presented.p95", (s) => s.presented?.p95],
  ["presented.p99", (s) => s.presented?.p99],
  ["gpu.p95", (s) => s.gpu?.p95],
  ["gameCpu.p95", (s) => s.gameCpu?.p95],
  ["draws.max", (s) => s.draws?.max],
  ["tris.max", (s) => s.tris?.max],
];

/**
 * input: { attempts (readAttempts().attempts), results: Map|object id->result, tier, requiredViews[], phases[],
 *          thresholds {hitchMs,minWindowMs,requirePresented,requireGpuTimer}, budgetsFor(phase) }
 */
export function evaluateSession(input) {
  const {
    attempts,
    tier,
    requiredViews = [],
    phases = ["cold", "warm"],
    thresholds = {},
    budgetsFor = () => ({}),
  } = input;
  const results =
    input.results instanceof Map ? input.results : new Map(Object.entries(input.results ?? {}));
  const minWindowMs = thresholds.minWindowMs ?? 10_000;
  const pending = new Set();
  const rows = [];
  const failed = [];
  const notes = [];
  for (const a of attempts.filter((x) => !tier || !x.tier || x.tier === tier)) {
    const row = {
      id: a.id,
      view: a.view,
      phase: a.phase,
      status: a.status,
      startedAt: a.startedAt,
    };
    rows.push(row);
    if (a.status === "INCOMPLETE") {
      pending.add(`incomplete-attempt:${a.id}(${a.view}/${a.phase})`);
      continue;
    }
    if (a.status === "FAILED") {
      row.error = a.error;
      pending.add(`failed-attempt:${a.id}(${a.view}/${a.phase})`);
      continue;
    }
    if (a.status === "REJECTED") {
      row.reasons = a.reasons;
      continue;
    }
    const res = results.get(a.id);
    if (!res) {
      row.status = "INCOMPLETE";
      pending.add(`result-missing:${a.id}`);
      continue;
    }
    const reject = [];
    if (!res.adapterCheck?.ok)
      reject.push(...(res.adapterCheck?.reasons ?? ["adapter-not-checked"]));
    if (!(res.stats?.elapsedMs >= minWindowMs))
      reject.push(`window-too-short: ${res.stats?.elapsedMs ?? "?"} ms < ${minWindowMs} ms`);
    if (res.stats?.noGameFrames)
      reject.push(
        "no-game-frames: no draws and no game rAF callbacks in the window; the page was idle (set driveExpr for a test mode without its own loop)",
      );
    row.adapter = res.adapter?.renderer;
    if (reject.length) {
      row.status = "REJECTED";
      row.reasons = reject;
      continue;
    }
    row.status = "VALID";
    row.stats = res.stats;
    const b = checkBudgets(res.stats, budgetsFor(a.phase));
    row.budget = b;
    if (!b.pass) failed.push({ id: a.id, view: a.view, phase: a.phase, fail: b.fail });
    for (const u of b.unavailable) pending.add(`unavailable:${u}(${a.view}/${a.phase})`);
    for (const r of res.devicePending ?? []) pending.add(`device:${r}`);
    if (thresholds.requirePresented && !res.stats?.presented?.usable)
      pending.add(`presented-unavailable(${a.view}/${a.phase})`);
    if (thresholds.requireGpuTimer && res.stats?.gpu?.timing !== "ok")
      pending.add(`gpu-timer-${res.stats?.gpu?.timing}(${a.view}/${a.phase})`);
    if (res.stats?.vsyncTrap?.flag)
      notes.push({ view: a.view, phase: a.phase, id: a.id, ...res.stats.vsyncTrap });
  }
  const valid = rows.filter((r) => r.status === "VALID");
  // worst valid attempt per view x phase decides
  const worst = {};
  for (const r of valid) {
    const key = `${r.view}/${r.phase}`;
    worst[key] ??= { view: r.view, phase: r.phase, attempts: 0, hitches: [] };
    const w = worst[key];
    w.attempts++;
    for (const [m, get] of METRICS) {
      const v = get(r.stats);
      if (v != null && (w[m] == null || v > w[m])) w[m] = v;
    }
    w.refreshMs = r.stats.refreshMs;
    w.gpuTiming = w.gpuTiming && w.gpuTiming !== "ok" ? w.gpuTiming : r.stats.gpu?.timing;
    w.presentedUsable = (w.presentedUsable ?? true) && !!r.stats.presented?.usable;
    for (const h of r.stats.hitches ?? [])
      w.hitches.push({ attempt: r.id, atMs: h.atMs, ms: h.ms, cause: h.cause });
  }
  for (const v of requiredViews)
    for (const p of phases) if (!worst[`${v}/${p}`]) pending.add(`missing:${v}/${p}`);
  const warm = Object.values(worst).filter((w) => w.phase === "warm");
  const refresh = warm[0]?.refreshMs ?? null;
  if (
    vsyncCapped(
      warm.map((w) => w["raf.p95"]),
      refresh,
    )
  )
    notes.push({
      verdict: "vsync-capped",
      message: `every warm view's frame p95 sits on the refresh interval (${refresh} ms): this is the vsync cap, not headroom. Use GPU time and game CPU p95 to judge headroom.`,
    });
  let verdict;
  if (failed.length) verdict = "FAIL";
  else if (!valid.length) verdict = "INVALID";
  else if (pending.size) verdict = "PENDING";
  else verdict = "PASS";
  const split = (phase) => Object.values(worst).filter((w) => w.phase === phase);
  return {
    verdict,
    tier,
    counts: {
      attempts: rows.length,
      valid: valid.length,
      rejected: rows.filter((r) => r.status === "REJECTED").length,
      incomplete: rows.filter((r) => r.status === "INCOMPLETE").length,
      failed: rows.filter((r) => r.status === "FAILED").length,
    },
    pending: [...pending],
    failed,
    cold: split("cold"),
    warm: split("warm"),
    notes,
    attempts: rows.map(({ stats, ...r }) => r),
  };
}

export const EXIT = { PASS: 0, FAIL: 1, PENDING: 2, INVALID: 3 };

/** The harness verdict (verdict.mjs) for a gate; the exit codes are the same numbers as EXIT. */
export function gateVerdict(g) {
  const counts = { checked: g.counts.valid, of: g.counts.attempts, unit: "perf attempt(s)" };
  if (g.verdict === "PASS")
    return verdict({ status: "pass", ...counts, detail: `tier ${g.tier}, worst attempt decides` });
  if (g.verdict === "FAIL")
    return verdict({
      status: "fail",
      ...counts,
      reason: `${g.failed.length} view/phase window(s) over budget on tier ${g.tier}`,
    });
  if (g.verdict === "PENDING")
    return unverifiable(
      `PENDING, not PASS: ${g.pending.join(", ") || "incomplete evidence"}`,
      counts,
    );
  return absent(`INVALID: no valid real-GPU attempt on tier ${g.tier} (adapter, window or config)`);
}

export function formatGate(g) {
  const L = [];
  L.push(`verdict: ${g.verdict}  tier: ${g.tier}  attempts: ${JSON.stringify(g.counts)}`);
  const table = (name, rows) => {
    if (!rows.length) return;
    L.push(`-- ${name} (worst valid attempt per view) --`);
    L.push(
      "view | rAF p95/p99 | >50ms | presented p95/p99 | GPU p95 (timing) | game CPU p95 | draws | tris",
    );
    for (const w of rows)
      L.push(
        `${w.view} | ${w["raf.p95"]}/${w["raf.p99"]} | ${w.over50} | ${w.presentedUsable ? `${w["presented.p95"]}/${w["presented.p99"]}` : "unavailable"} | ${w["gpu.p95"] ?? "n/a"} (${w.gpuTiming}) | ${w["gameCpu.p95"]} | ${w["draws.max"]} | ${w["tris.max"]}`,
      );
  };
  table("COLD", g.cold);
  table("WARM", g.warm);
  for (const f of g.failed)
    L.push(
      `FAIL ${f.view}/${f.phase} ${f.id}: ${f.fail.map((x) => `${x.metric} ${x.value} > ${x.limit}`).join(", ")}`,
    );
  for (const p of g.pending) L.push(`pending: ${p}`);
  for (const a of g.attempts.filter((x) => x.status === "REJECTED"))
    L.push(`REJECTED ${a.view}/${a.phase} ${a.id}: ${(a.reasons ?? []).join("; ")}`);
  for (const n of g.notes)
    L.push(`NOTE ${n.view ?? ""}${n.phase ? `/${n.phase}` : ""}: ${n.message}`);
  return L.join("\n");
}
