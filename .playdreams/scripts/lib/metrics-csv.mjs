// Minimal RFC-4180 CSV read/write, zero deps. A field holding a comma, quote or newline is quoted
// with internal quotes doubled; CRLF and LF input parse the same. Enough for aggregate metric rows.

function escapeField(v) {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// rows: arrays already ordered to match `header`.
export function toCsv(header, rows) {
  const lines = [header.map(escapeField).join(",")];
  for (const r of rows) lines.push(r.map(escapeField).join(","));
  return `${lines.join("\n")}\n`;
}

export function objectsToCsv(columns, objs) {
  return toCsv(
    columns,
    objs.map((o) => columns.map((c) => o[c])),
  );
}

// { header, rows } where each row is an object keyed by the header.
export function parseCsv(text) {
  const records = [];
  let field = "";
  let record = [];
  let inQuotes = false;
  const s = String(text).replace(/\r\n?/g, "\n");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQuotes) {
      if (c !== '"') field += c;
      else if (s[i + 1] === '"') {
        field += '"';
        i++;
      } else inQuotes = false;
    } else if (c === '"') inQuotes = true;
    else if (c === ",") {
      record.push(field);
      field = "";
    } else if (c === "\n") {
      record.push(field);
      records.push(record);
      record = [];
      field = "";
    } else field += c;
  }
  if (field.length > 0 || record.length > 0) {
    record.push(field);
    records.push(record);
  }
  if (records.length === 0) return { header: [], rows: [] };
  const header = records[0];
  const rows = records
    .slice(1)
    .filter((r) => !(r.length === 1 && r[0] === ""))
    .map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ""])));
  return { header, rows };
}
