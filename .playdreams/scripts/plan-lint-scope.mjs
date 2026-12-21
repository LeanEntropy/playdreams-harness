// plan-lint-scope — the uncited-exclusion parser of plan-lint (extracted for plan-lint.mjs's line
// ceiling in line-budget.test.mjs). plan-lint.mjs re-exports scopeExclusions.

const PATHY_RE = /^[\w@.][\w./@+-]*$/;
const SCOPE_HEADING_RE = /^(#+)\s*(?:out of scope|excluded|not in scope)\b/i;
const LIST_ITEM_RE = /^\s*(?:[-*+]|\d+[.)])\s+/;
// `path:line` — inside the backticks (`a/b.mjs:12`) or right after them (`a/b.mjs`:12).
const CITED_RE = /`([^`\n]+?)(?::(\d+))?`(?::(\d+))?/g;

// Every list item under a scope-exclusion heading that names a path, with its citation (if any).
// A heading of the same or higher level ends the section; fenced code is skipped.
export function scopeExclusions(text) {
  const items = [];
  const lines = text.split(/\r?\n/);
  let level = 0;
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const heading = /^(#+)\s/.exec(line);
    if (heading) {
      const m = SCOPE_HEADING_RE.exec(line);
      level = m ? m[1].length : heading[1].length <= level ? 0 : level;
      continue;
    }
    if (!level || !LIST_ITEM_RE.test(line)) continue;
    for (const m of line.matchAll(CITED_RE)) {
      const raw = m[1].trim();
      if (!PATHY_RE.test(raw) || (!raw.includes("/") && !/\.\w{1,6}$/.test(raw))) continue;
      const cited = m[2] ?? m[3];
      const path = raw.replace(/\\/g, "/").replace(/^\.\//, "");
      items.push({ path, line: i + 1, citedLine: cited ? Number(cited) : null });
    }
  }
  return items;
}
