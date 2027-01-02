// Date range for GET /report (`?from=YYYY-MM-DD&to=YYYY-MM-DD`, both optional, inclusive UTC days).
// rangeOf (src/usage.js) parses the query string; the days are checked again here before they are
// inlined into SQL, so a malformed value can never reach a query.
import { AUX_VIEW, EVENTS_VIEW } from "./repair.js";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
// Owner filters (`?projectId=…&account=…&keyId=…`): the random per-project id, the pd-auth account id
// and pd-auth's 8-hex key id (migration 016), each an exact match on its column of events, aux and
// insights. A user-named projectId (PLAYDREAMS_PROJECT_ID) may hold spaces; never a quote.
const ID = { re: /^[A-Za-z0-9 ._:-]{1,64}$/, says: "1-64 of letters, digits, space and ._:-" };
const KEY_ID = { re: /^[0-9a-f]{8}$/, says: "exactly 8 lowercase hex characters" };
export const FILTERS = { projectId: { column: "project_id", ...ID }, account: { column: "account_id", ...ID }, keyId: { column: "key_id", ...KEY_ID } };

/** `{projectId?, account?, keyId?}` from the query string, or `{error}`. Checked again before inlining. */
export function filtersOf(url) {
  const out = {};
  for (const [k, f] of Object.entries(FILTERS)) {
    const v = url.searchParams.get(k) || "";
    if (v && !f.re.test(v)) return { error: `${k} must be ${f.says}` };
    if (v) out[k] = v;
  }
  return out;
}

export const hasFilter = (range = {}) => Object.keys(FILTERS).some((k) => range[k]);

/**
 * SQL condition for the range and the owner filters ('' when neither). `to` is inclusive: < the next
 * day. `col` is the time column; the filters use their own columns (FILTERS).
 */
export function rangeCond(range = {}, col = "ts") {
  const { from = "", to = "" } = range;
  for (const v of [from, to]) if (v && !DAY.test(v)) throw new Error("range day must be YYYY-MM-DD");
  const c = [];
  if (from) c.push(`${col} >= '${from}'`);
  if (to) c.push(`${col} < date('${to}', '+1 day')`);
  for (const [k, f] of Object.entries(FILTERS)) {
    const v = range[k];
    if (!v) continue;
    if (!f.re.test(v)) throw new Error(`${k} filter must be ${f.says}`);
    c.push(`${f.column} = '${v}'`);
  }
  return c.join(" AND ");
}

/** Like repaired(): `FROM events` / `FROM aux` read the repaired views, narrowed to the range. */
export function rangedRepaired(range = {}) {
  const cond = rangeCond(range);
  return (sql) =>
    sql.replace(/\bFROM (events|aux)\b/g, (_, t) => {
      const view = t === "events" ? EVENTS_VIEW : AUX_VIEW;
      return `FROM ${cond ? `(SELECT * FROM ${view} rv WHERE ${cond})` : view} ${t}`;
    });
}

/** Whether a row's ts (ISO, or a bare UTC day) falls in the range. Rows with no ts never match a bound. */
export function inRange(ts, { from = "", to = "" } = {}) {
  const d = String(ts ?? "").slice(0, 10);
  if (!from && !to) return true;
  return !!d && (!from || d >= from) && (!to || d <= to);
}
