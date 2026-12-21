// WHAT PRODUCED THIS RECORD, and on whose trigger. The header line each memory record carries, so
// "did my /save-context actually run?" is answerable from the file rather than from memory.
//
// There is exactly ONE summariser and it is mechanical (summary-extractive.mjs). That is the design,
// not a downgrade: a PreCompact hook is an unattended subprocess with no session to reason in.
// Judgement is the SESSION's job — see /save-context and the pinned region of the daily log.
//
// It reports; it never decides.

export const SUMMARY_MARK = "summary: mechanical";

/**
 * The header line both memory records carry, e.g.
 *   `> Updated by PreCompact hook — trigger: manual · summary: mechanical — at <iso>`
 * `verb` is "Updated" (session-notes) or "Generated" (the dated log).
 */
export function provenanceLine({ verb = "Updated", trigger = "compaction" } = {}) {
  return `> ${verb} by PreCompact hook — trigger: ${trigger} · ${SUMMARY_MARK} — at ${new Date().toISOString()}`;
}

/** The provenance line of a memory record, or "" when it carries none (a pre-fix file). */
export function readProvenance(content) {
  for (const line of String(content ?? "")
    .split("\n")
    .slice(0, 8)) {
    if (line.startsWith("> ") && line.includes(SUMMARY_MARK)) {
      return line.trim();
    }
  }
  return "";
}

/**
 * WHAT the save preserved, as printed lines. On the automatic hook path this is a log; on a manual
 * `/save-context` run it is the entire visible result, so it names the transcript, the summariser,
 * the section counts and the resulting file sizes — a save the user cannot inspect is one they
 * cannot decide to trust.
 */
export function formatSaveReport(r = {}) {
  const s = r.summary;
  const out = [
    `[save] trigger: ${r.trigger} · transcript via ${r.transcript?.source}: ${r.transcript?.path}`,
    `[save] messages read: ${r.messages} (${r.users} user, ${r.messages - r.users} assistant)`,
    "[save] summary: mechanical (typed handoff, user requests, tool identifiers, anchors) — judgement is the session's:" +
      " write decisions and dead ends above the <!-- precompact:auto --> marker, which every save pins",
  ];
  if (s) {
    out.push(
      `[save] sections: ${(r.handoff ?? []).length} handoff field(s), ${s.tasks.length} user request(s), ${s.touched.length} identifier line(s)`,
    );
  }
  // The anchor block's shape is `- <category>: <id> (<n>), <id> (<n>)`, so the `(n)` frequency
  // suffixes count the identifiers and the bullets count the categories.
  const text = String(r.anchors ?? "");
  const ids = text.match(/\(\d+\)/g)?.length ?? 0;
  const cats = text.match(/^- /gm)?.length ?? 0;
  out.push(
    `[save] anchors: ${ids} identifier(s) across ${cats} categor${cats === 1 ? "y" : "ies"}`,
  );
  for (const f of r.files ?? []) out.push(`[save] wrote ${f.rel} (${f.chars} chars)`);
  out.push(
    '[save] detail these records cannot hold stays searchable: node .playdreams/scripts/transcript-search.mjs "<term>"',
  );
  return out.join("\n");
}
