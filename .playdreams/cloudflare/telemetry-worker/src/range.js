// Date range for GET /report (`?from=YYYY-MM-DD&to=YYYY-MM-DD`, both optional, inclusive UTC days).
// rangeOf (src/usage.js) parses the query string; the days are checked again here before they are
// inlined into SQL, so a malformed value can never reach a query.
import { AUX_VIEW, EVENTS_VIEW } from "./repair.js";

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** SQL condition on `col` for the range ('' when unbounded). `to` is inclusive: < the next day. */
export function rangeCond({ from = "", to = "" } = {}, col = "ts") {
  for (const v of [from, to]) if (v && !DAY.test(v)) throw new Error("range day must be YYYY-MM-DD");
  const c = [];
  if (from) c.push(`${col} >= '${from}'`);
  if (to) c.push(`${col} < date('${to}', '+1 day')`);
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
