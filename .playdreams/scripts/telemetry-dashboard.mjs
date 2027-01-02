// telemetry-dashboard — render harness telemetry as ONE self-contained HTML page
// (inline CSS + inline JS + inline SVG, ZERO external resources) for harness-dev
// usage analysis. Offline by design: RAW timestamped rows are BAKED into the file,
// and EVERY metric/chart is (re)computed IN THE BROWSER for a user-chosen date
// range — so the owner can freely explore ranges without re-running anything.
//
//   node .playdreams/scripts/telemetry-dashboard.mjs [--open] [--out <path>] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--report <report.json>] [--local]
// --from/--to (inclusive UTC days) scope the baked rows; a non-date --from is the legacy --report.
//
// Data source, in order: the central /report (owner key) which now returns rawEvents
// + rawAux + insightRows (cross-project); --from <file> renders a saved /report JSON
// (offline dev — no key needed); --local (or an unreachable/keyless central) falls
// back to THIS install's local .jsonl logs. The pure renderDashboard(dataset) and the
// two normalizers are unit-tested; fetch/arg-parse/file IO live in the CLI block.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { pathToFileURL } from "node:url";
import { classifyFailure, readCosts } from "./cost-ledger.mjs";
import { resolveHarnessVersion } from "./harness-status.mjs";
import { spawn } from "./lib/env-child.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { fetchUsage, renderUsageHtml } from "./lib/fleet-usage.mjs";
import { PROJECT_GROUPS } from "./lib/telemetry-groups.mjs";
import {
  inRange,
  parseRange,
  rangeLabel,
  rangeQuery,
  scopeReport,
} from "./lib/telemetry-range.mjs";
import { canonicalServer, classOfEvent } from "./mcp-classes.mjs";
import { COMPANION_REPLIES, HARNESS_INSIGHTS, inHarnessRepo, resolveRead } from "./paths.mjs";
import { readRuns } from "./run-log.mjs";
import { readEvents, TELEMETRY_LOG } from "./telemetry.mjs";
import { TELEMETRY_ENDPOINT } from "./telemetry-sync.mjs";

const defaultOut = () =>
  inHarnessRepo(".")
    ? nodePath.join("harness-dev", "telemetry", "dashboard.html")
    : nodePath.join(".playdreams", "var", "tracking", "telemetry-dashboard.html");

const esc = (s) =>
  String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const OBS_CAP = 320; // insight observation display cap — keeps the embedded payload lean

// ── normalizers: BOTH produce the same {events, aux, insights} raw-row shape ──
// events row: {ts, project, version, kind, engine, genre, lane, stage, server, tool,
//   ok, match, query, resultCount, hit, matched, action, gate, agent, reasonCode}
// aux row:    {ts, project, source, engine, genre, provider, model, outcome, n,
//   failReason, stage, scope, verdict}
// insight:    {ts, project, category, severity, observation}

// hit/resultCount/matched arrive from D1 json_extract as bits / ints / a JSON string;
// coerce to a stable shape (1|0|null, number|null, array) so the central and local
// paths are identical downstream.
const toBit = (v) =>
  v == null ? null : v === true || v === 1 || v === "1" || v === "true" ? 1 : 0;
const toArr = (v) => {
  if (Array.isArray(v)) return v;
  if (typeof v === "string" && v.trim().startsWith("[")) {
    try {
      const a = JSON.parse(v);
      return Array.isArray(a) ? a : [];
    } catch {
      return [];
    }
  }
  return [];
};

// From the central /report payload (rawEvents/rawAux/insightRows added to the Worker), scoped to
// `range` (an older collector ignores ?from=&to=, so scopeReport filters its raw rows here).
export function normalizeFromReport(input = {}, range = { from: "", to: "" }) {
  const report = scopeReport(input, range);
  // A raw row may stand for `n` identical events the client folded (lib/telemetry-coalesce.mjs):
  // expanded back here so every count below stays exact.
  const rawEvents = (report.rawEvents ?? []).flatMap((e) => {
    const n = Number.isInteger(e.n) && e.n > 1 ? Math.min(e.n, 100_000) : 1;
    return n === 1 ? [e] : Array(n).fill(e);
  });
  const events = rawEvents.map((e) => ({
    ts: e.ts ?? "",
    project: e.project ?? "",
    version: e.version ?? "",
    kind: e.kind ?? "",
    engine: e.engine ?? "",
    genre: e.genre ?? "",
    lane: e.lane ?? "",
    stage: e.stage ?? "",
    server: e.server == null ? null : canonicalServer(e.server),
    tool: e.tool ?? null,
    class: e.kind === "mcp" ? classOfEvent(e) : null,
    ok: e.ok ?? null,
    match: e.match ?? null,
    query: e.query ?? null,
    resultCount: e.resultCount == null ? null : Number(e.resultCount),
    hit: toBit(e.hit),
    matched: toArr(e.matched),
    action: e.action ?? null,
    gate: e.gate ?? null,
    agent: e.agent ?? null,
    reasonCode: e.reasonCode ?? null,
  }));
  const aux = (report.rawAux ?? []).map((a) => ({
    ts: a.ts ?? "",
    project: a.project ?? "",
    source: a.source ?? "",
    engine: a.engine ?? "",
    genre: a.genre ?? "",
    provider: a.provider ?? null,
    // pre-0.2 RunComfy ids were cut to their last segment (plan 1.7): tagged, never guessed back
    model: a.modelMangled ? `${a.model} (mangled)` : (a.model ?? null),
    outcome: a.outcome ?? null,
    n: a.n ?? null,
    failReason: a.failReason ?? null,
    stage: a.stage ?? null,
    scope: a.scope ?? null,
    verdict: a.verdict ?? null,
  }));
  const insights = (report.insightRows ?? []).map((i) => ({
    ts: i.ts ?? "",
    project: i.project ?? "",
    category: i.category ?? "",
    severity: i.severity ?? "",
    observation: String(i.observation ?? "").slice(0, OBS_CAP),
  }));
  // The collector returns the NEWEST rows first (so a cap drops the oldest); charts want time order.
  const byTs = (a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0);
  events.sort(byTs);
  aux.sort(byTs);
  const reportingOff = (report.reportingOff ?? []).map((p) => ({
    project: p.project ?? "",
    version: p.version ?? "",
    since: p.off_since ?? p.last_seen ?? "",
  }));
  const capped = report.rawCapped
    ? { cap: report.rawRowsCap ?? null, oldest: events[0]?.ts ?? "" }
    : null;
  // Installs far behind the current release (or of unknown version) — listed FIRST (plan 1.3).
  const outdated = (report.outdated ?? []).map((p) => ({
    project: p.project ?? "",
    version: p.version ?? "unknown",
    behind: p.behind ?? null,
    reason: p.reason ?? "",
  }));
  const latestVersion = report.latestVersion ?? null;
  return {
    events,
    aux,
    insights,
    source: "central",
    capped,
    reportingOff,
    outdated,
    latestVersion,
    // fleet usage (plan 4.3): the /usage aggregate, when fetched (or saved into a --from file)
    usage: report.usage ?? null,
    range,
  };
}

// From THIS install's local logs (fallback / installed-game projects with no key).
export function normalizeFromLocal(root = ".") {
  const project = nodePath.basename(nodePath.resolve(root));
  const version = resolveHarnessVersion(root, { git: () => null }) ?? "";
  const rd = (p) => {
    const path = resolveRead(nodePath.join(root, p));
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
  const bool = (v) => (typeof v === "boolean" ? (v ? 1 : 0) : (v ?? null));
  const events = readEvents(resolveRead(nodePath.join(root, TELEMETRY_LOG))).map((e) => ({
    ts: e.ts ?? "",
    project,
    version,
    kind: e.kind ?? "",
    engine: e.ctx?.engine ?? "",
    genre: e.ctx?.genre ?? "",
    lane: e.ctx?.lane ?? "",
    stage: e.ctx?.stage ?? "",
    server: e.server == null ? null : canonicalServer(e.server),
    tool: e.tool ?? null,
    class: e.kind === "mcp" ? classOfEvent(e) : null,
    ok: bool(e.ok),
    match: e.match ?? null,
    query: e.query ?? null,
    resultCount: e.resultCount == null ? null : Number(e.resultCount),
    hit: bool(e.hit),
    matched: Array.isArray(e.matched) ? e.matched : [],
    action: e.action ?? null,
    gate: e.gate ?? null,
    agent: e.agent ?? null,
    reasonCode: e.reasonCode ?? null,
  }));
  const costs = readCosts().map((r) => ({
    ts: r.ts ?? "",
    project,
    source: "cost",
    engine: "",
    genre: "",
    provider: r.provider ?? null,
    model: r.model ?? null,
    outcome: r.outcome ?? null,
    n: r.n ?? null,
    failReason:
      r.failReason ??
      (r.outcome && r.outcome !== "pass" && r.notes ? classifyFailure(r.notes) : null),
    stage: null,
    scope: null,
    verdict: null,
  }));
  const runs = readRuns().map((r) => ({
    ts: r.ts ?? "",
    project,
    source: "run",
    engine: "",
    genre: "",
    provider: null,
    model: r.model ?? null,
    outcome: r.outcome ?? null,
    n: null,
    failReason: null,
    stage: r.stage ?? null,
    scope: null,
    verdict: null,
  }));
  const replies = rd(COMPANION_REPLIES).map((r) => ({
    ts: r.ts ?? "",
    project,
    source: "reply",
    engine: "",
    genre: "",
    provider: null,
    model: null,
    outcome: null,
    n: null,
    failReason: null,
    stage: null,
    scope: r.scope ?? null,
    verdict: r.verdict ?? null,
  }));
  const insights = rd(HARNESS_INSIGHTS).map((i) => ({
    ts: i.ts ?? "",
    project: i.project ?? project,
    category: i.category ?? "",
    severity: i.severity ?? "",
    observation: String(i.observation ?? "").slice(0, OBS_CAP),
  }));
  return { events, aux: [...costs, ...runs, ...replies], insights, source: "local" };
}

const STYLE = `
:root{--bg:#ffffff;--fg:#1a1c1f;--muted:#5c636b;--line:#e4e6ea;--card:#f6f7f9;--accent:#3b6ea5;--accentw:#b4690e;--bad:#b3261e}
@media (prefers-color-scheme:dark){:root{--bg:#14161a;--fg:#e6e8ea;--muted:#9aa1a9;--line:#2a2e34;--card:#1b1e23;--accent:#5b9bd5;--accentw:#e0a458;--bad:#f2b8b5}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;padding:24px;max-width:960px;margin:0 auto}
header{border-bottom:1px solid var(--line);padding-bottom:16px;margin-bottom:8px}
h1{font-size:22px;margin:0 0 12px}
h2{font-size:17px;margin:28px 0 10px;padding-bottom:6px;border-bottom:1px solid var(--line)}
h3{font-size:14px;margin:18px 0 6px;color:var(--muted);font-weight:600}
.stats{display:flex;flex-wrap:wrap;gap:14px;margin-bottom:4px}
.stat{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:10px 14px;min-width:96px}
.stat .num{display:block;font-size:20px;font-weight:700}
.stat .lbl{font-size:12px;color:var(--muted)}
.controls{display:flex;flex-wrap:wrap;gap:12px 16px;align-items:center;margin-top:14px}
.presets{display:flex;flex-wrap:wrap;gap:6px}
.presets button{font:inherit;font-size:13px;padding:5px 12px;border:1px solid var(--line);background:var(--card);color:var(--fg);border-radius:6px;cursor:pointer}
.presets button:hover{border-color:var(--accent)}
.presets button.active{background:var(--accent);color:#fff;border-color:var(--accent)}
.range{display:flex;gap:12px;align-items:center;font-size:13px;color:var(--muted)}
.range input{font:inherit;font-size:13px;padding:4px 8px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--fg)}
.projects{display:flex;flex-wrap:wrap;gap:6px;align-items:center;flex-basis:100%}
.projects .plbl{font-size:12px;color:var(--muted);text-transform:uppercase;letter-spacing:.03em;margin-right:2px}
.projects button{font:inherit;font-size:12px;padding:4px 11px;border:1px solid var(--line);background:var(--card);color:var(--fg);border-radius:999px;cursor:pointer}
.projects button:hover{border-color:var(--accent)}
.allproj{font-size:12px;color:var(--muted);flex-basis:100%}
.projects button.active{background:var(--accent);color:#fff;border-color:var(--accent)}
.status{font-size:12px;color:var(--muted);flex-basis:100%;margin-top:2px}
.note{font-size:12px;color:var(--accentw);margin:6px 0 2px}
.gen{color:var(--muted);font-size:12px;margin:10px 0 0}
.sub{color:var(--muted);font-size:13px;margin:4px 0 8px}
.empty{color:var(--muted);font-style:italic;margin:4px 0}
.scroll{overflow-x:auto;-webkit-overflow-scrolling:touch}
table{border-collapse:collapse;width:100%;font-size:13px;min-width:420px}
th,td{text-align:left;padding:6px 10px;border-bottom:1px solid var(--line);white-space:nowrap;vertical-align:top}
th{color:var(--muted);font-weight:600;font-size:12px;text-transform:uppercase;letter-spacing:.03em}
td:last-child{white-space:normal}
.chart{width:100%;height:auto;display:block;background:var(--card);border:1px solid var(--line);border-radius:8px;padding:6px}
.chart .axis{fill:var(--muted);font-size:10px}
.chart .axisline{stroke:var(--line);stroke-width:1}
footer{margin-top:32px;color:var(--muted);font-size:12px;border-top:1px solid var(--line);padding-top:12px}
`;

// The in-browser app: reads the baked rows, wires the date-range control, and
// recomputes EVERY metric/chart for the selected range. Self-contained — embedded via
// clientMain.toString() so its own template literals survive un-interpolated. No
// closure over module scope (only document/window), so .toString() is safe.
function clientMain() {
  const DATA = JSON.parse(document.getElementById("tel-data").textContent);
  const events = DATA.events || [];
  const aux = DATA.aux || [];
  const insights = DATA.insights || [];
  // Generated labels (token-bench runs, scratch installs) fold into one project each, unless the
  // "list bench/scratch" toggle is on; they never count toward the projects total either way.
  const GROUPS = (DATA.groups || []).map((g) => ({ label: g.label, re: new RegExp(g.pattern) }));
  const groupOf = (label) => GROUPS.find((g) => g.re.test(label || ""));
  const allRows = [...events, ...aux, ...insights];
  for (const r of allRows) r.label = r.project;
  let showAll = false;
  function relabel() {
    for (const r of allRows) {
      const g = showAll ? null : groupOf(r.label);
      r.project = g ? g.label : r.label;
    }
  }
  relabel();
  const esc = (s) =>
    String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  const day = (ts) => (ts || "").slice(0, 10);
  const tsClean = (v) =>
    String(v == null ? "" : v)
      .replace("T", " ")
      .replace(/\..*$/, "");
  const addDays = (d, n) => {
    const t = new Date(d + "T00:00:00Z");
    t.setUTCDate(t.getUTCDate() + n);
    return t.toISOString().slice(0, 10);
  };

  const allDays = [];
  for (const r of events) if (r.ts) allDays.push(day(r.ts));
  for (const r of aux) if (r.ts) allDays.push(day(r.ts));
  for (const r of insights) if (r.ts) allDays.push(day(r.ts));
  allDays.sort();
  const minDay = allDays[0] || "2020-01-01";
  const maxDay = allDays[allDays.length - 1] || minDay;

  const fromEl = document.getElementById("from");
  const toEl = document.getElementById("to");
  const statusEl = document.getElementById("status");
  const projectsEl = document.getElementById("projects");
  const app = document.getElementById("app");
  for (const el of [fromEl, toEl]) {
    el.min = minDay;
    el.max = maxDay;
  }
  let presetLabel = "All time";

  // ── project filter (composes with the date range) ──
  const listProjects = () => [...new Set(allRows.map((r) => r.project).filter(Boolean))].sort();
  let projectList = listProjects();
  const selectedProjects = new Set(); // empty = all projects
  const projPass = (p) => selectedProjects.size === 0 || selectedProjects.has(p);
  function syncChips() {
    for (const b of projectsEl.querySelectorAll("button")) {
      const p = b.dataset.project;
      const active = p === "__all__" ? selectedProjects.size === 0 : selectedProjects.has(p);
      b.classList.toggle("active", active);
    }
  }
  function buildChips() {
    let h = '<span class="plbl">Projects</span><button data-project="__all__">All</button>';
    for (const p of projectList) h += `<button data-project="${esc(p)}">${esc(p)}</button>`;
    projectsEl.innerHTML = h;
    for (const b of projectsEl.querySelectorAll("button"))
      b.addEventListener("click", () => {
        const p = b.dataset.project;
        if (p === "__all__") selectedProjects.clear();
        else {
          if (selectedProjects.has(p)) selectedProjects.delete(p);
          else selectedProjects.add(p);
          if (selectedProjects.size === projectList.length) selectedProjects.clear();
        }
        syncChips();
        render();
      });
    syncChips();
  }

  function vBars(pairs, w = 760, h = 190) {
    if (!pairs.length) return '<p class="empty">(no data)</p>';
    const padL = 10,
      padR = 10,
      padT = 10,
      padB = 24;
    const iw = w - padL - padR,
      ih = h - padT - padB;
    const max = Math.max(1, ...pairs.map((p) => p[1]));
    const bw = iw / pairs.length,
      every = Math.ceil(pairs.length / 14);
    let s = "";
    pairs.forEach(([label, v], i) => {
      const bh = Math.max(1, (v / max) * ih);
      const x = padL + i * bw,
        y = padT + ih - bh;
      s += `<rect x="${(x + bw * 0.15).toFixed(1)}" y="${y.toFixed(1)}" width="${(bw * 0.7).toFixed(1)}" height="${bh.toFixed(1)}" rx="1" fill="var(--accent)"><title>${esc(label)}: ${v}</title></rect>`;
      if (i % every === 0)
        s += `<text x="${(x + bw / 2).toFixed(1)}" y="${h - 8}" text-anchor="middle" class="axis">${esc(String(label).slice(5))}</text>`;
    });
    const base = padT + ih;
    return `<svg viewBox="0 0 ${w} ${h}" class="chart" role="img" preserveAspectRatio="none">${s}<line x1="${padL}" y1="${base}" x2="${w - padR}" y2="${base}" class="axisline"/></svg>`;
  }
  function hBars(pairs, w = 760, barH = 22, gap = 6, labelW = 130) {
    if (!pairs.length) return '<p class="empty">(no data)</p>';
    const h = pairs.length * (barH + gap);
    const max = Math.max(1, ...pairs.map((p) => p[1]));
    const iw = w - labelW - 52;
    let s = "";
    pairs.forEach(([label, v], i) => {
      const y = i * (barH + gap),
        bw = Math.max(1, (v / max) * iw);
      s += `<text x="0" y="${(y + barH * 0.72).toFixed(1)}" class="axis">${esc(label)}</text><rect x="${labelW}" y="${y}" width="${bw.toFixed(1)}" height="${barH}" rx="2" fill="var(--accent)"/><text x="${(labelW + bw + 6).toFixed(1)}" y="${(y + barH * 0.72).toFixed(1)}" class="axis">${v}</text>`;
    });
    return `<svg viewBox="0 0 ${w} ${h}" class="chart" role="img">${s}</svg>`;
  }
  function tbl(cols, rows) {
    if (!rows.length) return '<p class="empty">(no data)</p>';
    const head = cols.map((c) => `<th>${esc(c.h)}</th>`).join("");
    const body = rows
      .map((r) => `<tr>${cols.map((c) => `<td>${esc(c.f ? c.f(r) : r[c.k])}</td>`).join("")}</tr>`)
      .join("");
    return `<div class="scroll"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
  }
  const sec = (title, inner) => `<section><h2>${title}</h2>${inner}</section>`;
  const inc = (m, k, by = 1) => m.set(k, (m.get(k) || 0) + by);

  function render() {
    let from = fromEl.value || minDay;
    let to = toEl.value || maxDay;
    if (from > to) {
      const t = from;
      from = to;
      to = t;
    }
    const inR = (ts) => {
      const d = day(ts);
      return d && d >= from && d <= to;
    };
    const fev = events.filter((e) => inR(e.ts) && projPass(e.project));
    const fax = aux.filter((a) => inR(a.ts) && projPass(a.project));
    const fin = insights.filter((i) => inR(i.ts) && projPass(i.project));

    // ── header stats ──
    const projects = new Set(
      fev.filter((e) => e.project && !groupOf(e.label)).map((e) => e.project),
    );
    const activeDays = new Set(fev.map((e) => day(e.ts)).filter(Boolean));
    const stats =
      `<div class="stats">` +
      `<div class="stat"><span class="num">${fev.length}</span><span class="lbl">events</span></div>` +
      `<div class="stat"><span class="num">${projects.size}</span><span class="lbl">projects</span></div>` +
      `<div class="stat"><span class="num">${activeDays.size}</span><span class="lbl">active days</span></div>` +
      `<div class="stat"><span class="num">${fin.length}</span><span class="lbl">insights</span></div>` +
      `</div>`;

    // ── adoption (events per day) ──
    const perDay = new Map();
    for (const e of fev) if (e.ts) inc(perDay, day(e.ts));
    const dayPairs = [...perDay.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
    const adoption = sec(
      "Adoption",
      `<p class="sub">Events per day</p>${vBars(dayPairs)}<p class="sub">${projects.size} project(s) seen across ${activeDays.size} active day(s).</p>`,
    );

    // ── per-project ──
    const proj = new Map();
    for (const e of fev) {
      const k = e.project || "(unknown)";
      if (!proj.has(k))
        proj.set(k, {
          n: 0,
          days: new Set(),
          first: "",
          last: "",
          engines: new Set(),
          version: "",
          vts: "",
          ins: 0,
        });
      const p = proj.get(k);
      p.n++;
      if (e.engine) p.engines.add(e.engine);
      if (e.version && e.ts >= p.vts) {
        p.version = e.version;
        p.vts = e.ts;
      }
      if (e.ts) {
        p.days.add(day(e.ts));
        if (!p.first || e.ts < p.first) p.first = e.ts;
        if (e.ts > p.last) p.last = e.ts;
      }
    }
    for (const i of fin)
      if (proj.has(i.project || "(unknown)")) proj.get(i.project || "(unknown)").ins++;
    const perProject = sec(
      "Per-project",
      tbl(
        [
          { h: "Project", f: (r) => r.k },
          { h: "Engine", f: (r) => [...r.engines].join("/") || "-" },
          { h: "Version", f: (r) => r.version || "-" },
          { h: "Events", f: (r) => r.n },
          { h: "Active days", f: (r) => r.days.size },
          { h: "Insights", f: (r) => r.ins },
          { h: "First seen", f: (r) => tsClean(r.first) },
          { h: "Last seen", f: (r) => tsClean(r.last) },
        ],
        [...proj.entries()].map(([k, v]) => ({ k, ...v })).sort((a, b) => b.n - a.n),
      ),
    );

    // ── per-version ──
    const ver = new Map();
    for (const e of fev) inc(ver, e.version || "");
    const perVersion = sec(
      "Per-version",
      tbl(
        [
          { h: "Harness version", f: (r) => r[0] || "(unstamped)" },
          { h: "Events", f: (r) => r[1] },
        ],
        [...ver.entries()].sort((a, b) => b[1] - a[1]),
      ),
    );

    // ── event kinds ──
    const kind = new Map();
    for (const e of fev) inc(kind, e.kind || "(none)");
    const kinds = sec("Event kinds", hBars([...kind.entries()].sort((a, b) => b[1] - a[1])));

    // ── friction & errors ──
    const mcp = new Map();
    for (const e of fev)
      if (e.kind === "mcp" && e.server != null && e.class !== "tooling") {
        const k = `${e.engine || ""}|${e.server}`;
        if (!mcp.has(k)) mcp.set(k, { engine: e.engine || "", server: e.server, calls: 0, err: 0 });
        const m = mcp.get(k);
        m.calls++;
        if (e.ok === 0) m.err++;
      }
    const mcpTbl = tbl(
      [
        { h: "Engine", k: "engine" },
        { h: "Server", k: "server" },
        { h: "Calls", k: "calls" },
        { h: "Err", k: "err" },
        { h: "Err%", f: (r) => (r.calls ? Math.round((100 * r.err) / r.calls) + "%" : "-") },
      ],
      [...mcp.values()].sort((a, b) => b.calls - a.calls),
    );

    const gaps = new Map();
    for (const e of fev)
      if (
        e.kind === "mcp" &&
        e.class !== "tooling" &&
        (e.match === "none" || e.match === "partial")
      ) {
        const k = `${e.server || ""}|${e.tool || ""}|${e.match}`;
        if (!gaps.has(k))
          gaps.set(k, { server: e.server || "", tool: e.tool || "", match: e.match, n: 0 });
        gaps.get(k).n++;
      }
    const gapsTbl = tbl(
      [
        { h: "Server", k: "server" },
        { h: "Tool", k: "tool" },
        { h: "Verdict", k: "match" },
        { h: "n", k: "n" },
      ],
      [...gaps.values()].sort((a, b) =>
        a.match === b.match ? b.n - a.n : a.match === "none" ? -1 : 1,
      ),
    );

    const hg = new Map();
    for (const e of fev)
      if (e.kind === "hookgate" && e.action === "block") inc(hg, e.gate || "(none)");
    const hgTbl = tbl(
      [
        { h: "Gate", f: (r) => r[0] },
        { h: "Blocks", f: (r) => r[1] },
      ],
      [...hg.entries()].sort((a, b) => b[1] - a[1]),
    );

    const art = new Map();
    for (const a of fax)
      if (a.source === "cost" && a.failReason != null) {
        const k = `${a.genre || ""}|${a.provider || ""}|${a.failReason}`;
        if (!art.has(k))
          art.set(k, {
            genre: a.genre || "",
            provider: a.provider || "",
            reason: a.failReason,
            n: 0,
          });
        art.get(k).n++;
      }
    const artTbl = tbl(
      [
        { h: "Genre", k: "genre" },
        { h: "Provider", k: "provider" },
        { h: "Reason", k: "reason" },
        { h: "n", k: "n" },
      ],
      [...art.values()].sort((a, b) => b.n - a.n),
    );

    const ag = new Map();
    for (const e of fev)
      if (e.kind === "agent" && e.reasonCode) {
        const k = `${e.agent || ""}|${e.reasonCode}`;
        if (!ag.has(k)) ag.set(k, { agent: e.agent || "", reason: e.reasonCode, n: 0 });
        ag.get(k).n++;
      }
    const agTbl = tbl(
      [
        { h: "Agent", k: "agent" },
        { h: "Reason", k: "reason" },
        { h: "n", k: "n" },
      ],
      [...ag.values()].sort((a, b) => b.n - a.n),
    );

    const friction = sec(
      "Friction &amp; errors",
      `<h3>MCP calls &amp; errors (game servers; tooling excluded)</h3>${mcpTbl}<h3>Recipe / knowledge gaps (none &amp; partial verdicts)</h3>${gapsTbl}<h3>Hook-gate blocks</h3>${hgTbl}<h3>Image-gen failures</h3>${artTbl}<h3>Agent rework (reason codes)</h3>${agTbl}`,
    );

    // ── godot recipe & search deep-dive (pd-godot-engineering MCP; old names fold in at normalisation) ──
    const GGE = "pd-godot-engineering";
    const RECIPE_TOOLS = ["search_recipes", "get_system_recipe", "search_addons"];
    const rec = new Map(); // tool -> {calls, direct, partial, none}
    const failed = new Map(); // tool|query -> {tool, query, n} for match=none
    const recHit = new Map(); // query -> {query, matched:Set, n} for resolved searches
    for (const e of fev) {
      if (e.server !== GGE || !e.tool) continue;
      if (!rec.has(e.tool))
        rec.set(e.tool, { tool: e.tool, calls: 0, direct: 0, partial: 0, none: 0 });
      const r = rec.get(e.tool);
      if (e.ok !== null) r.calls++;
      if (e.match === "direct") r.direct++;
      else if (e.match === "partial") r.partial++;
      else if (e.match === "none") {
        r.none++;
        const q = e.query || "(query not captured)";
        const k = `${e.tool}|${q}`;
        if (!failed.has(k)) failed.set(k, { tool: e.tool, query: q, n: 0 });
        failed.get(k).n++;
      }
      // resolved search (verdict direct/partial OR a captured hit) — what recipe answered.
      if (e.match === "direct" || e.match === "partial" || e.hit === 1) {
        const q = e.query || "(query not captured)";
        if (!recHit.has(q)) recHit.set(q, { query: q, matched: new Set(), n: 0 });
        const h = recHit.get(q);
        h.n++;
        if (Array.isArray(e.matched)) for (const m of e.matched) h.matched.add(m);
      }
    }
    const recRows = [...rec.values()]
      .filter((r) => RECIPE_TOOLS.includes(r.tool) || r.direct || r.partial || r.none)
      .sort((a, b) => b.none - a.none || b.calls - a.calls);
    const resolvedPct = (r) => {
      const v = r.direct + r.partial + r.none;
      return v ? `${Math.round((100 * (r.direct + r.partial)) / v)}%` : "-";
    };
    const recHitRows = [...recHit.values()]
      .map((h) => ({ query: h.query, matched: [...h.matched].join(", ") || "—", n: h.n }))
      .sort((a, b) => b.n - a.n);
    const recipeSec = sec(
      "Godot recipe &amp; search",
      `<p class="sub">Calls to the <code>pd-godot-engineering</code> server + recipe-match verdicts (search_recipes / get_system_recipe / search_addons).</p>` +
        `<h3>Recipe / search tools</h3>` +
        tbl(
          [
            { h: "Tool", k: "tool" },
            { h: "Calls", k: "calls" },
            { h: "✓ direct", k: "direct" },
            { h: "~ partial", k: "partial" },
            { h: "✗ none", k: "none" },
            { h: "Resolved%", f: resolvedPct },
          ],
          recRows,
        ) +
        `<h3>Failed searches (match=none) &mdash; recipe gaps to fill next, by query</h3>` +
        tbl(
          [
            { h: "Tool", k: "tool" },
            { h: "Query", k: "query" },
            { h: "n", k: "n" },
          ],
          [...failed.values()].sort((a, b) => b.n - a.n),
        ) +
        `<h3>Resolved searches &mdash; query &rarr; matched recipe(s)</h3>` +
        tbl(
          [
            { h: "Query", k: "query" },
            { h: "Matched recipe(s)", k: "matched" },
            { h: "n", k: "n" },
          ],
          recHitRows,
        ) +
        `<p class="note">Query text + matched-recipe id are captured from this deploy onward &mdash; earlier calls have no query, shown as &ldquo;(query not captured)&rdquo;. The view fills in going forward.</p>`,
    );

    // ── asset-bank search deep-dive (pd-asset-bank MCP; old names fold in at normalisation) ──
    // Which queries returned assets vs which returned nothing — the no-result list is
    // the "assets to source/add next" backlog. hit: 1 = returned assets, 0 = empty.
    const AB = "pd-asset-bank";
    const AB_SEARCH_TOOLS = ["search_assets", "browse_packs"];
    let abTotal = 0;
    let abWith = 0;
    let abNo = 0;
    let abUnknown = 0;
    const abNoQ = new Map(); // query -> count (hit === 0)
    const abTopQ = new Map(); // query -> count (any search carrying a query)
    const abMatched = new Map(); // matched asset/pack -> count
    for (const e of fev) {
      if (e.server !== AB || !e.tool || !AB_SEARCH_TOOLS.includes(e.tool)) continue;
      abTotal++;
      if (e.hit === 1) abWith++;
      else if (e.hit === 0) abNo++;
      else abUnknown++;
      const q = e.query == null || e.query === "" ? null : e.query;
      if (q) inc(abTopQ, q);
      if (e.hit === 0 && q) inc(abNoQ, q);
      if (Array.isArray(e.matched)) for (const m of e.matched) inc(abMatched, m);
    }
    const abNoRows = [...abNoQ.entries()]
      .map(([query, n]) => ({ query, n }))
      .sort((a, b) => b.n - a.n);
    const abTopRows = [...abTopQ.entries()]
      .map(([query, n]) => ({ query, n }))
      .sort((a, b) => b.n - a.n)
      .slice(0, 25);
    const abMatchedRows = [...abMatched.entries()]
      .map(([asset, n]) => ({ asset, n }))
      .sort((a, b) => b.n - a.n)
      .slice(0, 25);
    const assetSec = sec(
      "Asset-bank search",
      `<p class="sub">Searches against the <code>pd-asset-bank</code> server (search_assets / browse_packs) &mdash; ${abTotal} in range: ${abWith} returned assets, ${abNo} returned nothing${abUnknown ? `, ${abUnknown} not captured` : ""}.</p>` +
        `<div class="stats">` +
        `<div class="stat"><span class="num">${abTotal}</span><span class="lbl">searches</span></div>` +
        `<div class="stat"><span class="num">${abWith}</span><span class="lbl">with results</span></div>` +
        `<div class="stat"><span class="num">${abNo}</span><span class="lbl">no result</span></div>` +
        `</div>` +
        `<h3>No-result searches &mdash; assets to source next, by query</h3>` +
        tbl(
          [
            { h: "Query", k: "query" },
            { h: "n", k: "n" },
          ],
          abNoRows,
        ) +
        `<h3>Top queries</h3>` +
        tbl(
          [
            { h: "Query", k: "query" },
            { h: "n", k: "n" },
          ],
          abTopRows,
        ) +
        `<h3>Top matched assets / packs</h3>` +
        tbl(
          [
            { h: "Asset / pack", k: "asset" },
            { h: "n", k: "n" },
          ],
          abMatchedRows,
        ) +
        `<p class="note">Query text + result counts are captured from this deploy onward &mdash; earlier asset-bank calls have no query/result and are excluded here. The view fills in going forward.</p>`,
    );

    // ── image generation by backend (cost-ledger successes, not just failures) ──
    const BACKEND = (p) =>
      ({
        openai: "gpt-image (OpenAI)",
        google: "nano-banana (Gemini)",
        runcomfy: "comfy (RunComfy)",
        "comfyui-local": "comfy (local)",
      })[p] ||
      p ||
      "(unknown)";
    const img = new Map(); // provider|model -> {backend, model, gen, fail, images}
    for (const a of fax)
      if (a.source === "cost") {
        const k = `${a.provider || ""}|${a.model || ""}`;
        if (!img.has(k))
          img.set(k, {
            backend: BACKEND(a.provider),
            model: a.model || "(default)",
            gen: 0,
            fail: 0,
            images: 0,
          });
        const r = img.get(k);
        if (a.outcome === "fail") r.fail++;
        else {
          r.gen++;
          r.images += Number(a.n) || 1;
        }
      }
    const imgRows = [...img.values()].sort((a, b) => b.images - a.images);
    const totalImgs = imgRows.reduce((s, r) => s + r.images, 0);
    const imageSec = sec(
      "Image generation",
      `<p class="sub">Images generated per tool/backend (jen-generate / cost-ledger) &mdash; ${totalImgs} generated in range.</p>` +
        tbl(
          [
            { h: "Backend", k: "backend" },
            { h: "Model", k: "model" },
            { h: "Generated", k: "gen" },
            { h: "Failed", k: "fail" },
            { h: "Images", k: "images" },
          ],
          imgRows,
        ),
    );

    // ── work by stage (model-runs) ──
    const stage = new Map();
    for (const a of fax) if (a.source === "run") inc(stage, a.stage || "(unstaged)");
    const usage = sec(
      "Work by stage",
      tbl(
        [
          { h: "Stage", f: (r) => r[0] },
          { h: "Dispatches", f: (r) => r[1] },
        ],
        [...stage.entries()].sort((a, b) => b[1] - a[1]),
      ),
    );

    // ── companion usage (inbox replies by channel + project) ──
    const chanOf = (scope) => {
      const s = String(scope || "").toLowerCase();
      if (s.includes("art")) return "art";
      if (s.includes("design")) return "design";
      if (s.includes("build")) return "build";
      if (s.startsWith("session:")) return "session";
      return "other";
    };
    const chanMap = new Map(); // channel -> {channel, replies, used, comment}
    const cprojMap = new Map(); // project -> replies
    let usedTotal = 0;
    let commentTotal = 0;
    for (const a of fax)
      if (a.source === "reply") {
        const ch = chanOf(a.scope);
        if (!chanMap.has(ch)) chanMap.set(ch, { channel: ch, replies: 0, used: 0, comment: 0 });
        const c = chanMap.get(ch);
        c.replies++;
        if (a.verdict && a.verdict !== "") {
          c.used++;
          usedTotal++;
        } else {
          c.comment++;
          commentTotal++;
        }
        inc(cprojMap, a.project || "(unknown)");
      }
    const totalReplies = usedTotal + commentTotal;
    const companion = sec(
      "Companion usage",
      `<p class="sub">${totalReplies} inbox repl${totalReplies === 1 ? "y" : "ies"} in range &mdash; ${usedTotal} used a structured option, ${commentTotal} free-text.</p>` +
        `<h3>Replies by channel</h3>` +
        tbl(
          [
            { h: "Channel", k: "channel" },
            { h: "Replies", k: "replies" },
            { h: "Used option", k: "used" },
            { h: "Comment-only", k: "comment" },
          ],
          [...chanMap.values()].sort((a, b) => b.replies - a.replies),
        ) +
        `<h3>Replies by project</h3>` +
        tbl(
          [
            { h: "Project", f: (r) => r[0] },
            { h: "Replies", f: (r) => r[1] },
          ],
          [...cprojMap.entries()].sort((a, b) => b[1] - a[1]),
        ) +
        `<p class="note">Only companion INBOX replies are logged centrally. Pages published, --notify events, and rounds presented (decisions) are not yet tracked &mdash; see telemetry-backlog.md.</p>`,
    );

    // ── insights feed ──
    const insightsSec = sec(
      "Insights feed",
      tbl(
        [
          { h: "Project", k: "project" },
          { h: "Category", k: "category" },
          { h: "Sev", f: (r) => r.severity || "info" },
          { h: "Observation", k: "observation" },
        ],
        [...fin].sort((a, b) => (a.ts < b.ts ? 1 : -1)),
      ),
    );

    app.innerHTML =
      stats +
      adoption +
      perProject +
      perVersion +
      kinds +
      friction +
      recipeSec +
      assetSec +
      imageSec +
      usage +
      companion +
      insightsSec;
    const projLabel =
      selectedProjects.size === 0 ? "all projects" : [...selectedProjects].sort().join(", ");
    statusEl.textContent = `Showing ${from} → ${to} · ${presetLabel} · ${projLabel} · ${fev.length} event${fev.length === 1 ? "" : "s"} in range`;
  }

  function setPreset(key, label, btn) {
    if (key === "all") {
      fromEl.value = minDay;
      toEl.value = maxDay;
    } else if (key === "month") {
      fromEl.value = maxDay.slice(0, 7) + "-01" < minDay ? minDay : maxDay.slice(0, 7) + "-01";
      toEl.value = maxDay;
    } else {
      const f = addDays(maxDay, -(Number(key) - 1));
      fromEl.value = f < minDay ? minDay : f;
      toEl.value = maxDay;
    }
    presetLabel = label;
    for (const b of document.querySelectorAll(".presets button")) b.classList.remove("active");
    if (btn) btn.classList.add("active");
    render();
  }

  for (const btn of document.querySelectorAll(".presets button"))
    btn.addEventListener("click", () => setPreset(btn.dataset.preset, btn.textContent, btn));
  for (const el of [fromEl, toEl])
    el.addEventListener("change", () => {
      presetLabel = "Custom";
      for (const b of document.querySelectorAll(".presets button")) b.classList.remove("active");
      render();
    });

  const allProjectsEl = document.getElementById("all-projects");
  allProjectsEl.addEventListener("change", () => {
    showAll = !!allProjectsEl.checked;
    relabel();
    projectList = listProjects();
    selectedProjects.clear();
    buildChips();
    render();
  });

  // Build the project chips (default = all projects), then default the range to All time.
  buildChips();
  const allBtn = document.querySelector('.presets button[data-preset="all"]');
  setPreset("all", "All time", allBtn);
}

// Header notices: a capped raw-row window (older rows are not in this page), and the projects whose
// reporting is switched off (they send a status ping, never rows — listed so they never just vanish).
export function statusNotices(dataset = {}) {
  const out = [];
  // First: who reports from old code — their numbers describe a harness that no longer exists.
  const old = dataset.outdated ?? [];
  if (old.length)
    out.push(
      `<p class="gen notice">outdated (${old.length}; current v${esc(dataset.latestVersion ?? "?")}): ${old.map((p) => `${esc(p.project)} (${p.reason === "unknown" ? "version unknown" : `v${esc(p.version)}, ${esc(String(p.behind))} minor behind`})`).join(", ")}</p>`,
    );
  if (dataset.capped)
    out.push(
      `<p class="gen notice">capped: only the newest ${esc(String(dataset.capped.cap ?? ""))} raw rows per table are included (from ${esc(dataset.capped.oldest || "?")}); older activity is missing from every chart.</p>`,
    );
  const off = dataset.reportingOff ?? [];
  if (off.length)
    out.push(
      `<p class="gen notice">reporting off (${off.length}): ${off.map((p) => `${esc(p.project)} (v${esc(p.version)}, since ${esc(String(p.since).slice(0, 10))})`).join(", ")}</p>`,
    );
  return out.join("\n");
}

// Pure: normalized dataset -> full self-contained HTML string. opts.generatedAt is an
// ISO string (kept out of the pure core so tests are deterministic).
export function renderDashboard(dataset = {}, opts = {}) {
  const data = {
    events: dataset.events ?? [],
    aux: dataset.aux ?? [],
    insights: dataset.insights ?? [],
    groups: PROJECT_GROUPS,
  };
  const generatedAt = opts.generatedAt ?? "";
  const source = dataset.source ?? "";
  const rows = data.events.length + data.aux.length + data.insights.length;
  // Embed as inert JSON; neutralize any "<" so a value can never close the script tag.
  const json = JSON.stringify(data).replaceAll("<", "\\u003c");
  const srcLabel =
    source === "central"
      ? "central telemetry (cross-project)"
      : source === "local"
        ? "local telemetry (this install)"
        : "telemetry snapshot";

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>PlayDreams harness — usage</title>
<style>${STYLE}</style></head>
<body>
<header>
  <h1>PlayDreams harness &mdash; usage</h1>
  <div class="controls">
    <div class="presets">
      <button data-preset="7">Last 7 days</button>
      <button data-preset="30">Last 30 days</button>
      <button data-preset="month">This month</button>
      <button data-preset="all">All time</button>
    </div>
    <div class="range">
      <label>From <input type="date" id="from"/></label>
      <label>To <input type="date" id="to"/></label>
    </div>
    <div class="projects" id="projects"></div>
    <label class="allproj"><input type="checkbox" id="all-projects"/> list bench runs and scratch installs one by one</label>
    <div class="status" id="status"></div>
  </div>
  <p class="gen">generated ${esc(generatedAt) || "—"} &middot; ${esc(srcLabel)} &middot; ${rows} rows baked in &middot; ${esc(rangeLabel(dataset.range))}</p>
${statusNotices(dataset)}
</header>
${renderUsageHtml(dataset.usage)}
<main id="app"></main>
<footer>Self-contained snapshot &mdash; every metric recomputes in-browser for the chosen date range. Regenerate with <code>telemetry-dashboard.mjs</code>. Blank version = rows ingested before version-stamping shipped.</footer>
<script type="application/json" id="tel-data">${json}</script>
<script>(${clientMain.toString()})();</script>
</body></html>`;
}

// ── CLI (fetch / args / file IO — kept out of the pure core) ──
// --from is a date when it looks like one (a malformed date then throws); otherwise the legacy
// saved-report path, now also --report. Throws on a bad date or from > to.
export function parseArgs(argv) {
  const out = { open: false, out: defaultOut(), report: "", local: false };
  const dated = [...argv];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--open") out.open = true;
    else if (argv[i] === "--out") out.out = argv[++i];
    else if (argv[i] === "--report") out.report = argv[++i];
    else if (argv[i] === "--from" && !/^\d{4}-/.test(String(argv[i + 1] ?? ""))) {
      out.report = argv[++i];
      dated.splice(dated.indexOf("--from"), 2);
    } else if (argv[i] === "--local") out.local = true;
  }
  out.range = parseRange(dated);
  return out;
}

async function fetchReport(range) {
  const env = loadEnvOrExit(".", { ...process.env });
  const token = env.HARNESS_TELEMETRY_REPORT_KEY;
  if (!token) throw new Error("no HARNESS_TELEMETRY_REPORT_KEY");
  const res = await fetch(
    `${TELEMETRY_ENDPOINT.replace(/\/ingest\/?$/, "/report")}${rangeQuery(range)}`,
    {
      headers: { authorization: `Bearer ${token}` },
    },
  );
  if (!res.ok) throw new Error(`central /report query failed: HTTP ${res.status}`);
  const report = await res.json();
  // The fleet usage section is additive: a collector without /usage yet still renders the rest.
  try {
    report.usage = await fetchUsage({ endpoint: TELEMETRY_ENDPOINT, token, ...range });
  } catch (e) {
    console.error(`[dashboard] fleet usage unavailable (${e.message}); section omitted.`);
  }
  return report;
}

function openInBrowser(file) {
  const p = nodePath.resolve(file);
  const [cmd, args] =
    process.platform === "win32"
      ? ["cmd", ["/c", "start", "", p]]
      : process.platform === "darwin"
        ? ["open", [p]]
        : ["xdg-open", [p]];
  try {
    spawn(cmd, args, { detached: true, stdio: "ignore" }).unref();
  } catch (e) {
    console.error(`[dashboard] could not open the browser automatically: ${e.message}`);
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`[dashboard] ${e.message}`);
    process.exit(1);
  }
  let dataset;
  if (args.report) {
    dataset = normalizeFromReport(JSON.parse(nodeFs.readFileSync(args.report, "utf8")), args.range);
  } else if (args.local) {
    dataset = normalizeFromLocal(".");
  } else {
    try {
      dataset = normalizeFromReport(await fetchReport(args.range), args.range);
    } catch (e) {
      console.error(`[dashboard] central unavailable (${e.message}); falling back to local logs.`);
      dataset = normalizeFromLocal(".");
    }
  }
  if (dataset.source === "local") {
    const keep = (rows) => rows.filter((r) => inRange(r.ts, args.range));
    Object.assign(dataset, {
      events: keep(dataset.events),
      aux: keep(dataset.aux),
      insights: keep(dataset.insights),
      range: args.range,
    });
  }
  const html = renderDashboard(dataset, { generatedAt: new Date().toISOString() });
  const outPath = nodePath.resolve(args.out);
  nodeFs.mkdirSync(nodePath.dirname(outPath), { recursive: true });
  nodeFs.writeFileSync(outPath, html);
  console.log(
    `[dashboard] wrote ${outPath} (${html.length} bytes; ${dataset.events.length} events, ${dataset.aux.length} aux, ${dataset.insights.length} insights; source=${dataset.source})`,
  );
  if (args.open) openInBrowser(outPath);
}
