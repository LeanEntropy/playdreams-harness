// Release facts read from a template-manifest's changelog[]: each release's version, date and
// whether it is security-relevant. Node builtins only; never throws.

const SECURITY = [/^### Security\b/m, /\(security\)/, /GHSA-/, /CVE-\d/];
const HEADING = /^## v(\d+\.\d+\.\d+(?:-codex\.\d+)?)(?:\s+\((\d{4}-\d{2}-\d{2})\))?/;

/** True when a changelog entry marks a security fix. */
export function isSecurityEntry(text) {
  if (typeof text !== "string") return false;
  return SECURITY.some((re) => re.test(text));
}

/** [{version, date, security}] from the manifest's changelog headings; unparseable -> []. */
export function parseReleases(manifestText, max = 40) {
  try {
    const log = JSON.parse(manifestText)?.changelog;
    if (!Array.isArray(log)) return [];
    const out = [];
    for (const entry of log) {
      if (out.length >= max) break;
      if (typeof entry !== "string") continue;
      const m = HEADING.exec(entry.trim());
      if (!m) continue;
      out.push({ version: m[1], date: m[2] ?? null, security: isSecurityEntry(entry) });
    }
    return out;
  } catch {
    return [];
  }
}
