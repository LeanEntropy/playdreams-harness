// Release-version helpers for the collector (plan 1.3 / 1.4): which harness release is current, and
// which reporting projects run code far behind it.
//
// THE CURRENT RELEASE. The `LATEST_VERSION` Worker var when it is set to a valid x.y.z (the owner
// bumps it at release time — README "Release version"); otherwise the highest version any project
// has reported. The var wins because the ingest key is public: a forged batch could claim any
// version, and only the var cannot be forged. Without it the max-seen fallback keeps working with
// no deploy step at all.

export const OUTDATED_MINORS = 10;

/** "1.2.3" / "v1.2.3" -> [1,2,3]; anything else -> null. */
export function parseVersion(s) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(s ?? "").trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

const cmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
const fmt = (v) => v.join(".");

/** The highest valid version among `versions`, or null. */
export function maxVersion(versions = []) {
  let best = null;
  for (const s of versions) {
    const v = parseVersion(s);
    if (v && (!best || cmp(v, best) > 0)) best = v;
  }
  return best ? fmt(best) : null;
}

/** The current release: the pinned var, else the max seen, else null. */
export function currentRelease(env = {}, seenVersions = []) {
  const pinned = parseVersion(env.LATEST_VERSION);
  return pinned ? fmt(pinned) : maxVersion(seenVersions);
}

/**
 * Minor releases between `version` and `latest` (a major step counts as 1000 minors), or null
 * when either is not a valid x.y.z. 0 or below = current.
 */
export function minorsBehind(version, latest) {
  const v = parseVersion(version);
  const l = parseVersion(latest);
  if (!v || !l) return null;
  return (l[0] - v[0]) * 1000 + (l[1] - v[1]);
}

/**
 * Every project whose latest version is `unknown` (blank, "unknown", unparseable) or at least
 * `threshold` minors behind `latest`. Input rows: {project, project_id?, version, last_seen}.
 * Unknown first, then furthest behind. With no known release, nothing can be "behind": only the
 * unknown ones are flagged.
 */
export function outdatedProjects(rows = [], latest, threshold = OUTDATED_MINORS) {
  const out = [];
  for (const r of rows) {
    const behind = minorsBehind(r.version, latest);
    const unknown = !parseVersion(r.version);
    if (!unknown && (behind === null || behind < threshold)) continue;
    out.push({
      project: r.project ?? "",
      projectId: r.project_id ?? "",
      version: r.version || "unknown",
      lastSeen: r.last_seen ?? "",
      behind: unknown ? null : behind,
      reason: unknown ? "unknown" : "behind",
    });
  }
  const rank = (x) => (x.reason === "unknown" ? Number.POSITIVE_INFINITY : x.behind);
  return out.sort((a, b) => rank(b) - rank(a) || String(a.project).localeCompare(b.project));
}

/**
 * One row per project for the outdated check: every `project_status` row (identified projects),
 * plus each legacy events-only project (pre-0.6 clients send no projectId, so they never reach
 * project_status — and they are exactly the old installs this check is for) whose label is not
 * already covered.
 */
export function projectVersions(statusRows = [], legacyRows = []) {
  const named = new Set(statusRows.map((r) => r.project));
  return [...statusRows, ...legacyRows.filter((r) => !named.has(r.project))];
}
