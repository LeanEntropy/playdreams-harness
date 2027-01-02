// Pure: GUT's run-summary totals. Tolerant of the logger's decoration/spacing — each key is
// anchored at line start so "Passing tests 12" can never be read as the "Tests" count.
// Absent summary -> { found:false, ... nulls }.
const TOTALS_KEYS = [
  ["scripts", /^scripts\b\D*?(\d+)\s*$/i],
  ["tests", /^tests\b\D*?(\d+)\s*$/i],
  ["passing", /^passing tests\b\D*?(\d+)\s*$/i],
  ["failing", /^failing tests\b\D*?(\d+)\s*$/i],
];
export function parseGutTotals(output) {
  const totals = { found: false, scripts: null, tests: null, passing: null, failing: null };
  for (const raw of String(output).split(/\r?\n/)) {
    // Strip a leading logger prefix ("[GUT]") and any decoration ("- ", "* ", "| ").
    const line = raw
      .trim()
      .replace(/^\[[^\]]*\]\s*/, "")
      .replace(/^[-*|=\s]+/, "");
    for (const [key, re] of TOTALS_KEYS) {
      const m = line.match(re);
      if (m) {
        totals[key] = Number(m[1]);
        totals.found = true;
      }
    }
  }
  return totals;
}
