// kpi-dashboard-render — pure HTML renderer for kpi-dashboard.mjs: one snapshot object in, one
// self-contained page out (inline CSS, no scripts, no external URLs). Every text field is redacted
// (secret-looking tokens) then HTML-escaped; every absent value renders as "unmeasured".

// Secret-looking tokens: provider key prefixes, PEM blocks, JWTs, long hex/base64 runs.
const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]+-----[\s\S]*?(?:-----END [A-Z ]+-----|$)/g,
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g,
  /\b(?:ghp|gho|ghs|ghu|github_pat|xox[abpr]|AKIA|AIza|ya29\.)[A-Za-z0-9_.-]{12,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /\b[A-Fa-f0-9]{32,}\b/g,
  /\b(?=[A-Za-z0-9+/_-]*\d)(?=[A-Za-z0-9+/_-]*[A-Za-z])[A-Za-z0-9+/_-]{40,}={0,2}/g,
];

export function redact(s) {
  let out = String(s);
  for (const re of SECRET_PATTERNS) out = out.replace(re, "[redacted]");
  return out;
}

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);
/** Text cell: absent → "unmeasured"; present → redacted + escaped. */
const t = (s, empty = "unmeasured") =>
  s == null || s === "" ? `<span class="muted">${empty}</span>` : esc(redact(s));
const n = (x, { usd = false, pct = false } = {}) => {
  if (typeof x !== "number" || !Number.isFinite(x)) return `<span class="muted">unmeasured</span>`;
  if (pct) return `${Math.round(x * 100)}%`;
  return usd ? `$${x.toFixed(2)}` : String(x);
};

// Verdict → tone. Anything not explicitly good/warn/bad is neutral (absent is never good).
const TONE = {
  solvent: "good",
  scalable: "good",
  inflationary: "warn",
  "grind-wall": "warn",
  marginal: "warn",
  starved: "bad",
  paywall: "bad",
  underwater: "bad",
};
const badge = (label) => `<span class="badge ${TONE[label] ?? "none"}">${t(label)}</span>`;
const tile = (label, value, note = "") =>
  `<div class="tile"><div class="k">${esc(label)}</div><div class="v">${value}</div>${note ? `<div class="note">${note}</div>` : ""}</div>`;
const table = (head, rows) =>
  rows.length
    ? `<div class="scroll"><table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`
    : `<p class="muted">None declared.</p>`;
const empty = (label, text) =>
  `<div class="head">${badge(label)}</div><p class="empty">${esc(text)}</p>`;

function economySection(e) {
  if (e.status === "absent")
    return empty(
      "not modelled yet",
      "No economy model yet — Civi authors it with the economy-model-generation skill.",
    );
  if (e.status === "invalid")
    return empty(
      "unmeasured",
      `economy-model.json fails validation (${e.issues} issue(s)) — run economy-review.mjs to see them.`,
    );
  if (e.status === "error")
    return empty(
      "unmeasured",
      "The solvency simulation failed on this model — run economy-review.mjs.",
    );
  const prov = e.provenance ?? {};
  const flowRows = (rows) =>
    rows.map((r) => [t(r.id), t(r.currency), n(r.amount), t(r.per), r.optional ? "optional" : ""]);
  return `<div class="head">${badge(e.verdict)}<span class="sub">solvency verdict over ${n(e.horizonDays)} days</span></div>
<p>${t(e.summary)}</p>
<div class="tiles">
${tile("Modeled LTV (relative)", n(e.ltvUsd, { usd: true }), "for comparing tunings, not a forecast")}
${tile("Findings", n(e.findingCount))}
${tile("Sensitivity", e.sensitivityStable ? "stable" : `flips on ${t(e.flips.join(", "))}`)}
${tile("New-user balance", n(e.newUserBalanceUsd, { usd: true }))}
${tile("IAP products", n(e.iapProducts))}
${tile("Provenance", `${n(prov.direct ?? 0)} direct · ${n(prov["genre-guide"] ?? 0)} guide · ${n(prov.assumption ?? 0)} assumed`)}
</div>
<h3>Findings</h3>
${table(
  ["Verdict", "Segment", "Day", "Reason"],
  e.findings.map((f) => [badge(f.verdict), t(f.segment), n(f.day), t(f.reason)]),
)}
<h3>Sources (faucets)</h3>
${table(["Id", "Currency", "Amount", "Per", ""], flowRows(e.sources))}
<h3>Sinks (drains)</h3>
${table(["Id", "Currency", "Amount", "Per", ""], flowRows(e.sinks))}
<h3>Segments</h3>
${table(
  ["Segment", "Share", "Modeled LTV"],
  e.segments.map((s) => [t(s.id), n(s.share, { pct: true }), n(s.ltvUsd, { usd: true })]),
)}`;
}

function uaSection(g) {
  const r = g.review;
  if (!r)
    return `<div class="head">${badge("unmeasured")}<span class="sub">UA verdict</span></div>
<p class="empty">growth-review.mjs has not run — no ROAS verdict yet.</p>`;
  const blocked = r.blockedBy.length ? r.blockedBy.map((b) => t(b)).join("; ") : "";
  return `<div class="head">${badge(r.verdict)}<span class="sub">UA verdict (LTV → CPI → ROAS)</span></div>
${r.reason ? `<p>${t(r.reason)}</p>` : ""}
${r.stale ? `<p class="warn-text">The growth model changed after this review — re-run growth-review.mjs.</p>` : ""}
<div class="tiles">
${tile(`ROAS at D${r.evaluationDay ?? "?"}`, n(r.roas))}
${tile(`LTV at D${r.evaluationDay ?? "?"}`, n(r.ltvUsd, { usd: true }), r.ltvBasis ? `basis: ${t(r.ltvBasis)}` : "")}
${tile("Blended paid CPI", n(r.cpiUsd, { usd: true }))}
${tile("Conquest gate", r.conquestOpen ? "open" : "closed", blocked ? `blocked by: ${blocked}` : "")}
</div>
<p class="muted">Review generated ${t(r.generatedAt)}.</p>`;
}

function observationsSection(o) {
  if (!o)
    return `<p class="empty">No measured cohorts yet — every metric above is modeled, not measured.</p>`;
  if (o.invalid)
    return `<p class="empty">growth-observations.json is unreadable — treated as unmeasured.</p>`;
  return `<div class="tiles">
${tile("Measured cohorts", n(o.cohorts))}
${tile("Installs", n(o.installs))}
${tile("Spend", n(o.spendUsd, { usd: true }))}
${tile("Revenue", n(o.revenueUsd, { usd: true }))}
${tile("Mean CPI", n(o.meanCpiUsd, { usd: true }))}
${tile("Mean D1 / D7", `${n(o.meanD1, { pct: true })} / ${n(o.meanD7, { pct: true })}`)}
</div>
<p class="muted">Latest pull ${t(o.latest)}.</p>`;
}

function growthSection(g) {
  if (g.status === "absent")
    return empty(
      "not modelled yet",
      "No growth model yet — Dani authors it with the growth-model-generation skill.",
    );
  if (g.status === "invalid")
    return empty(
      "unmeasured",
      `growth-model.json fails validation (${g.issues} issue(s)) — run growth-validate.mjs.`,
    );
  const SRC = { direct: "measured", research: "researched", assumption: "assumed" };
  const metric = (m) => [
    t(m.label),
    m.text != null ? t(m.text) : n(m.value),
    `<span class="src ${esc(m.source ?? "assumption")}">${esc(SRC[m.source] ?? "assumed")}</span>`,
  ];
  const diffs = g.differentiators.length
    ? `<ul>${g.differentiators.map((d) => `<li>${t(d)}</li>`).join("")}</ul>`
    : `<p class="muted">No differentiators declared.</p>`;
  return `<h3>Positioning</h3>
<dl>
<dt>Audience</dt><dd>${t(g.audience.primary)}${g.audience.secondary ? ` · ${t(g.audience.secondary)}` : ""}</dd>
<dt>Hook</dt><dd>${t(g.hook)}</dd>
<dt>Promise</dt><dd>${t(g.promise)}</dd>
<dt>Genre</dt><dd>${t(g.genreId)}</dd>
<dt>Competitors scanned</dt><dd>${n(g.competitors)}</dd>
</dl>
<h4>Differentiators</h4>
${diffs}
<h3>User acquisition</h3>
${uaSection(g)}
<h3>Measured vs assumed</h3>
<p class="muted">Assumption share of benchmark inputs: ${n(g.assumptionShare, { pct: true })}.</p>
${table(["Metric", "Value", "Basis"], g.metrics.map(metric))}
<h3>Measured cohorts</h3>
${observationsSection(g.observations)}`;
}

const CSS = `
:root{--bg:#f7f7f5;--card:#fff;--fg:#1d1d1b;--muted:#6b6b66;--line:#e2e1dc;
--good-bg:#e3f4e8;--good-fg:#17603a;--warn-bg:#fdf1d8;--warn-fg:#7a4b00;--bad-bg:#fbe4e2;--bad-fg:#9b1c1c;
--none-bg:#ecebe7;--none-fg:#4d4d48;color-scheme:light dark}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){--bg:#161615;--card:#20201e;--fg:#ecebe6;
--muted:#a3a29b;--line:#34332f;--good-bg:#173a25;--good-fg:#8fdcab;--warn-bg:#3d2e0f;--warn-fg:#f2c46b;
--bad-bg:#43191a;--bad-fg:#f3a29c;--none-bg:#2c2b28;--none-fg:#c9c8c1}}
:root[data-theme="dark"]{--bg:#161615;--card:#20201e;--fg:#ecebe6;--muted:#a3a29b;--line:#34332f;
--good-bg:#173a25;--good-fg:#8fdcab;--warn-bg:#3d2e0f;--warn-fg:#f2c46b;--bad-bg:#43191a;--bad-fg:#f3a29c;
--none-bg:#2c2b28;--none-fg:#c9c8c1}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:1080px;margin:0 auto;padding:24px 16px 48px}
h1{font-size:1.6rem;margin:0 0 4px}h2{font-size:1.2rem;margin:0 0 12px}
h3{font-size:1rem;margin:20px 0 8px}h4{font-size:.9rem;margin:12px 0 4px}
.meta,.muted{color:var(--muted)}.meta{margin:0 0 20px;font-size:.9rem}
.grid{display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(min(100%,460px),1fr))}
section{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px;min-width:0}
.head{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:8px}.sub{color:var(--muted);font-size:.9rem}
.badge{display:inline-block;padding:2px 10px;border-radius:999px;font-weight:600;font-size:.85rem}
.good{background:var(--good-bg);color:var(--good-fg)}.warn{background:var(--warn-bg);color:var(--warn-fg)}
.bad{background:var(--bad-bg);color:var(--bad-fg)}.none{background:var(--none-bg);color:var(--none-fg)}
.warn-text{color:var(--warn-fg)}.empty{color:var(--muted);font-style:italic}
.tiles{display:grid;gap:8px;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));margin:12px 0}
.tile{border:1px solid var(--line);border-radius:8px;padding:8px 10px}
.tile .k{font-size:.78rem;color:var(--muted)}.tile .v{font-size:1.1rem;font-weight:600;overflow-wrap:anywhere}
.tile .note{font-size:.75rem;color:var(--muted)}
.scroll{overflow-x:auto}table{width:100%;border-collapse:collapse;font-size:.88rem}
th,td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line);vertical-align:top}
th{color:var(--muted);font-weight:600}
dl{display:grid;grid-template-columns:max-content 1fr;gap:4px 12px;margin:0}dt{color:var(--muted)}dd{margin:0;overflow-wrap:anywhere}
.src{font-size:.8rem;padding:1px 8px;border-radius:999px;background:var(--none-bg);color:var(--none-fg)}
.src.direct{background:var(--good-bg);color:var(--good-fg)}.src.assumption{background:var(--warn-bg);color:var(--warn-fg)}
footer{margin-top:24px;font-size:.82rem;color:var(--muted)}`;

/** Snapshot → complete HTML document string. */
export function renderDashboard(s) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${t(s.title)}</title>
<style>${CSS}</style></head>
<body><main>
<h1>${t(s.title)}</h1>
<p class="meta">Snapshot generated ${t(s.generatedAt)} · advisory, never a gate · anything absent shows as unmeasured, never as good.</p>
<div class="grid">
<section><h2>Economy</h2>${economySection(s.economy)}</section>
<section><h2>Growth</h2>${growthSection(s.growth)}</section>
</div>
<footer>A snapshot, stale until regenerated with kpi-dashboard.mjs and republished. Economy verdict recomputed from the economy model with the same simulator economy-review.mjs runs; modeled LTV and ROAS rest on declared assumptions.</footer>
</main></body></html>
`;
}
