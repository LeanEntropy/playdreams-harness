// economy-cell-codec — the typed CELL codec for the economy CSV surface (split out of
// economy-tables.mjs at the 300-line cap): the column TYPE enum, dot-decimal / date-like guards,
// "<value> @source" benchmark provenance, y/n booleans, pipe-encoded grants, and the (byTier)
// schedule sentinel. A {byTier:[...]} schedule (currency.max, a faucet/drain amount that steps per
// rank) cannot be flattened into one flat cell, so it renders as the sentinel and is JSON-authored
// only — decodeCell maps the sentinel back to BYTIER and the keyed importer ignores-and-preserves
// any hand-edit of a schedule cell (never strips or corrupts the schedule).

export const T = {
  STR: "string",
  NUM: "number",
  BM: "benchmark",
  BOOL: "boolean",
  GRANTS: "grants",
  ANY: "any",
};

// The flat-cell sentinel for a per-tier schedule. encodeCell emits it for a {byTier:[...]} value;
// decodeCell returns the BYTIER marker for it so the importer can recognise a schedule cell.
export const BYTIER_CELL = "(byTier)";
export const BYTIER = Symbol("byTier");
export const isSchedule = (v) =>
  !!v && typeof v === "object" && !Array.isArray(v) && Array.isArray(v.byTier);

const COMMA_DECIMAL = /^-?\d{1,3}(\.\d{3})*,\d+$|^-?\d+,\d+$/;
const DATE_LIKE = /^(\d{4}-\d{2}-\d{2}([T ].*)?|\d{1,2}[/.]\d{1,2}[/.]\d{2,4})$/;
const NUM_RE = /^-?\d+(\.\d+)?$/;
const BM_RE = /^(-?\d+(?:\.\d+)?)\s*@(direct|genre-guide|assumption)$/;

export function encodeCell(v) {
  if (v === undefined || v === null) return "";
  if (v === BYTIER) return BYTIER_CELL;
  if (typeof v === "boolean") return v ? "y" : "n";
  if (Array.isArray(v)) return v.map((g) => `${g.currency}:${g.amount}`).join("|"); // grants
  // a per-tier schedule has no flat cell (the sentinel); a benchmark object serializes with its source.
  if (typeof v === "object")
    return isSchedule(v) ? BYTIER_CELL : `${v.value} @${v.source ?? "assumption"}`;
  return String(v);
}

export function decodeCell(raw, type, at) {
  const s = String(raw ?? "").trim();
  if (s === "") return undefined;
  if (type === T.BM && s === BYTIER_CELL) return BYTIER; // schedule cell — importer preserves it
  if (COMMA_DECIMAL.test(s))
    throw new Error(
      `${at}: "${s}" is a comma-decimal number — numbers must be dot-decimal ("0.35", not "0,35"). Export CSV with a dot-decimal locale or edit the cell.`,
    );
  if (type !== T.STR && DATE_LIKE.test(s))
    throw new Error(
      `${at}: "${s}" looks like a date — a spreadsheet app has probably auto-formatted the cell; fix the source value.`,
    );
  if (type === T.STR) return s;
  if (type === T.BOOL) {
    if (/^(y|yes|true|1)$/i.test(s)) return true;
    if (/^(n|no|false|0)$/i.test(s)) return false;
    throw new Error(`${at}: "${s}" is not a y/n value.`);
  }
  if (type === T.NUM) {
    if (NUM_RE.test(s)) return Number(s);
    throw new Error(`${at}: "${s}" is not a dot-decimal number.`);
  }
  if (type === T.GRANTS) {
    return s.split("|").map((part) => {
      const m = part.trim().match(/^([^:]+):(-?\d+(?:\.\d+)?)$/);
      if (!m)
        throw new Error(
          `${at}: "${part}" is not "currency:amount" (pipe-separate multiple grants).`,
        );
      return { currency: m[1].trim(), amount: Number(m[2]) };
    });
  }
  if (NUM_RE.test(s)) return Number(s);
  const m = s.match(BM_RE);
  if (m) return { value: Number(m[1]), source: m[2] };
  if (type === T.ANY) return s;
  throw new Error(
    `${at}: "${s}" is not a number (benchmark cells are "<n>" or "<n> @direct|genre-guide|assumption").`,
  );
}

// A value-only edit keeps the JSON-side note when the provenance source is unchanged.
export const carryNote = (from, to) =>
  from &&
  to &&
  typeof from === "object" &&
  typeof to === "object" &&
  from.note &&
  from.source === to.source
    ? { ...to, note: from.note }
    : to;
