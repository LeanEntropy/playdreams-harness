// csv-codec — zero-dep RFC-4180-ish CSV parse/serialize for the economy sheet surface (and any
// future keyed-table round-trip). Parse handles: UTF-8 BOM (Excel "CSV UTF-8" writes one), quoted
// fields with "" escapes, embedded delimiters/newlines inside quotes, CRLF and LF records, and
// AUTO-DETECTS the delimiter ("," vs ";" — European Excel exports semicolon-CSV). Numbers are NOT
// interpreted here — cells stay strings; the typed decode (dot-decimal enforcement, provenance
// suffixes) lives in economy-sheet.mjs. Serialize quotes only when needed and emits CRLF (the
// friendliest EOL for spreadsheet apps on every platform).

// Count "," vs ";" outside quotes on the first record line. Ties -> ",".
export function detectDelimiter(text) {
  let inQ = false;
  let commas = 0;
  let semis = 0;
  for (const ch of String(text)) {
    if (inQ) {
      if (ch === '"') inQ = false;
    } else if (ch === '"') inQ = true;
    else if (ch === ",") commas++;
    else if (ch === ";") semis++;
    else if (ch === "\n") break;
  }
  return semis > commas ? ";" : ",";
}

// -> { rows: string[][], delimiter }. Fully-empty trailing lines are dropped.
export function parseCsv(text, { delimiter } = {}) {
  let s = String(text);
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1); // Excel UTF-8 BOM
  const delim = delimiter ?? detectDelimiter(s);
  const rows = [];
  let row = [];
  let field = "";
  let inQ = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQ) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else inQ = false;
      } else field += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === delim) {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      field = "";
      rows.push(row);
      row = [];
    } else if (ch !== "\r") field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return { rows: rows.filter((r) => !(r.length === 1 && r[0] === "")), delimiter: delim };
}

const needsQuote = (v, delimiter) =>
  v.includes(delimiter) || v.includes('"') || v.includes("\n") || v.includes("\r");

export function toCsv(rows, { delimiter = ",", eol = "\r\n" } = {}) {
  return (
    rows
      .map((row) =>
        row
          .map((cell) => {
            const v = String(cell ?? "");
            return needsQuote(v, delimiter) ? `"${v.replaceAll('"', '""')}"` : v;
          })
          .join(delimiter),
      )
      .join(eol) + eol
  );
}
