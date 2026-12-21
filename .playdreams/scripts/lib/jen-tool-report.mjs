// JEN'S GRANTS AND TOOL-SELECTION ERRORS (agent-structure plan 6.7, owner decision D5: measure Jen
// before any ownership move). Pure folding over rows the caller read; the CLI is
// `model-report.mjs --jen`. The numbers feed the owner's O02 decision (Jen on non-UI scenes) and the
// 6.9/6.10 deferred-tool-loading gate.
//
// WHAT IS COUNTED, AND FROM WHERE
//   grant      Jen's runtime tool list (personas/capabilities.json via lib/persona-tools.mjs), by
//              bucket. There are NO per-task grants today: every Jen task sees the whole grant and
//              every skill, so "per-task grant" is the full grant and the report sets it against
//              what each task actually used.
//   tasks      Jen attempts in model-runs.jsonl (role dispatch:jen; lib/attempts.mjs folds them).
//              A task's tool use is the Jen-attributed telemetry (roleRev = a Jen role revision)
//              between its start and end rows; a legacy row with no attempt id has no window.
//   errors     selection errors — a call that chose the wrong tool or path:
//                skill-fail     a Skill call by Jen that failed, or named no real skill ("other");
//                mcp-error      an MCP call by Jen that returned an error;
//                script-misuse  a jen-* script exiting 1 with no declared verdict (a usage error
//                               or a refused input; verdict-no is an intended "no", never counted).
//              Kept apart, NOT selection errors: tool-failed (exit 4, the instrument broke) and
//              unverifiable (exit 2, it could not look).
//   context    art-gate-deny: hookgate denials on the art path gates (art-record, art-actor,
//              art-bypass). Context only, outside the total: hookgate rows carry no agent, and the
//              art-record guard also denies other callers' commands that name the verify state.
// Script rows carry no agent either, so script-misuse counts every caller of a jen-* script (the
// art-record guard lets only Jen run jen-verdict); the report says so.

export const JEN_ROLE = "dispatch:jen";
export const ART_GATES = ["art-record", "art-actor", "art-bypass"];
const isJenScript = (name) => /^jen-/.test(String(name ?? ""));

/** Grant names -> { total, core, buckets: { <server>: n } } (a glob counts once, as a whole server). */
export function grantBuckets(tools) {
  const buckets = {};
  let core = 0;
  for (const t of tools) {
    const m = /^mcp__(.+?)__(.+)$/.exec(t);
    if (!m) core++;
    else buckets[m[1]] = (buckets[m[1]] ?? 0) + 1;
  }
  return { total: tools.length, core, buckets };
}

/** Does grant list `tools` cover `mcp__<server>__<tool>` (exact or a server glob)? */
export function granted(tools, server, tool) {
  const name = `mcp__${server}__${tool}`;
  return tools.some((t) => t === name || (t.endsWith("__*") && name.startsWith(t.slice(0, -1))));
}

const tsOf = (r) => Date.parse(r?.ts ?? "") || null;

/** Jen's tasks: one per attempt id (start/end window) plus each legacy row (no window). */
export function jenTasks(runs) {
  const tasks = new Map();
  for (const r of runs) {
    if (r?.role !== JEN_ROLE) continue;
    const id = r.attemptId ?? r.dispatchId ?? `row-${tasks.size}`;
    const t = tasks.get(id) ?? {
      id,
      task: "",
      model: r.model ?? "inherit",
      from: null,
      to: null,
      outcome: null,
    };
    if (r.task) t.task = r.task;
    if (r.model && r.model !== "inherit") t.model = r.model;
    const at = tsOf(r);
    if (r.phase === "start") t.from = at;
    else if (at) t.to = at;
    t.outcome = r.phase === "start" && t.outcome ? t.outcome : (r.outcome ?? t.outcome);
    tasks.set(id, t);
  }
  return [...tasks.values()];
}

/** Errors and per-task use from the telemetry events. `jenRevs` = Set of Jen role revisions. */
export function jenToolReport({
  runs = [],
  events = [],
  tools = [],
  skills = [],
  jenRevs = new Set(),
}) {
  const byJen = (e) => jenRevs.has(e?.roleRev);
  const errors = { "skill-fail": 0, "mcp-error": 0, "script-misuse": 0 };
  const faults = { "tool-failed": 0, unverifiable: 0 };
  const context = { "art-gate-deny": 0 };
  const scripts = {};
  const jenEvents = [];
  // A script row's outcome -> its column in the per-script table, and the total it feeds.
  const COLUMN = {
    ok: ["ok", null],
    "verdict-no": ["verdict-no", null],
    "tool-failed": ["tool-failed", faults],
    other: ["unverifiable", faults],
    fail: ["misuse", errors],
  };
  const TOTAL_KEY = { misuse: "script-misuse" };
  for (const e of events) {
    if (e?.kind === "tool-run" && e.via === "script" && isJenScript(e.name)) {
      scripts[e.name] ??= {
        runs: 0,
        ok: 0,
        "verdict-no": 0,
        misuse: 0,
        "tool-failed": 0,
        unverifiable: 0,
      };
      const s = scripts[e.name];
      s.runs++;
      const [col, total] = COLUMN[e.outcome] ?? [];
      if (col) s[col]++;
      if (total) total[TOTAL_KEY[col] ?? col]++;
    }
    if (e?.kind === "hookgate" && e.action === "block" && ART_GATES.includes(e.gate))
      context["art-gate-deny"]++;
    if (!byJen(e)) continue;
    if (e.kind === "tool-run" && e.via === "skill") {
      jenEvents.push({ at: tsOf(e), kind: "skill", name: e.name });
      if (e.outcome === "fail" || e.name === "other") errors["skill-fail"]++;
    } else if (e.kind === "mcp") {
      jenEvents.push({
        at: tsOf(e),
        kind: "mcp",
        name: `${e.server}/${e.tool}`,
        inGrant: granted(tools, e.server, e.tool),
      });
      if (e.ok === false) errors["mcp-error"]++;
    }
  }
  const tasks = jenTasks(runs).map((t) => {
    const inWindow =
      t.from && t.to ? jenEvents.filter((x) => x.at && x.at >= t.from && x.at <= t.to) : [];
    const used = [...new Set(inWindow.map((x) => `${x.kind}:${x.name}`))].sort();
    return {
      ...t,
      window: Boolean(t.from && t.to),
      used,
      grantUsedShare: tools.length
        ? used.filter((u) => u.startsWith("mcp:")).length / tools.length
        : 0,
    };
  });
  return {
    grant: {
      ...grantBuckets(tools),
      skillsVisible: skills.length,
      perTaskGrants: "none (every task gets the full grant)",
    },
    tasks,
    jenEvents: jenEvents.length,
    errors,
    errorTotal: Object.values(errors).reduce((a, n) => a + n, 0),
    faults,
    context,
    scripts,
    revs: [...jenRevs],
  };
}

export function renderJenReport(r) {
  const L = [];
  const g = r.grant;
  L.push(
    "JEN — grants",
    `  tools granted: ${g.total} (${g.core} core; ${
      Object.entries(g.buckets)
        .map(([k, n]) => `${k} ${n}`)
        .join(", ") || "no MCP"
    })`,
    `  skills visible: ${g.skillsVisible} (all skills; Skill tool granted)`,
    `  per-task grants: ${g.perTaskGrants}`,
    "",
    `JEN — tasks (${r.tasks.length})`,
  );
  if (!r.tasks.length) L.push("  no Jen dispatch recorded");
  for (const t of r.tasks)
    L.push(
      `  ${t.id.slice(0, 24).padEnd(24)} ${String(t.model).padEnd(7)} ${String(t.outcome ?? "-").padEnd(11)} ${t.window ? `${t.used.length} tool(s)/skill(s) used: ${t.used.join(", ") || "none recorded"}` : "no start/end window (legacy row): use unattributable"}  "${String(t.task).slice(0, 60)}"`,
    );
  L.push(
    "",
    `JEN — tool-selection errors: ${r.errorTotal}`,
    `  skill-fail     ${r.errors["skill-fail"]}  (Jen-attributed Skill calls that failed or named no skill)`,
    `  mcp-error      ${r.errors["mcp-error"]}  (Jen-attributed MCP calls that returned an error)`,
    `  script-misuse  ${r.errors["script-misuse"]}  (jen-* scripts exiting 1 without a verdict; any caller)`,
    `  not selection errors: tool-failed ${r.faults["tool-failed"]}, unverifiable ${r.faults.unverifiable}`,
    `  context, not in the total: ${r.context["art-gate-deny"]} ${ART_GATES.join("/")} denial(s), any caller`,
    `  Jen-attributed telemetry rows: ${r.jenEvents} (role revision(s): ${r.revs.join(", ") || "none known"})`,
  );
  const sc = Object.entries(r.scripts).sort((a, b) => b[1].runs - a[1].runs);
  if (sc.length) {
    L.push(
      "",
      "JEN — scripts (any caller)   runs  ok  verdict-no  misuse  tool-failed  unverifiable",
    );
    for (const [n, s] of sc)
      L.push(
        `  ${n.padEnd(26)} ${String(s.runs).padStart(5)} ${String(s.ok).padStart(3)} ${String(s["verdict-no"]).padStart(11)} ${String(s.misuse).padStart(7)} ${String(s["tool-failed"]).padStart(12)} ${String(s.unverifiable).padStart(13)}`,
      );
  }
  return L.join("\n");
}
