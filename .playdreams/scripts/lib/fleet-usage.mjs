// Fleet usage report (plan 2026-10-23, step 4.3): the owner's ONE answer page for "how is the
// harness used, and where can it improve". Reads the collector's GET /usage aggregate (server-side
// GROUP BYs over a date range — no raw-row cap) and renders it as text (`telemetry-report.mjs
// --central --usage`) or as a static dashboard section (telemetry-dashboard.mjs). No section is
// grouped by project, and `via` values outside the known vocabulary are listed, never dropped.
import { table } from "../telemetry-report.mjs";

export const VIA_SECTIONS = [
  ["skill", "Skills"],
  ["command", "Commands"],
  ["script", "Scripts"],
  ["pipeline", "Pipelines"],
];
export const TOP_N = 15;

const pct = (n, d) => (d ? `${Math.round((100 * n) / d)}%` : "-");
const usd = (n) => `$${Number(n || 0).toFixed(2)}`;
const ms = (v) => (v == null ? "-" : v < 1000 ? `${Math.round(v)}ms` : `${(v / 1000).toFixed(1)}s`);

/** Pivot the /usage payload into per-section rows with totals. Pure. */
export function summarizeUsage(p = {}) {
  const known = p.knownVia ?? VIA_SECTIONS.map(([v]) => v);
  const tools = new Map(); // via|name -> row
  for (const r of p.toolRuns ?? []) {
    const k = `${r.via}|${r.name}`;
    if (!tools.has(k))
      tools.set(k, {
        via: r.via,
        name: r.name || "(unnamed)",
        runs: 0,
        ok: 0,
        fail: 0,
        // A verdict CLI's intended "no" vs its instrument failing (lib/verdict-outcome.mjs, 2.2).
        verdictNo: 0,
        toolFailed: 0,
        other: 0,
        msSum: 0,
        msN: 0,
      });
    const t = tools.get(k);
    const n = Number(r.n) || 0;
    t.runs += n;
    if (r.outcome === "ok") t.ok += n;
    else if (r.outcome === "fail") t.fail += n;
    else if (r.outcome === "verdict-no") t.verdictNo += n;
    else if (r.outcome === "tool-failed") t.toolFailed += n;
    else t.other += n;
    if (r.avgMs != null) {
      t.msSum += Number(r.avgMs) * n;
      t.msN += n;
    }
  }
  const rows = [...tools.values()].map((t) => ({ ...t, avgMs: t.msN ? t.msSum / t.msN : null }));
  const byRuns = (a, b) => b.runs - a.runs || b.fail - a.fail || (a.name < b.name ? -1 : 1);
  const sections = VIA_SECTIONS.map(([via, title]) => {
    const list = rows.filter((r) => r.via === via).sort(byRuns);
    return {
      via,
      title,
      rows: list,
      runs: list.reduce((s, r) => s + r.runs, 0),
      fail: list.reduce((s, r) => s + r.fail, 0),
      verdictNo: list.reduce((s, r) => s + r.verdictNo, 0),
      toolFailed: list.reduce((s, r) => s + r.toolFailed, 0),
    };
  });
  const unknownRows = rows.filter((r) => !known.includes(r.via)).sort(byRuns);
  const models = new Map(); // media|provider|model -> row
  for (const c of p.costs ?? []) {
    const media = c.operation === "video" ? "video" : "image";
    const k = `${media}|${c.provider}|${c.model}`;
    if (!models.has(k))
      models.set(k, {
        media,
        provider: c.provider || "(unknown)",
        model: c.model || "(default)",
        charges: 0,
        pass: 0,
        fail: 0,
        other: 0,
        usd: 0,
        unpriced: 0,
      });
    const m = models.get(k);
    const n = Number(c.charges) || 0;
    m.charges += n;
    if (c.outcome === "pass") m.pass += n;
    else if (c.outcome === "fail") m.fail += n;
    else m.other += n;
    m.usd += Number(c.usd) || 0;
    m.unpriced += Number(c.unpriced) || 0;
  }
  const modelRows = [...models.values()].sort((a, b) => b.usd - a.usd || b.charges - a.charges);
  const sum = (k) => modelRows.reduce((s, r) => s + r[k], 0);
  return {
    range: p.range ?? { from: "", to: "" },
    sections,
    unknownVia: p.unknownVia ?? [],
    unknownRows,
    failReasons: p.failReasons ?? [],
    models: modelRows,
    spend: {
      usd: sum("usd"),
      charges: sum("charges"),
      pass: sum("pass"),
      unpriced: sum("unpriced"),
    },
    toolGaps: p.toolGaps ?? [],
  };
}

const rangeLabel = ({ from, to }) =>
  from || to ? `${from || "start"} .. ${to || "today"}` : "all time";
const toolCells = (r) => [
  r.name,
  r.runs,
  r.ok,
  r.fail,
  r.verdictNo,
  r.toolFailed,
  r.other,
  pct(r.fail, r.runs),
  pct(r.verdictNo, r.runs),
  pct(r.toolFailed, r.runs),
  ms(r.avgMs),
];
const TOOL_HEAD = [
  "name",
  "runs",
  "ok",
  "fail",
  "no",
  "tool-fail",
  "other",
  "fail%",
  "no%",
  "tool-fail%",
  "avg",
];
// The two verdict-CLI rates, only for a section that has either (an intended no is not a failure).
const verdictRates = (sec) =>
  sec.verdictNo || sec.toolFailed
    ? `, verdict-no ${pct(sec.verdictNo, sec.runs)}, tool-failed ${pct(sec.toolFailed, sec.runs)}`
    : "";

/** Text for `telemetry-report.mjs --central --usage`. Pure. */
export function renderUsageText(payload) {
  const s = summarizeUsage(payload);
  const out = [
    `FLEET USAGE — ${rangeLabel(s.range)} (server-side aggregate across every install; no per-project breakdown)`,
  ];
  for (const sec of s.sections) {
    out.push(
      `\n${sec.title.toUpperCase()} — ${sec.rows.length} name(s), ${sec.runs} run(s), fail rate ${pct(sec.fail, sec.runs)}${verdictRates(sec)}`,
    );
    if (!sec.rows.length) out.push("  (none recorded)");
    else {
      out.push(table(TOOL_HEAD, sec.rows.slice(0, TOP_N).map(toolCells)));
      if (sec.rows.length > TOP_N) out.push(`  +${sec.rows.length - TOP_N} more`);
    }
  }
  if (s.unknownVia.length) {
    out.push(
      `\nUNKNOWN via — ${s.unknownVia.length} value(s) outside ${VIA_SECTIONS.map(([v]) => v).join("|")} (listed, not hidden):`,
    );
    out.push(
      table(
        ["via", ...TOOL_HEAD],
        s.unknownRows.map((r) => [r.via || "(none)", ...toolCells(r)]),
      ),
    );
  } else out.push("\nunknown via: none");
  if (s.failReasons.length) {
    out.push("\nTOP FAIL REASONS");
    out.push(
      table(
        ["via", "name", "reason", "n"],
        s.failReasons
          .slice(0, TOP_N)
          .map((r) => [r.via || "(none)", r.name, r.reason || "(none)", r.n]),
      ),
    );
  }
  const sp = s.spend;
  out.push(
    `\nIMAGE / VIDEO MODELS — ${sp.charges} charge(s), success ${pct(sp.pass, sp.charges)}, spend ${usd(sp.usd)} (each charge once)`,
  );
  if (sp.unpriced) out.push(`UNPRICED: ${sp.unpriced} charge(s) — the spend is a lower bound`);
  if (!s.models.length) out.push("  (none recorded)");
  else
    out.push(
      table(
        ["media", "provider", "model", "charges", "pass", "fail", "other", "success%", "spend"],
        s.models.map((m) => [
          m.media,
          m.provider,
          m.model,
          m.charges,
          m.pass,
          m.fail,
          m.other,
          pct(m.pass, m.charges),
          usd(m.usd),
        ]),
      ),
    );
  out.push(`\nOPEN TOOL-GAP INSIGHTS — ${s.toolGaps.length}`);
  if (!s.toolGaps.length) out.push("  (none open)");
  else
    out.push(
      table(
        ["n", "last seen", "sev", "observation"],
        s.toolGaps.map((g) => [
          g.n,
          String(g.lastSeen ?? "").slice(0, 10),
          g.severity || "info",
          String(g.observation ?? "")
            .replace(/\s+/g, " ")
            .slice(0, 90),
        ]),
      ),
    );
  return out.join("\n");
}

const esc = (v) =>
  String(v ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const htmlTable = (head, rows) =>
  rows.length
    ? `<div class="scroll"><table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows
        .map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`)
        .join("")}</tbody></table></div>`
    : '<p class="empty">(none recorded)</p>';

/** Static dashboard section (the aggregate is fixed at generation time, not range-filtered). */
export function renderUsageHtml(payload) {
  if (!payload) return "";
  const s = summarizeUsage(payload);
  const parts = [
    `<p class="sub">Server-side aggregate across every install, ${esc(rangeLabel(s.range))}. No per-project breakdown; the date controls above do not filter this section.</p>`,
  ];
  for (const sec of s.sections)
    parts.push(
      `<h3>${esc(sec.title)} &mdash; ${sec.runs} run(s), fail rate ${pct(sec.fail, sec.runs)}${esc(verdictRates(sec))}</h3>`,
      htmlTable(TOOL_HEAD, sec.rows.slice(0, TOP_N).map(toolCells)),
    );
  parts.push(
    `<h3>Unknown <code>via</code> values &mdash; ${s.unknownVia.length}</h3>`,
    htmlTable(
      ["via", ...TOOL_HEAD],
      s.unknownRows.map((r) => [r.via || "(none)", ...toolCells(r)]),
    ),
  );
  const sp = s.spend;
  parts.push(
    `<h3>Image / video models &mdash; ${sp.charges} charge(s), success ${pct(sp.pass, sp.charges)}, spend ${usd(sp.usd)}${sp.unpriced ? ` (${sp.unpriced} unpriced: lower bound)` : ""}</h3>`,
    htmlTable(
      ["Media", "Provider", "Model", "Charges", "Pass", "Fail", "Other", "Success%", "Spend"],
      s.models.map((m) => [
        m.media,
        m.provider,
        m.model,
        m.charges,
        m.pass,
        m.fail,
        m.other,
        pct(m.pass, m.charges),
        usd(m.usd),
      ]),
    ),
    `<h3>Open tool-gap insights &mdash; ${s.toolGaps.length}</h3>`,
    htmlTable(
      ["n", "Last seen", "Sev", "Observation"],
      s.toolGaps.map((g) => [
        g.n,
        String(g.lastSeen ?? "").slice(0, 10),
        g.severity || "info",
        String(g.observation ?? "").slice(0, 320),
      ]),
    ),
  );
  return `<section id="fleet-usage"><h2>Fleet usage</h2>${parts.join("")}</section>`;
}

/** GET /usage with the owner key. `endpoint` is the collector's /ingest URL. Throws on failure. */
export async function fetchUsage({ endpoint, token, from = "", to = "", fetchFn = fetch }) {
  const url = new URL(endpoint.replace(/\/ingest\/?$/, "/usage"));
  if (from) url.searchParams.set("from", from);
  if (to) url.searchParams.set("to", to);
  const res = await fetchFn(url.href, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`central /usage query failed: HTTP ${res.status}`);
  return res.json();
}
