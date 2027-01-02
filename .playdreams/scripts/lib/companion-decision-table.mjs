// companion-decision-table — the `decision-table` Companion block: one proposal per row, each row its
// own reply control (ref `<table id>/<row id>`, verdict = the picked option).
//
//   { type:'decision-table', id:'streak-polish', title:'…', options:['Yes','No'], default:'Yes',
//     rows:[{ id:'r1', proposal:'…', default:'Yes', feature:'F-DAILY-STREAK', changesClauses:['B16.1'] }] }
//
// A row's `default` (else the table's) renders PRE-SELECTED. A row carrying a non-empty
// `changesClauses` proposes a change to an agreed feature design: it prints
// `CHANGE TO <feature> DESIGN — not built` with the clause ids and is NEVER pre-selected, so a design
// change is never approved by a send that nobody picked. Labelling only — nothing here infers whether
// a row conflicts with a contract; the author (Civi) states it. Rows without `changesClauses` render
// exactly as before.
import { esc } from "../render-options-html.mjs";

export const changeLabel = (feature) => `CHANGE TO ${feature || "?"} DESIGN — not built`;
export const changesDesign = (row) =>
  Array.isArray(row?.changesClauses) && row.changesClauses.length > 0;

/** Build-time warnings for one decision-table block (never failures). */
export function decisionTableWarnings(b, at = "decision-table") {
  const w = [];
  if (!Array.isArray(b?.rows) || !b.rows.length) w.push(`${at}: no rows`);
  for (const [i, r] of (b?.rows ?? []).entries()) {
    const where = `${at} row ${r?.id ?? i + 1}`;
    if (r?.changesClauses !== undefined && !Array.isArray(r.changesClauses))
      w.push(`${where}: changesClauses must be an array of clause ids`);
    else if (changesDesign(r) && r.changesClauses.some((c) => typeof c !== "string" || !c))
      w.push(`${where}: changesClauses holds a non-string clause id`);
    if (changesDesign(r) && !r.feature)
      w.push(`${where}: changesClauses without a feature — the label cannot name the design`);
  }
  return w;
}

/** Render. `h` = the block renderer's helpers { rvButton, sendButton, inline }. */
export function bDecisionTable(b, scope, h) {
  const options = Array.isArray(b.options) && b.options.length ? b.options : ["Yes", "No"];
  const tableId = b.id ?? "decisions";
  const rows = (Array.isArray(b.rows) ? b.rows : []).map((r, i) => {
    const change = changesDesign(r);
    const preset = change ? null : (r.default ?? b.default ?? null);
    const buttons = options
      .map((o) => {
        const html = h.rvButton(o, o);
        return preset != null && String(o) === String(preset)
          ? html.replace('class="rv"', 'class="rv on"')
          : html;
      })
      .join("\n");
    const label = change
      ? `<p class="dt-change-label">${esc(changeLabel(r.feature))}</p>
<p class="dt-change-clauses">changes clauses: ${esc(r.changesClauses.join(", "))}</p>\n`
      : "";
    const pre = preset != null ? ` data-preset="${esc(preset)}"` : "";
    return `<div class="dt-row${change ? " dt-change" : ""}">
${label}<p class="dt-proposal">${h.inline(String(r.proposal ?? ""))}</p>
<div class="review" data-scope="${esc(scope)}" data-ref="${esc(`${tableId}/${r.id ?? i + 1}`)}"${pre}>
${buttons}<textarea class="cm" rows="2" placeholder="comment…"></textarea>
${h.sendButton()}</div></div>`;
  });
  const title = b.title ? `<p class="q">${h.inline(String(b.title))}</p>\n` : "";
  return `<div class="block decision-table">${title}${rows.join("\n")}</div>`;
}
