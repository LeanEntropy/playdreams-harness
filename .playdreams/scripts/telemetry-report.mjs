// Offline analysis over the telemetry log (+ cost-ledger, model-runs, scope-state,
// companion events). Zero model tokens — pure aggregation, run on demand.
//   node .playdreams/scripts/telemetry-report.mjs --<view> [--by engine|genre|lane|stage]
// views: mcp | timing | art | cost | gameplay | companion | usage | agents | knowledge
//   --central [--projects] [--all-projects] [--from YYYY-MM-DD] [--to YYYY-MM-DD]   cross-project, inclusive UTC days
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import { pathToFileURL } from "node:url";
import { classifyFailure, readCosts } from "./cost-ledger.mjs";
import { attemptSummary, foldAttempts } from "./lib/attempts.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { foldCentralLists } from "./lib/telemetry-groups.mjs";
import { renderProjects } from "./lib/telemetry-projects.mjs";
import { parseRange, rangeLabel, rangeQuery, scopeReport } from "./lib/telemetry-range.mjs";
import { termSafe, termSafeDeep } from "./lib/term-safe.mjs";
import { canonicalServer, filterClass, foldServerRows, verdictCoverage } from "./mcp-classes.mjs";
import { COMPANION_DECISIONS, COMPANION_REPLIES, resolveRead } from "./paths.mjs";
import { readRuns } from "./run-log.mjs";
import { loadState } from "./scope-state.mjs";
import { ADOPTION_METRICS, readEvents } from "./telemetry.mjs";
import { TELEMETRY_ENDPOINT } from "./telemetry-sync.mjs";

const readNdjson = (p) => {
  const path = resolveRead(p);
  if (!nodeFs.existsSync(path)) return [];
  return nodeFs
    .readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
};

// Generic aligned table (mirrors model-report.renderTable).
export function table(headers, rows) {
  if (!rows.length) return "(no data)";
  const w = headers.map((h, i) =>
    Math.max(h.length, ...rows.map((r) => String(r[i] ?? "").length)),
  );
  const fmt = (cells) => cells.map((c, i) => String(c ?? "").padEnd(w[i])).join("  ");
  return [fmt(headers), w.map((n) => "-".repeat(n)).join("  "), ...rows.map(fmt)].join("\n");
}

const pct = (n, d) => (d ? `${((100 * n) / d).toFixed(0)}%` : "-");
const dim = (ev, by) => (by ? ev.ctx?.[by] || "(none)" : "all");
export function fmtDur(ms) {
  if (ms == null || Number.isNaN(ms) || ms < 0) return "?";
  const s = Math.round(ms / 1000);
  if (s < 90) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m}m`;
  const h = Math.floor(m / 60);
  return `${h}h${m % 60 ? ` ${m % 60}m` : ""}`;
}
const ms = (a, b) => (a && b ? new Date(b).getTime() - new Date(a).getTime() : null);

// ── MCP utilization ──
// Defaults to `game` MCP traffic (plan 1.5; `--class tooling|all` widens it), and closes with the
// verdict coverage of the servers that owe one (mcp-classes.mjs).
export function reportMcp(allEvents, by = "", cls = "game") {
  const events = filterClass(allEvents, cls);
  return `${mcpTable(events, by)}\n\n${coverageTable(allEvents)}`;
}

function coverageTable(events) {
  const rows = verdictCoverage(events).map((r) => [
    r.server,
    r.calls,
    r.verdicts,
    r.coverage === null ? "- (no calls)" : `${Math.round(100 * r.coverage)}%`,
  ]);
  return `verdict coverage (servers that owe a Direct/Partial/No-match verdict):\n${table(["server", "calls", "verdicts", "coverage"], rows)}`;
}

function mcpTable(events, by) {
  const calls = events.filter((e) => e.kind === "mcp" && e.ok !== undefined);
  const verdicts = events.filter((e) => e.kind === "mcp" && e.match !== undefined);
  const g = {};
  for (const e of calls) {
    const k = `${dim(e, by)}|${canonicalServer(e.server)}|${e.tool}`;
    g[k] ??= { calls: 0, err: 0, empty: 0, direct: 0, partial: 0, none: 0 };
    g[k].calls++;
    if (e.ok === false) g[k].err++;
    if (e.empty) g[k].empty++;
  }
  for (const e of verdicts) {
    const k = `${dim(e, by)}|${canonicalServer(e.server)}|${e.tool}`;
    g[k] ??= { calls: 0, err: 0, empty: 0, direct: 0, partial: 0, none: 0 };
    if (e.match in g[k]) g[k][e.match]++;
  }
  const rows = Object.entries(g)
    .sort((a, b) => b[1].calls - a[1].calls)
    .map(([k, v]) => {
      const [d, server, tool] = k.split("|");
      const useful = v.direct + v.partial + v.none;
      return [
        d,
        server,
        tool,
        v.calls,
        pct(v.err, v.calls),
        v.empty,
        useful ? `${v.direct}/${v.partial}/${v.none}` : "-",
      ];
    });
  return table([by || "scope", "server", "tool", "calls", "err%", "empty", "D/P/N"], rows);
}

// ── recipe-gap backlog (B5) ──
// Ranked list of none/partial MCP verdicts: where the knowledge servers failed
// to fully answer real usage. Grouped by server|tool|query; sorted none-first
// (a full miss outranks a partial), then by volume. This is the authoring
// backlog for new recipes — but RE-AUDIT each gap against the actual catalog
// first (the Godot recipe dir holds 218 recipe files; an early "29 recipes"
// audit was wrong): a "none" may mean the recipe exists and wasn't found.
// ABSENCE OF DATA IS NOT ABSENCE OF A PROBLEM. This view used to print "no known gaps"
// on an empty result set — the identical sentence it would print if the knowledge servers
// were failing constantly and nobody recorded a verdict. It had no DENOMINATOR, so it could
// not tell the reader which world they were in — and locally it is the second one (0 verdicts
// across 83 calls). Every branch below now carries verdicts-recorded ÷ calls-made, and the
// zero-verdict branch says what to run.
export function reportGaps(events) {
  const calls = events.filter((e) => e.kind === "mcp" && e.ok !== undefined).length;
  const verdicts = events.filter((e) => e.kind === "mcp" && e.match !== undefined);
  const misses = verdicts.filter((e) => e.match === "none" || e.match === "partial");
  const denom = `MCP verdicts recorded: ${verdicts.length} of ${calls} calls (${pct(verdicts.length, calls)})`;
  if (verdicts.length === 0)
    return [
      `${denom} — THIS VIEW CANNOT ANSWER whether the knowledge servers have gaps.`,
      "An empty backlog here means nobody recorded a verdict, NOT that nothing was missed.",
      "Record one per MCP consultation (harness-doctrine.md § MCP consultation):",
      '  node .playdreams/scripts/telemetry.mjs verdict --server <s> --tool <t> --match direct|partial|none [--query "<what was asked>"]',
    ].join("\n");
  if (misses.length === 0)
    return (
      `${denom} — every recorded verdict was 'direct': no gaps among the ${verdicts.length} judged.\n` +
      `The ${calls - verdicts.length} unjudged calls are OUTSIDE this view; it says nothing about them.`
    );
  const g = {};
  for (const e of misses) {
    const k = `${canonicalServer(e.server)}|${e.tool}|${e.query ?? "(no query recorded)"}`;
    g[k] ??= { none: 0, partial: 0 };
    g[k][e.match]++;
  }
  const rows = Object.entries(g)
    .sort((a, b) => b[1].none - a[1].none || b[1].partial - a[1].partial)
    .map(([k, v]) => {
      const [server, tool, query] = k.split("|");
      return [server, tool, cell(query, 48), v.none, v.partial];
    });
  return (
    `${denom}\nrecipe/knowledge gap backlog (none/partial verdicts; re-audit vs the catalog before authoring):\n` +
    table(["server", "tool", "query", "none", "partial"], rows)
  );
}

// ── gate / stage timing ──
export function reportTiming(events, state) {
  const out = [];
  const gates = state?.gates ?? {};
  const at = (k) => gates[k]?.approvedAt ?? gates[k]?.skippedAt ?? null;
  const ab = ms(at("A_artDirection"), at("B_gdd"));
  const bc = ms(at("B_gdd"), at("C_readiness"));
  const ac = ms(at("A_artDirection"), at("C_readiness"));
  out.push("gate latency (from scope-state):");
  out.push(table(["A->B", "B->C", "A->C(total)"], [[fmtDur(ab), fmtDur(bc), fmtDur(ac)]]));
  const stages = events
    .filter((e) => e.kind === "stage")
    .sort((a, b) => (a.stagedAt > b.stagedAt ? 1 : -1));
  if (stages.length > 1) {
    const rows = stages
      .slice(1)
      .map((e, i) => [stages[i].to, e.to, fmtDur(ms(stages[i].stagedAt, e.stagedAt))]);
    out.push("\nstage durations (from telemetry):");
    out.push(table(["stage", "->next", "duration"], rows));
  }
  // Same shape as the gap view above: this section used to be OMITTED when nothing had
  // blocked, so "the gates never got in anyone's way" and "no gate hook ever logged here"
  // rendered identically — as nothing at all. It is now always printed, against the count
  // of hookgate events that exist.
  const gateEvents = events.filter((e) => e.kind === "hookgate");
  const blocks = {};
  for (const e of gateEvents.filter((e) => e.action === "block"))
    blocks[e.gate] = (blocks[e.gate] ?? 0) + 1;
  out.push("\nhook-gate blocks (friction):");
  if (!gateEvents.length)
    out.push(
      "no hookgate events recorded at all — cannot distinguish 'no friction' from 'not instrumented in this tree'.",
    );
  else if (!Object.keys(blocks).length)
    out.push(
      `0 blocks across ${gateEvents.length} recorded hookgate events (measured, not missing).`,
    );
  else
    out.push(
      table(
        ["gate", "blocks"],
        Object.entries(blocks).sort((a, b) => b[1] - a[1]),
      ),
    );
  return out.join("\n");
}

// ── art iterations + image-gen failures (from cost-ledger) ──
export function reportArt(costs) {
  const g = {};
  for (const r of costs) {
    const k = `${r.provider}|${r.model || "(default)"}`;
    g[k] ??= { gens: 0, fail: 0, reasons: {} };
    g[k].gens++;
    if (r.outcome === "fail") g[k].fail++;
    // Prefer the coded failReason; backfill from notes for historical rows.
    const reason =
      r.failReason ?? (r.outcome !== "pass" && r.notes ? classifyFailure(r.notes) : null);
    if (reason) g[k].reasons[reason] = (g[k].reasons[reason] ?? 0) + 1;
  }
  const top = (o) =>
    Object.entries(o)
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `${k}:${v}`)
      .join(" ") || "-";
  const rows = Object.entries(g)
    .sort((a, b) => b[1].gens - a[1].gens)
    .map(([k, v]) => {
      const [p, m] = k.split("|");
      return [p, m, v.gens, pct(v.fail, v.gens), top(v.reasons)];
    });
  // iteration depth: attempts grouped by assetKey
  const byAsset = {};
  for (const r of costs)
    if (r.assetKey) byAsset[r.assetKey] = Math.max(byAsset[r.assetKey] ?? 0, r.attempt ?? 1);
  const multi = Object.entries(byAsset)
    .filter(([, n]) => n > 1)
    .sort((a, b) => b[1] - a[1]);
  let s =
    "image-gen by provider/model:\n" +
    table(["provider", "model", "gens", "fail%", "failReasons"], rows);
  if (multi.length)
    s += "\n\nassets needing >1 attempt:\n" + table(["asset", "attempts"], multi.slice(0, 15));
  return s;
}

// ── gameplay iterations (review->fix loop) ──
export function reportGameplay(events, state) {
  const g = {};
  for (const e of events.filter((e) => e.kind === "play-iter")) {
    g[e.featureId] ??= { cycles: 0, review: 0, visual: 0, test: 0 };
    g[e.featureId].cycles++;
    if (e.reason in g[e.featureId]) g[e.featureId][e.reason]++;
  }
  const rows = Object.entries(g)
    .sort((a, b) => b[1].cycles - a[1].cycles)
    .map(([f, v]) => [f, v.cycles, v.review, v.visual, v.test]);
  let s =
    "fix cycles per feature:\n" + table(["feature", "cycles", "review", "visual", "test"], rows);
  if (state?.feature?.id)
    s += `\n\ncurrent: ${state.feature.id} ${state.feature.status} (fix ${state.feature.fixAttempts ?? 0}/${state.feature.fixBudget ?? 3})`;
  return s;
}

// ── companion response-channel mix ──
export function reportCompanion(events, decisions, replies) {
  const presented = new Set(
    decisions.map((d) => `round:${d.round}`).concat(replies.map((r) => r.scope)),
  );
  let usedOption = 0,
    comment = 0;
  for (const r of replies) r.verdict && r.verdict !== "" ? usedOption++ : comment++;
  const prompt = events.filter((e) => e.kind === "companion" && e.channel === "prompt").length;
  const total = usedOption + comment + prompt;
  const rows = [
    ["companion: used option", usedOption, pct(usedOption, total)],
    ["companion: free-text only", comment, pct(comment, total)],
    ["regular prompt (bypass)", prompt, pct(prompt, total)],
  ];
  return (
    `rounds/scopes presented: ${presented.size} | total responses: ${total}\n` +
    table(["channel", "n", "share"], rows)
  );
}

// ── where work concentrates (from model-runs) ──
export function reportUsage(runs) {
  const g = {};
  for (const r of runs) {
    const k = `${r.stage ?? "(unstaged)"}`;
    g[k] ??= { dispatches: 0, roles: {} };
    g[k].dispatches++;
    g[k].roles[r.role] = (g[k].roles[r.role] ?? 0) + 1;
  }
  const top = (o) =>
    Object.entries(o)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([k, v]) => `${k}:${v}`)
      .join(" ");
  const rows = Object.entries(g)
    .sort((a, b) => b[1].dispatches - a[1].dispatches)
    .map(([s, v]) => [s, v.dispatches, top(v.roles)]);
  return "work by stage (model-runs):\n" + table(["stage", "dispatches", "top roles"], rows);
}

// ── Civi / Jen agent performance ──
export function reportAgents(events, runs) {
  const g = {};
  for (const e of events.filter((e) => e.kind === "agent")) {
    g[e.agent] ??= {
      total: 0,
      firstPass: 0,
      revised: 0,
      rejected: 0,
      reasons: {},
      srTotal: 0,
      srReject: 0,
    };
    const a = g[e.agent];
    a.total++;
    if (e.outcome === "accepted" && (e.attempt ?? 1) === 1) a.firstPass++;
    if (e.outcome === "revised") a.revised++;
    if (e.outcome === "rejected") a.rejected++;
    if (e.reasonCode) a.reasons[e.reasonCode] = (a.reasons[e.reasonCode] ?? 0) + 1;
    if (e.deliverable === "screenshot-review") {
      a.srTotal++;
      if (e.outcome === "rejected") a.srReject++;
    }
  }
  const top = (o) =>
    Object.entries(o)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([k, v]) => `${k}:${v}`)
      .join(" ") || "-";
  const rows = Object.entries(g).map(([agent, v]) => [
    agent,
    v.total,
    pct(v.firstPass, v.total),
    v.revised + v.rejected,
    v.srTotal ? pct(v.srReject, v.srTotal) : "-",
    top(v.reasons),
  ]);
  let s =
    "agent deliverables:\n" +
    table(["agent", "deliv", "1st-pass", "rework", "SR-reject%", "top reasonCodes"], rows);
  // model x first-pass for civi/jen, from model-runs
  const mr = {};
  for (const r of runs.filter((r) =>
    ["civi", "jen", "game-designer", "art-director"].includes(r.role),
  )) {
    const k = `${r.role}|${r.model}`;
    mr[k] ??= { total: 0, pass: 0 };
    mr[k].total++;
    if (r.outcome === "pass") mr[k].pass++;
  }
  const mrows = Object.entries(mr).map(([k, v]) => {
    const [role, model] = k.split("|");
    return [role, model, v.total, pct(v.pass, v.total)];
  });
  if (mrows.length)
    s += "\n\nmodel x outcome (model-runs):\n" + table(["role", "model", "runs", "pass%"], mrows);
  return s;
}

// ── adoption metrics (did the change help?) ──
// One row per metric in the fixed vocabulary. A metric with recorded measurements shows
// baseline -> latest -> delta; a metric with none shows "not collected" plus the ONE
// missing emitter. It NEVER prints an inferred or estimated number: an unmeasured metric
// is reported as unmeasured, and an item with no baseline row is not eligible to be
// called successful. Each metric's missing emitter is tracked in the harness telemetry
// backlog (harness dev repo), and restated inline here as the row's `needs`.
export function reportAdoption(events) {
  const byMetric = {};
  for (const e of events.filter((e) => e.kind === "adoption")) {
    if (!(e.metric in ADOPTION_METRICS)) continue; // unknown series never render
    byMetric[e.metric] ??= [];
    byMetric[e.metric].push(e);
  }
  const num = (v) => (Number.isInteger(v) ? String(v) : v.toFixed(3).replace(/0+$/, ""));
  const rows = Object.entries(ADOPTION_METRICS).map(([metric, def]) => {
    const rs = (byMetric[metric] ?? []).slice().sort((a, b) => (a.ts > b.ts ? 1 : -1));
    if (!rs.length) return [metric, def.judges, "-", "-", "-", "-", `not collected: ${def.needs}`];
    const base = rs.find((r) => r.phase === "baseline");
    const last = rs[rs.length - 1];
    const delta = base && last !== base ? num(last.value - base.value) : "-";
    return [
      metric,
      def.judges,
      base ? num(base.value) : "(no baseline)",
      num(last.value),
      delta,
      rs.length,
      base ? `${def.unit}, latest ${last.ts.slice(0, 10)}` : `${def.unit} — BASELINE MISSING`,
    ];
  });
  return (
    "adoption metrics (measured only — an unmeasured metric reads '-', never an estimate):\n" +
    table(["metric", "judges", "baseline", "latest", "delta", "n", "status"], rows)
  );
}

const VIEWS = {
  mcp: (by, cls) => reportMcp(readEvents(), by, cls),
  gaps: () => reportGaps(readEvents()),
  timing: () => reportTiming(readEvents(), loadState()),
  art: () => reportArt(readCosts()),
  // Spend: the cost ledger + Sprite Studio's charged ledger events, each chargeId counted once.
  cost: async () => {
    const { renderCost, studioCostRows } = await import("./lib/telemetry-studio.mjs");
    return renderCost(readCosts(), studioCostRows("."));
  },
  gameplay: () => reportGameplay(readEvents(), loadState()),
  companion: () =>
    reportCompanion(readEvents(), readNdjson(COMPANION_DECISIONS), readNdjson(COMPANION_REPLIES)),
  usage: () => reportUsage(readRuns()),
  agents: () => reportAgents(readEvents(), readRuns()),
  // Domain-routing misses grouped owner × actor × point (lib/domain-route.mjs).
  routing: async () => (await import("./lib/domain-route.mjs")).renderRoutes(readEvents()),
  adoption: () => reportAdoption(readEvents()),
  // Delegated: this file is already well past the 300-line ceiling, and knowledge-report.mjs
  // imports `table` from here, so a static import back would close a cycle. Dynamic + awaited.
  knowledge: async () => {
    const [{ renderKnowledge }, { knowledgeInventory }, { pointerLine }] = await Promise.all([
      import("./knowledge-report.mjs"),
      import("./knowledge-paths.mjs"),
      import("./knowledge-staleness.mjs"),
    ]);
    const events = readEvents();
    const text = renderKnowledge(events, knowledgeInventory("."));
    // ONE pointer, and only once the coverage gate is met. Printing it always would train people
    // to skip the line before it ever had anything to say.
    const pointer = pointerLine(events);
    return pointer ? `${text}\n\n${pointer}` : text;
  },
  // Same delegation, same reason (lesson-report.mjs imports `table` from here).
  lessons: async () => (await import("./lesson-report.mjs")).renderLessons(readEvents()),
  // The write-time GDScript hook's decisions and per-rule hits (same delegation, same reason).
  gdscript: async () =>
    (await import("./lib/gdscript-rules-report.mjs")).renderGdscriptRules(readEvents()),
};

// Squash a free-text field to one terminal-safe line (no ESC/control bytes) capped for a table cell.
const cell = (s, n = 60) => termSafe(s, n);

// Upgrade-matrix scratch installs (the maintainer's upgrade-matrix script: `p-<version>-<shape>`,
// run with HARNESS_TELEMETRY=0, so each sends one "reporting off" ping). Same rule as the
// collector's src/runs.js; applied here too so a report against an older Worker is clean as well.
const FIXTURE_PROJECT =
  /^(?:p-\d+\.\d+\.\d+-[a-z0-9-]+|um-[A-Za-z0-9]+|pd-upgrade-matrix-[A-Za-z0-9]+)$/;
export const isFixtureProject = (label) => FIXTURE_PROJECT.test(String(label ?? ""));

const agentOf = (role) => String(role ?? "").replace(/^dispatch:/, "") || "(none)";
const FAILED = new Set(["cancelled", "timeout", "error", "verified-fail"]);

// Central model-runs slices (Phase 2.5/2.6): per-agent token cost, dispatch attempts folded the
// way lib/attempts.mjs folds them locally, skill runs (Skill tool + loaded by file), routing misses.
// `r` is remote (collector) data: every string is made terminal-safe before it is rendered.
export function renderCentralRuns(remote) {
  const r = termSafeDeep(remote ?? {});
  const out = [];
  if (r.agentCost?.length)
    out.push(
      `\nper-agent token cost (model-runs; verdict rows excluded):\n${table(
        ["agent", "runs", "input tok", "output tok", "cost USD"],
        r.agentCost.map((x) => [
          agentOf(x.role),
          x.runs,
          x.inputTokens ?? 0,
          x.outputTokens ?? 0,
          Number(x.costUsd ?? 0).toFixed(4),
        ]),
      )}`,
    );
  const attempts = foldAttempts(r.attemptRows ?? []);
  if (attempts.length) {
    const s = attemptSummary(attempts);
    const by = new Map();
    for (const a of attempts) {
      const k = agentOf(a.role);
      const c = by.get(k) ?? { n: 0, pass: 0, unverified: 0, failed: 0, other: 0, usd: 0 };
      c.n++;
      c.usd += a.costUsd;
      if (a.status === "verified-pass") c.pass++;
      else if (a.status === "unverified") c.unverified++;
      else if (FAILED.has(a.status)) c.failed++;
      else c.other++;
      by.set(k, c);
    }
    out.push(
      `\ndispatch attempts (${s.attempts}; ${s.verifiedCompletions} verified pass, ${s.claimedDoneUnverified} claimed done but unverified):\n${table(
        ["agent", "attempts", "verified pass", "unverified", "failed", "other", "cost USD"],
        [...by]
          .sort((a, b) => b[1].n - a[1].n)
          .map(([k, c]) => [k, c.n, c.pass, c.unverified, c.failed, c.other, c.usd.toFixed(4)]),
      )}`,
    );
    if (r.attemptRowsCapped)
      out.push(
        `NOTE: attempt rows capped at the newest ${r.attemptRowsCap}; older ones are not folded.`,
      );
  }
  if (r.skills?.length)
    out.push(
      `\nskill runs (Skill tool + loaded by file):\n${table(
        ["skill", "runs", "by file", "fail"],
        r.skills.map((x) => [x.name, x.n, x.file ?? 0, x.fail ?? 0]),
      )}`,
    );
  if (r.routes?.length)
    out.push(
      `\nrouting misses (domain-route):\n${table(
        ["owner", "actor", "point", "domain", "n"],
        r.routes.map((x) => [x.owner, x.actor, x.point, x.domain, x.n]),
      )}`,
    );
  return out;
}

// Render the central /report payload into the offline report text. Pure (no fetch) so the
// row shapes can be unit-tested. Keeps the per-category insight summary AND the raw rows
// (project / version / category / severity / observation) so the owner can read insight TEXT.
// `r` is remote (collector) data, attacker-writable via the baked ingest key: every string in it
// is made terminal-safe (termSafeDeep) before anything is rendered.
// Bench runs and scratch installs fold into one row per kind in every per-project list, unless
// `all` (--all-projects) lists them one by one (lib/telemetry-groups.mjs).
export function renderCentral(remote, cls = "game", { all = false } = {}) {
  const safe = termSafeDeep(remote ?? {});
  const r = foldCentralLists(safe, { all });
  const out = [];
  // First: projects reporting from old code (plan 1.3) — every figure below mixes their rows in.
  const outdated = (r.outdated ?? []).filter((x) => !isFixtureProject(x.project));
  if (outdated.length)
    out.push(
      `OUTDATED (${outdated.length}; current release v${r.latestVersion ?? "?"} — behind >= 10 minor, or version unknown):\n${table(
        ["project", "version", "behind", "last seen"],
        outdated.map((x) => [
          x.project,
          x.version,
          x.reason === "unknown" ? "unknown" : x.behind,
          String(x.lastSeen ?? "").slice(0, 10),
        ]),
      )}\n`,
    );
  out.push(
    "events by kind x engine x genre:\n" +
      table(
        ["kind", "engine", "genre", "n"],
        (r.byKind ?? []).map((x) => [x.kind, x.engine, x.genre, x.n]),
      ),
  );
  // MCP rows of the chosen class only (plan 1.5): untagged legacy rows are classed by the rules.
  const mcpRows = foldServerRows(r.mcp, cls, ["engine", "server"], ["calls", "err"]);
  if (mcpRows.length)
    out.push(
      `\nMCP usage (${cls}):\n` +
        table(
          ["engine", "server", "calls", "err"],
          mcpRows.map((x) => [x.engine, x.server, x.calls, x.err]),
        ),
    );
  // The knowledge-gap backlog, central scope. ALWAYS printed, and always against the call
  // count — an empty `gaps` array here means either "nothing missed" or "nobody judged",
  // and only the denominator separates them (see reportGaps).
  {
    const calls = mcpRows.reduce((n, x) => n + Number(x.calls ?? 0), 0);
    out.push("\nknowledge gaps (none/partial MCP verdicts):");
    const gaps = foldServerRows(r.gaps, cls, ["server", "tool", "match"], ["n"]);
    if (gaps.length)
      out.push(
        table(
          ["server", "tool", "match", "n"],
          gaps.map((x) => [x.server, x.tool, x.match, x.n]),
        ),
      );
    else
      out.push(
        `no none/partial verdicts among ${calls} MCP calls. The payload carries no count of` +
          " verdicts RECORDED, so this cannot tell 'the servers answered well' from 'nobody" +
          " judged' — read it as the former only if verdicts are being logged:\n" +
          "  node .playdreams/scripts/telemetry.mjs verdict --server <s> --tool <t> --match direct|partial|none",
      );
  }
  // Hook-gate friction from the REAL consumer projects — the one gate-friction measurement
  // in the system that no test suite can contaminate. Fetched on every run; never printed
  // until now.
  out.push("\nhook-gate blocks (friction):");
  out.push(
    r.hookgate?.length
      ? table(
          ["gate", "blocks"],
          r.hookgate.map((x) => [x.gate, x.n]),
        )
      : "no hookgate events recorded centrally — absence of data, not absence of friction.",
  );
  if (r.agents?.length)
    out.push(
      "\nagent reasonCodes:\n" +
        table(
          ["agent", "reason", "n"],
          r.agents.map((x) => [x.agent, x.reason, x.n]),
        ),
    );
  if (r.art?.length)
    out.push(
      "\nart fail reasons by genre/provider:\n" +
        table(
          ["genre", "provider", "reason", "n"],
          r.art.map((x) => [x.genre, x.provider, x.reason, x.n]),
        ),
    );
  if (r.usage?.length)
    out.push(
      "\nwork by engine x stage:\n" +
        table(
          ["engine", "stage", "n"],
          r.usage.map((x) => [x.engine, x.stage, x.n]),
        ),
    );
  out.push(...renderCentralRuns(r));
  if (r.companion?.length)
    out.push(
      "\ncompanion channel:\n" +
        table(
          ["channel", "n"],
          r.companion.map((x) => [x.channel, x.n]),
        ),
    );
  // ── coverage slices: WHO is reporting, on WHAT version, and WHEN ──────────────
  // Every figure above is a sum over these three. A project or a version missing here is
  // a project or a version contributing nothing to any section, which is not visible from
  // the aggregates themselves.
  if (r.byProject?.length)
    out.push(
      "\nper-project activity:\n" +
        table(
          ["project", "events", "active days", "last seen"],
          r.byProject.map((x) => [
            x.project,
            x.n,
            x.active_days,
            String(x.last_seen ?? "").slice(0, 10),
          ]),
        ),
    );
  // Switched-off projects send a status ping, never rows: listed so one never just disappears.
  // Upgrade-matrix fixture installs are never listed (isFixtureProject); only their count shows.
  const off = (r.reportingOff ?? []).filter((x) => !isFixtureProject(x.project));
  const fixtures =
    r.fixtureProjects ??
    (safe.reportingOff ?? []).filter((x) => isFixtureProject(x.project)).length;
  if (off.length)
    out.push(
      `\nreporting OFF (${off.length} project(s) switched HARNESS_TELEMETRY off — no rows since):\n${table(
        ["project", "version", "off since"],
        off.map((x) => [x.project, x.version, String(x.off_since ?? "").slice(0, 10)]),
      )}`,
    );
  if (fixtures > 0)
    out.push(`(${fixtures} upgrade-matrix fixture project(s) hidden from the project lists.)`);
  // Report-time repair (plan 1.7): what the collector hid or tagged, so totals are explainable.
  const rep = r.repair;
  if (rep && (rep.collapsed?.events || rep.collapsed?.aux || rep.modelMangled))
    out.push(
      `\nrepaired at report time: ${rep.collapsed?.events ?? 0} event + ${rep.collapsed?.aux ?? 0} aux legacy duplicate/superseded row(s) not counted; ${rep.modelMangled ?? 0} pre-fix RunComfy cost row(s) tagged modelMangled (the owning project can run \`telemetry-sync.mjs --resend cost\` once).`,
    );
  if (r.rawCapped)
    out.push(
      `\nNOTE: raw rows are capped at the newest ${r.rawRowsCap} per table — older rows are not in the dashboard's date-range views.`,
    );
  if (r.byVersion?.length)
    out.push(
      "\nper harness version (blank = ingested before version-stamping):\n" +
        table(
          ["version", "events"],
          r.byVersion.map((x) => [x.version || "(unstamped)", x.n]),
        ),
    );
  if (r.byDay?.length) {
    const recent = r.byDay.slice(-30);
    out.push(
      `\nevents per day (last ${recent.length} of ${r.byDay.length} recorded days):\n` +
        table(
          ["day", "events"],
          recent.map((x) => [x.day, x.n]),
        ),
    );
  }
  if (r.insights?.length)
    out.push(
      "\ninsights by category:\n" +
        table(
          ["category", "n"],
          r.insights.map((x) => [x.category, x.n]),
        ),
    );
  // Agent-KB candidates waiting at the collector (a row count; the owner pulls them to review).
  if (Number.isInteger(r.knowledgePending) && r.knowledgePending > 0)
    out.push(`\nknowledge: ${r.knowledgePending} rows pending — kb-review.mjs pull`);
  if (r.insightRows?.length) {
    out.push(
      "\nrecent insights (most recent first):\n" +
        table(
          ["project", "version", "category", "sev", "observation"],
          r.insightRows.map((x) => [
            x.project,
            x.version || "",
            x.category,
            x.severity,
            cell(x.observation),
          ]),
        ),
    );
    // The rows are a READ-capped slice; when the count hits the cap the list is truncated
    // and older insights are silently missing. Say so, loudly, so a cap breach is visible.
    if (r.insightRowsCap && r.insightRows.length >= r.insightRowsCap)
      out.push(
        `\nWARNING: insight rows hit the read cap (${r.insightRowsCap}) — older insights are` +
          " TRUNCATED from this view. Raise INSIGHT_ROWS_CAP in the telemetry worker and redeploy.",
      );
  }
  return out.join("\n");
}

// Cross-project rollup: query the (built-in) telemetry Worker's /report endpoint.
// READ is owner-only — the token is loaded from the owner's env (never shipped; it is
// NOT the baked ingest key). Fail closed if it is unset. The range goes to the collector as
// ?from=&to=; an older collector ignores it and scopeReport applies it here (lib/telemetry-range.mjs).
// `projectsOnly` prints the range line and the Projects view alone; `allProjects` lists bench runs
// and scratch installs one by one instead of one row per kind.
async function reportCentral(cls, range, projectsOnly, allProjects = false) {
  const env = loadEnvOrExit(".", { ...process.env });
  const token = env.HARNESS_TELEMETRY_REPORT_KEY;
  if (!token)
    return "[central] set HARNESS_TELEMETRY_REPORT_KEY (owner-only) in .env to query cross-project reports — see _telemetry.md.";
  const res = await fetch(
    `${TELEMETRY_ENDPOINT.replace(/\/ingest\/?$/, "/report")}${rangeQuery(range)}`,
    {
      headers: { authorization: `Bearer ${token}` },
    },
  );
  if (!res.ok) return `[central] query failed: HTTP ${res.status}`;
  const p = scopeReport(await res.json(), range);
  const head = [rangeLabel(range), ...p.rangeNotes].join("\n");
  const projects = renderProjects(p, range, { all: allProjects });
  return projectsOnly
    ? `${head}\n\n${projects}`
    : `${head}\n\n${projects}\n\n${renderCentral(p, cls, { all: allProjects })}`;
}

// NO top-level await. The delegated views (`--knowledge`, `--lessons`) dynamically import modules
// that import `table` back from this file, and awaiting one at module scope DEADLOCKS the cycle:
// this module never finishes evaluating, so the import it waits on never resolves. An unawaited
// async main() lets evaluation complete first, and the dynamic import then resolves normally.
async function main() {
  const argv = process.argv.slice(2);
  const byI = argv.indexOf("--by");
  const by = byI >= 0 ? argv[byI + 1] : "";
  const clsI = argv.indexOf("--class"); // MCP class: game (default) | tooling | all
  const cls = clsI >= 0 ? argv[clsI + 1] : "game";
  let range = { from: "", to: "" };
  try {
    range = parseRange(argv);
  } catch (e) {
    console.error(`[telemetry-report] ${e.message}`);
    process.exit(1);
  }
  if (argv.includes("--central") && argv.includes("--usage")) {
    // Fleet usage (plan 4.3): the collector's server-side aggregate, owner key, no per-project rows.
    const env = loadEnvOrExit(".", { ...process.env });
    const token = env.HARNESS_TELEMETRY_REPORT_KEY;
    if (!token) {
      console.log(
        "[central] set HARNESS_TELEMETRY_REPORT_KEY (owner-only) in .env — see _telemetry.md.",
      );
      process.exit(0);
    }
    const { fetchUsage, renderUsageText } = await import("./lib/fleet-usage.mjs");
    try {
      const payload = await fetchUsage({
        endpoint: TELEMETRY_ENDPOINT,
        token,
        from: range.from,
        to: range.to,
      });
      console.log(`${rangeLabel(range)}\n${renderUsageText(termSafeDeep(payload))}`);
    } catch (e) {
      console.log(`[central] ${termSafe(e.message, 500)}`);
    }
    process.exit(0);
  }
  if (argv.includes("--central")) {
    const all = argv.includes("--all-projects");
    console.log(await reportCentral(cls, range, argv.includes("--projects"), all));
    process.exit(0);
  }
  const view = Object.keys(VIEWS).find((v) => argv.includes(`--${v}`));
  if (!view) {
    console.error(
      `usage: telemetry-report.mjs --<${Object.keys(VIEWS).join("|")}> [--by engine|genre|lane|stage] [--class game|tooling|all] | --central [--projects [--all-projects] | --usage] [--from YYYY-MM-DD] [--to YYYY-MM-DD]`,
    );
    process.exit(2);
  }
  console.log(await VIEWS[view](by, cls));
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) main();
