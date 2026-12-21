// economy-results — render a solvencyVerdict() result to the four results tables (regenerated every
// run into docs/economy/csv/results/, never imported) and the v1 graphical surface: inline SVG
// wallet-trajectory charts (per currency, one polyline per segment) for the Companion review page.
// NO charts ship in any workbook (OOXML is out of scope for v1); SVG on the Companion page is the
// visualization. Pure rows/strings out; file I/O lives in economy-review.mjs.
import { SEVERITY } from "./solvency-report.mjs";

const worstOf = (findings) =>
  findings.length
    ? findings.reduce((a, b) => (SEVERITY[a.verdict] <= SEVERITY[b.verdict] ? a : b))
    : null;

// verdict.csv — overall + per-segment verdicts, key numbers, and the assumption-provenance summary.
export function verdictRows(result) {
  const rows = [
    [
      "scope",
      "verdict",
      "ltvUsd",
      "spendUsd",
      "blockedDays",
      "retentionD1",
      "retentionD7",
      "retentionD30",
      "detail",
    ],
    ["overall", result.verdict, result.ltvUsd, "", "", "", "", "", result.summary],
  ];
  for (const [id, seg] of Object.entries(result.perSegment)) {
    const worst = worstOf(seg.findings);
    rows.push([
      id,
      worst?.verdict ?? "solvent",
      seg.ltvUsd,
      seg.spendUsd,
      seg.blockedDays,
      seg.retention.d1,
      seg.retention.d7,
      seg.retention.d30,
      seg.findings.map((f) => `${f.verdict} at day ${f.at.day} (${f.reason})`).join("; "),
    ]);
  }
  const p = result.provenance;
  rows.push(["provenance.direct", "", "", "", "", "", "", "", p.direct]);
  rows.push(["provenance.genre-guide", "", "", "", "", "", "", "", p["genre-guide"]]);
  rows.push(["provenance.assumption", "", "", "", "", "", "", "", p.assumption]);
  rows.push(["provenance.unlabeled", "", "", "", "", "", "", "", p.unlabeled.join("|")]);
  return rows;
}

// sensitivity.csv — low/base/high per varied assumption + the verdict flip points.
export function sensitivityRows(result) {
  const rows = [
    [
      "param",
      "band",
      "lowVerdict",
      "lowLtvUsd",
      "baseVerdict",
      "baseLtvUsd",
      "highVerdict",
      "highLtvUsd",
      "verdictStable",
      "flips",
    ],
  ];
  for (const s of result.sensitivity)
    rows.push([
      s.param,
      s.band,
      s.low.verdict,
      s.low.ltvUsd,
      s.base.verdict,
      s.base.ltvUsd,
      s.high.verdict,
      s.high.ltvUsd,
      s.verdictStable ? "y" : "n",
      s.flips.join("; "),
    ]);
  return rows;
}

// timeline.csv — per-day per-segment wallets, progression position, cumulative spend.
export function timelineRows(result, model) {
  const currencies = (model.currencies ?? []).map((c) => c.id);
  const rows = [
    ["day", "segment", ...currencies.map((c) => `wallet.${c}`), "position", "cumSpendUsd"],
  ];
  for (const [id, seg] of Object.entries(result.perSegment)) {
    const days = seg.progression.length;
    for (let d = 0; d < days; d++)
      rows.push([
        d,
        id,
        ...currencies.map((c) => seg.wallets[c]?.[d] ?? ""),
        seg.progression[d],
        seg.spendTimeline?.[d] ?? "",
      ]);
  }
  return rows;
}

// spend-pressure.csv — spend-pressure points + the ad-break opportunity table (kind column).
export function spendPressureRows(result) {
  const rows = [["kind", "segment", "day", "tier", "drain", "currency", "detail"]];
  for (const p of result.monetization.spendPressure)
    rows.push(["spend-pressure", p.segment, p.day, p.tier, p.drain, p.currency, ""]);
  for (const [id, ab] of Object.entries(result.monetization.adBreaks))
    rows.push([
      "ad-break",
      id,
      "",
      "",
      "",
      "",
      `interstitialsPerDay=${ab.interstitialsPerDay} rewardedPerDay=${ab.rewardedPerDay}`,
    ]);
  for (const [id, n] of Object.entries(result.monetization.sessionsToFirstPurchase))
    rows.push(["sessions-to-first-purchase", id, "", "", "", "", n === null ? "n/a (no IAP)" : n]);
  return rows;
}

export function resultsTables(result, model) {
  return {
    verdict: verdictRows(result),
    sensitivity: sensitivityRows(result),
    timeline: timelineRows(result, model),
    "spend-pressure": spendPressureRows(result),
  };
}

// -- SVG charts (the v1 graphical review surface, embedded on the Companion page) -----------------
const PALETTE = ["#388CD1", "#59C778", "#F2BF26", "#D14B4B", "#9B59B6", "#5DBCD2"];
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Deterministic line chart: one polyline per series over day 0..N. Pure string out.
export function svgLineChart({ title, series, width = 640, height = 320 }) {
  const pad = { l: 56, r: 12, t: 28, b: 24 };
  const w = width - pad.l - pad.r;
  const h = height - pad.t - pad.b;
  const maxY = Math.max(1, ...series.flatMap((s) => s.points));
  const minY = Math.min(0, ...series.flatMap((s) => s.points));
  const maxX = Math.max(1, ...series.map((s) => s.points.length - 1));
  const x = (i) => pad.l + (i / maxX) * w;
  const y = (v) => pad.t + h - ((v - minY) / (maxY - minY || 1)) * h;
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img">`,
    `<title>${esc(title)}</title>`,
    `<text x="${pad.l}" y="16" font-family="system-ui,sans-serif" font-size="13" font-weight="600" fill="#444">${esc(title)}</text>`,
    `<line x1="${pad.l}" y1="${y(minY)}" x2="${pad.l + w}" y2="${y(minY)}" stroke="#bbb"/>`,
    `<line x1="${pad.l}" y1="${pad.t}" x2="${pad.l}" y2="${y(minY)}" stroke="#bbb"/>`,
    `<text x="${pad.l - 6}" y="${pad.t + 4}" text-anchor="end" font-family="system-ui,sans-serif" font-size="10" fill="#777">${Math.round(maxY)}</text>`,
    `<text x="${pad.l - 6}" y="${y(minY) + 4}" text-anchor="end" font-family="system-ui,sans-serif" font-size="10" fill="#777">${Math.round(minY)}</text>`,
    `<text x="${pad.l + w}" y="${y(minY) + 16}" text-anchor="end" font-family="system-ui,sans-serif" font-size="10" fill="#777">day ${maxX}</text>`,
  ];
  series.forEach((s, si) => {
    const color = PALETTE[si % PALETTE.length];
    const pts = s.points.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
    parts.push(`<polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2"/>`);
    parts.push(
      `<text x="${pad.l + 8 + si * 110}" y="${height - 6}" font-family="system-ui,sans-serif" font-size="11" fill="${color}">${esc(s.label)}</text>`,
    );
  });
  parts.push("</svg>");
  return parts.join("\n");
}

// One wallet-trajectory chart per currency: [{ name: "wallet-coins.svg", svg }].
export function chartFiles(result, model) {
  return (model.currencies ?? []).map((c) => ({
    name: `wallet-${c.id}.svg`,
    svg: svgLineChart({
      title: `${c.id} balance by day (assumption-modeled)`,
      series: Object.entries(result.perSegment).map(([id, seg]) => ({
        label: id,
        points: seg.wallets[c.id] ?? [0],
      })),
    }),
  }));
}
