// THE RENDERING HALF of the advisory staleness read. Split from `knowledge-staleness.mjs` only
// because the two together run past the 300-line ceiling; the arithmetic lives there, the text
// lives here, and `runReport` is the one place the two meet plus the git and reference lookups.
//
// The CLI's verdict is `pass` when the report ran and `unverifiable` when the coverage gate is not
// met. It is NEVER `fail` — staleness is advice, and a gate that can fail on advice is a gate.
import { referenceGraph } from "./knowledge-classes.mjs";
import {
  coverage,
  lastChangedMap,
  MIN_SESSIONS_OBSERVED,
  MIN_WINDOW_DAYS,
  RECENT_WITHIN_DAYS,
  STALE_AFTER_DAYS,
  stalenessRows,
} from "./knowledge-staleness.mjs";
import { table } from "./telemetry-report.mjs";
import { unverifiable, verdict } from "./verdict.mjs";

const day = (ts) => (ts ? String(ts).slice(0, 10) : "-");
const count = (rows, v) => rows.filter((r) => r.verdict === v).length;

export function coverageLine(cov) {
  const state = cov.sufficient ? "coverage sufficient" : "coverage INSUFFICIENT";
  const missing = cov.missing.length ? ` — missing: ${cov.missing.join("; ")}` : "";
  const since = cov.staleByDays == null ? "no rows" : `newest ${cov.staleByDays}d old`;
  return `coverage: ${cov.sessions} distinct sessions over ${cov.windowDays}d observed, ${since} (need >= ${MIN_SESSIONS_OBSERVED} sessions, >= ${MIN_WINDOW_DAYS}d observed, newest <= ${RECENT_WITHIN_DAYS}d) — ${state}${missing}`;
}

// A protected class is a COMPUTED exemption, so it can grow without anyone deciding it should: the
// "referenced by another doc" rule quietly reached 153 of 159 files, at which point the report was
// reporting on six. A class that covers nearly everything is a broken rule, not a well-maintained
// tree — and that is arithmetic, so it says so itself instead of waiting to be noticed.
export const PROTECTED_OVERREACH_SHARE = 0.6;

export function protectedOverreach(rows) {
  if (!rows.length) return null;
  const protectedCount = count(rows, "pinned") + count(rows, "must-retain");
  const share = protectedCount / rows.length;
  if (share <= PROTECTED_OVERREACH_SHARE) return null;
  return `[!] protected class covers ${Math.round(share * 100)}% of the inventory (${protectedCount}/${rows.length}) — the RULE is suspect, not the tree`;
}

/** The whole report as text. `all` additionally lists the protected files and why each is safe. */
export function renderStaleness(rows, cov, { all = false } = {}) {
  const listed = (v) => rows.filter((r) => r.verdict === v);
  const out = [
    `KNOWLEDGE STALENESS — ADVISORY. Ages unconsulted docs after ${STALE_AFTER_DAYS}d. Never a gate, never an archive.`,
    "",
    coverageLine(cov),
    "",
    `verdicts: ${["active", "unconsulted", "stale", "pinned", "must-retain", "insufficient-data"]
      .map((v) => `${v} ${count(rows, v)}`)
      .join(" · ")} (of ${rows.length} canonical knowledge files)`,
  ];
  const overreach = protectedOverreach(rows);
  if (overreach) out.push("", overreach);
  if (!cov.sufficient) {
    out.push(
      "",
      "Nothing is flagged: with this little log, 'never read' describes the sample, not the doc.",
    );
    return out.join("\n");
  }
  const cols = ["path", "kind", "last read", "last changed", "sessions", "why"];
  const cells = (r) => [
    r.path,
    r.docKind,
    day(r.lastReadAt),
    day(r.lastChangedAt),
    r.distinctSessions,
    r.reason,
  ];
  out.push(
    "",
    `stale (${listed("stale").length}) — neither read nor maintained for ${STALE_AFTER_DAYS}d; read them before you trust them`,
    table(cols, listed("stale").map(cells)),
    "",
    `unconsulted (${listed("unconsulted").length}) — zero reads, but not yet old enough to mean anything`,
    table(cols, listed("unconsulted").map(cells)),
    "",
    `protected: ${count(rows, "pinned")} pinned, ${count(rows, "must-retain")} must-retain — these never age (--all lists them)`,
  );
  if (all)
    out.push(
      "",
      table(
        ["path", "class", "reason"],
        rows.filter((r) => r.class !== "unprotected").map((r) => [r.path, r.class, r.reason]),
      ),
    );
  return out.join("\n");
}

/**
 * Gather (git + references), classify, render. Returns `{text, rows, coverage, verdict}` so the
 * tests can assert on the data and the CLI can print the text.
 */
export function runReport({
  inventory,
  events,
  root = ".",
  now = Date.now(),
  all = false,
  json = false,
  fsLike,
  runGit,
}) {
  const canonical = inventory.filter((e) => !e.rel.replaceAll("\\", "/").startsWith(".claude/"));
  // `fsLike` is the STAT source for the mtime fallback only — the reference scan always reads the
  // real tree under `root`, which in a test is a real temp directory.
  const references = canonical.length ? referenceGraph(inventory, root) : new Map();
  const lastChanged = lastChangedMap(
    canonical.map((e) => e.rel),
    root,
    { runGit, ...(fsLike ? { fsLike } : {}) },
  );
  const cov = coverage(events, { now });
  const rows = stalenessRows({ inventory, events, lastChanged, references, now });
  // An empty inventory is a broken instrument, not a clean bill of health (verdict.mjs would
  // refuse the pass anyway — this just says WHY).
  const v = !rows.length
    ? unverifiable("no knowledge files were discovered on disk — the inventory found nothing", {
        of: 0,
        unit: "knowledge file(s)",
      })
    : cov.sufficient
      ? verdict({
          status: "pass",
          checked: rows.length,
          of: rows.length,
          unit: "knowledge file(s)",
          detail: `${count(rows, "stale")} stale, ${count(rows, "unconsulted")} unconsulted — advisory`,
        })
      : unverifiable(`telemetry coverage too narrow to age anything — ${cov.missing.join("; ")}`, {
          of: rows.length,
          unit: "knowledge file(s)",
        });
  const text = json
    ? JSON.stringify({ coverage: cov, rows }, null, 2)
    : renderStaleness(rows, cov, { all });
  return { text, rows, coverage: cov, verdict: v };
}
