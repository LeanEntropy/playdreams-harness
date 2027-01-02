import "./lib/script-run.mjs";
import { pathToFileURL } from "node:url";
import { attemptSummary, foldAttempts } from "./lib/attempts.mjs";

/**
 * Groups rows by model×taskType and computes pass/fail/partial counts + passRate.
 * @param {Array<{model:string, taskType:string, outcome:string}>} rows
 * @returns {Record<string, {total:number, pass:number, fail:number, partial:number, passRate:number}>}
 */
export function matrix(rows) {
  const out = {};
  for (const r of rows) {
    const k = `${r.model}|${r.taskType}`;
    out[k] ??= { total: 0, pass: 0, fail: 0, partial: 0, passRate: 0 };
    out[k].total++;
    out[k][r.outcome] = (out[k][r.outcome] ?? 0) + 1;
    out[k].passRate = out[k].pass / out[k].total;
  }
  return out;
}

/**
 * Renders a plain-text aligned table from matrix(rows).
 * @param {Array<{model:string, taskType:string, outcome:string}>} rows
 * @returns {string}
 */
export function renderTable(rows) {
  const m = matrix(rows);
  const entries = Object.entries(m);
  if (entries.length === 0) return "no model-run records yet";

  const cols = ["model", "taskType", "total", "pass", "passRate"];
  const data = entries.map(([key, v]) => {
    const [model, taskType] = key.split("|");
    return {
      model,
      taskType,
      total: String(v.total),
      pass: String(v.pass),
      passRate: v.passRate.toFixed(2),
    };
  });

  // Compute column widths
  const widths = cols.map((col) => Math.max(col.length, ...data.map((row) => row[col].length)));

  const pad = (s, w) => s.padEnd(w);
  const header = cols.map((c, i) => pad(c, widths[i])).join("  ");
  const separator = widths.map((w) => "-".repeat(w)).join("  ");
  const bodyLines = data.map((row) => cols.map((c, i) => pad(row[c], widths[i])).join("  "));

  return [header, separator, ...bodyLines].join("\n");
}

/**
 * Aggregates Stage-A telemetry by `stage`: total estimated cost + average rework.
 * Rows without a `stage` group under "(unstaged)". Missing cost/rework count as 0.
 * @returns {Record<string,{costUsd:number,count:number,avgRework:number}>}
 */
export function costByStage(rows) {
  const out = {};
  for (const r of rows) {
    const k = r.stage ?? "(unstaged)";
    out[k] ??= { costUsd: 0, count: 0, _rework: 0 };
    out[k].costUsd += Number(r.estimatedCostUsd) || 0;
    out[k].count++;
    out[k]._rework += Number(r.reworkCount) || 0;
  }
  for (const v of Object.values(out)) {
    v.avgRework = v.count ? v._rework / v.count : 0;
    delete v._rework;
  }
  return out;
}

export function renderCostTable(rows) {
  const c = costByStage(rows);
  const keys = Object.keys(c);
  if (keys.length === 0) return "no model-run records yet";
  const lines = [
    "stage              cost(USD)  runs  avgRework",
    "-----              ---------  ----  ---------",
  ];
  for (const k of keys.sort()) {
    const v = c[k];
    lines.push(
      `${k.padEnd(18)} ${v.costUsd.toFixed(4).padStart(9)}  ${String(v.count).padStart(4)}  ${v.avgRework.toFixed(2).padStart(9)}`,
    );
  }
  const total = Object.values(c).reduce((a, v) => a + v.costUsd, 0);
  lines.push(`${"TOTAL".padEnd(18)} ${total.toFixed(4).padStart(9)}`);
  return lines.join("\n");
}

/**
 * B8 routing-feedback slice: per model×taskType, how many dispatches returned
 * BLOCKED or were escalated to a higher tier. A high rate on a sonnet task type
 * is the data signal to review its TIERS assignment in model-router.mjs
 * (report only — never changes routing).
 * @returns {Record<string,{total:number,blocked:number,escalated:number,rate:number}>}
 */
export function escalationSlice(rows) {
  const out = {};
  for (const r of rows) {
    const k = `${r.model}|${r.taskType}`;
    out[k] ??= { total: 0, blocked: 0, escalated: 0, rate: 0 };
    out[k].total++;
    if (r.blocked) out[k].blocked++;
    if (r.escalated) out[k].escalated++;
    out[k].rate = (out[k].blocked + out[k].escalated) / out[k].total;
  }
  return out;
}

export function renderEscalationTable(rows) {
  const s = escalationSlice(rows);
  const keys = Object.keys(s);
  if (keys.length === 0) return "no model-run records yet";
  const lines = [
    "model    taskType            total  blocked  escalated  rate",
    "-----    --------            -----  -------  ---------  ----",
  ];
  for (const k of keys.sort()) {
    const [model, taskType] = k.split("|");
    const v = s[k];
    lines.push(
      `${model.padEnd(8)} ${(taskType || "(none)").padEnd(18)} ${String(v.total).padStart(6)}  ${String(v.blocked).padStart(7)}  ${String(v.escalated).padStart(9)}  ${v.rate.toFixed(2)}`,
    );
  }
  return lines.join("\n");
}

/**
 * The rows inside `--since-version X` (inclusive) / `--until-version X` (exclusive), read off
 * argv. Rows written before version stamping shipped carry no harnessVersion and count as older
 * than every version (lib/row-stamp.mjs inVersionRange).
 */
export function versionWindow(argv = []) {
  const val = (f) => {
    const i = argv.indexOf(f);
    return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : undefined;
  };
  return { since: val("--since-version"), until: val("--until-version") };
}

// Phase 2.3: the start and claim rows of an attempt are bookkeeping, not outcomes — the quality
// matrix and the escalation slice read the end rows, the verdicts and hand-logged rows only.
export const outcomeRows = (rows) => rows.filter((r) => r.phase !== "start" && r.phase !== "stop");

/**
 * The attempt view (lib/attempts.mjs): one line per status (verified-pass, verified-fail,
 * unverified, cancelled, timeout, error, no-result, launched, missing), the verified completions,
 * how many claimed done without a verdict, and the cost per verified outcome.
 */
export function renderAttempts(rows) {
  const attempts = foldAttempts(rows);
  if (!attempts.length) return "no attempt records yet";
  const s = attemptSummary(attempts);
  const lines = ["status           attempts", "------           --------"];
  for (const [k, n] of Object.entries(s.byStatus).sort())
    lines.push(`${k.padEnd(16)} ${String(n).padStart(8)}`);
  const usd = (v) => (v === null ? "n/a (no verified outcome)" : `$${v.toFixed(4)}`);
  lines.push(
    "",
    `verified completions: ${s.verifiedCompletions} of ${s.attempts} attempts`,
    `claimed done, not verified: ${s.claimedDoneUnverified}`,
    `cost: $${s.costUsd.toFixed(4)} total, ${usd(s.costPerVerifiedUsd)} per verified outcome`,
    `tokens per verified outcome: ${s.tokensPerVerified === null ? "n/a" : Math.round(s.tokensPerVerified)}`,
  );
  return lines.join("\n");
}

/**
 * Phase 2.4: skill invocations from the telemetry log's `tool-run` rows with via "skill" — the
 * Skill tool (loadedBy absent) and a SKILL.md loaded by file (loadedBy "file", e.g. a GDS
 * workflow). `{ <name>: { total, tool, file, fail } }`, plugin-namespaced names kept as written.
 */
export function skillCounts(events) {
  const out = {};
  for (const e of events) {
    if (e?.kind !== "tool-run" || e.via !== "skill" || !e.name) continue;
    out[e.name] ??= { total: 0, tool: 0, file: 0, fail: 0 };
    const c = out[e.name];
    c.total++;
    if (e.loadedBy === "file") c.file++;
    else c.tool++;
    if (e.outcome === "fail") c.fail++;
  }
  return out;
}

export function renderSkills(events) {
  const c = Object.entries(skillCounts(events)).sort((a, b) => b[1].total - a[1].total);
  if (!c.length) return "no skill runs recorded yet";
  const w = Math.max(5, ...c.map(([n]) => n.length));
  const lines = [
    `${"skill".padEnd(w)}  total  tool  file  fail`,
    `${"-----".padEnd(w)}  -----  ----  ----  ----`,
  ];
  for (const [n, v] of c)
    lines.push(
      `${n.padEnd(w)}  ${String(v.total).padStart(5)}  ${String(v.tool).padStart(4)}  ${String(v.file).padStart(4)}  ${String(v.fail).padStart(4)}`,
    );
  return lines.join("\n");
}

/**
 * Plan 6.7: read the inputs of lib/jen-tool-report.mjs from project `root` — its model runs and
 * telemetry, Jen's resolved grant, the skill tree, and Jen's role revisions (the live projected
 * marker plus any recorded on her deliverables). Every read is fail-soft: a missing file is empty.
 */
export async function loadJenInputs(root, win = {}) {
  const { existsSync, readdirSync, readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { readRuns } = await import("./run-log.mjs");
  const { readEvents } = await import("./telemetry.mjs");
  const { RUN_LOG, TELEMETRY_LOG } = await import("./paths.mjs");
  const { inVersionRange, roleRevOf } = await import("./lib/row-stamp.mjs");
  const { readToolInputs, resolveTools } = await import("./lib/persona-tools.mjs");
  const { DELIVERABLES_FILE } = await import("./lib/persona-rev.mjs");
  const inWin = (r) => inVersionRange(r, win);
  let tools = [];
  try {
    tools = resolveTools({ id: "jen", inputs: readToolInputs({ root }) });
  } catch {}
  const skillsDir = join(root, ".playdreams", "skills");
  const skills = existsSync(skillsDir)
    ? readdirSync(skillsDir).filter((d) => existsSync(join(skillsDir, d, "SKILL.md")))
    : [];
  const revs = new Set([roleRevOf("jen", { root })].filter((r) => /^[0-9a-f]{12}$/.test(r)));
  try {
    const doc = JSON.parse(readFileSync(join(root, DELIVERABLES_FILE), "utf8"));
    for (const e of doc.entries ?? []) if (e?.role === "jen" && e.revs?.role) revs.add(e.revs.role);
  } catch {}
  return {
    runs: readRuns(join(root, RUN_LOG)).filter(inWin),
    events: readEvents(join(root, TELEMETRY_LOG)).filter(inWin),
    tools,
    skills,
    jenRevs: revs,
  };
}

// CLI: `node .playdreams/scripts/model-report.mjs --report` | `--cost` | `--escalations` | `--attempts`
//      | `--skills` | `--jen [--root <project>]`   [--since-version X.Y.Z] [--until-version X.Y.Z]
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href && process.argv.includes("--jen")) {
  const { HARNESS_ROOT } = await import("./paths.mjs");
  const { jenToolReport, renderJenReport } = await import("./lib/jen-tool-report.mjs");
  const { resolve } = await import("node:path");
  const i = process.argv.indexOf("--root");
  const root = i >= 0 && process.argv[i + 1] ? resolve(process.argv[i + 1]) : HARNESS_ROOT;
  const report = jenToolReport(await loadJenInputs(root, versionWindow(process.argv)));
  console.log(
    process.argv.includes("--json") ? JSON.stringify(report, null, 2) : renderJenReport(report),
  );
} else if (
  entry &&
  import.meta.url === pathToFileURL(entry).href &&
  process.argv.includes("--skills")
) {
  const { readEvents, TELEMETRY_LOG } = await import("./telemetry.mjs");
  const { HARNESS_ROOT } = await import("./paths.mjs");
  const { inVersionRange } = await import("./lib/row-stamp.mjs");
  const { join } = await import("node:path");
  const win = versionWindow(process.argv);
  console.log(
    renderSkills(
      readEvents(join(HARNESS_ROOT, TELEMETRY_LOG)).filter((e) => inVersionRange(e, win)),
    ),
  );
} else if (entry && import.meta.url === pathToFileURL(entry).href) {
  const wants = ["--report", "--cost", "--escalations", "--attempts"].some((f) =>
    process.argv.includes(f),
  );
  if (wants) {
    const { readRuns } = await import("./run-log.mjs");
    const { inVersionRange } = await import("./lib/row-stamp.mjs");
    const win = versionWindow(process.argv);
    const rows = readRuns().filter((r) => inVersionRange(r, win));
    if (rows.length === 0) {
      console.log("no model-run records yet");
    } else if (process.argv.includes("--attempts")) {
      console.log(renderAttempts(rows));
    } else if (process.argv.includes("--escalations")) {
      console.log(renderEscalationTable(outcomeRows(rows)));
    } else if (process.argv.includes("--cost")) {
      console.log(renderCostTable(rows));
    } else {
      console.log(renderTable(outcomeRows(rows)));
      if (rows.some((r) => r.attemptId)) console.log(`\n${renderAttempts(rows)}`);
    }
  }
}
