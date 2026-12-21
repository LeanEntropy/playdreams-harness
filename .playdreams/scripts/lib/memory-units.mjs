// The markdown UNIT model the bounded memory write is built on: what a droppable "entry" is,
// and how the recovery overflow is trimmed without ever splitting one. Split out of
// memory-write.mjs (300-line ceiling); the rules and their reasoning are unchanged.

const BULLET = /^\s*(?:[-*+]\s|\d+[.)]\s)/;
// A bullet whose whole body is parenthesised is boilerplate the formatter emits for an empty
// section ("- (no tool calls captured)"). It carries no fact, so it is dropped before anything
// that does.
const PLACEHOLDER = /^\s*(?:[-*+]|\d+[.)])\s*\(.*\)\s*$/;

export { BULLET, PLACEHOLDER };

/**
 * Split markdown into units that concatenate back to the exact input. Bullet lines are the
 * droppable ENTRIES; headings, prose, HTML comments and blank lines are pinned structure, so a
 * budgeted file keeps its shape. `pinBefore` pins every unit starting before that character
 * offset — how the daily log's hand-written section above the precompact:auto marker is
 * protected from the budget.
 */
export function markdownUnits(content, { pinBefore = 0 } = {}) {
  const lines = String(content).match(/[^\n]*\n|[^\n]+/g) ?? [];
  const units = [];
  let offset = 0;
  for (const text of lines) {
    const droppable = offset >= pinBefore && BULLET.test(text);
    units.push({ text, offset, pinned: !droppable, priority: PLACEHOLDER.test(text) ? 0 : 1 });
    offset += text.length;
  }
  return units;
}

/**
 * Trim the recovery overflow to `cap` characters AT ENTRY BOUNDARIES, oldest first.
 *
 * It used to slice at a character offset (`content.slice(-cap)`), which decapitated whatever
 * entry straddled the cut and said nothing about what it had thrown away — so the file claimed
 * to be "the full record" while silently holding a half-line. Whole units go, oldest first, and
 * the count of DISCARDED entries comes back so the warning and the SessionStart line can say it.
 *
 * Returns `{ text, discarded }`; `discarded` counts bullet entries only, since dropping a blank
 * line or a heading loses no fact.
 */
export function trimOverflow(content, cap, { splitEntries = markdownUnits } = {}) {
  const full = String(content);
  if (full.length <= cap) return { text: full, discarded: 0 };
  let units = splitEntries(full);
  // A splitter that does not reconstruct the input exactly cannot be trusted to reassemble it.
  if (units.map((u) => u.text).join("") !== full) units = [{ text: full }];

  let start = 0;
  let size = full.length;
  let discarded = 0;
  let notice = "";
  for (;;) {
    notice = overflowNotice(discarded, cap);
    if (notice.length + size <= cap || start >= units.length) break;
    const u = units[start++];
    size -= u.text.length;
    if (BULLET.test(u.text)) discarded += 1;
  }
  return {
    text:
      notice +
      units
        .slice(start)
        .map((u) => u.text)
        .join(""),
    discarded,
  };
}

/** The one sentence the trimmed overflow, the write warning and the banner all repeat. */
export function overflowNotice(discarded, cap) {
  return `<!-- overflow is full; ${discarded} oldest entr${discarded === 1 ? "y" : "ies"} discarded to fit ${cap} characters -->\n`;
}

/**
 * One aggregate SessionStart line summarising every pending overflow file, or "" when there are
 * none. Daily logs (`YYYY-MM-DD.md.overflow.md`) collapse to a date range; session-notes overflow
 * is flagged as `notes`; anything else is named by basename. The count and the prune command are
 * always present. ONE line for all files, not one per file — the banner re-injects its own output,
 * so a per-file list would itself grow the injection tax this system exists to cut.
 */
export function overflowSummaryLine(names) {
  if (!names.length) return "";
  const dates = [];
  let notes = false;
  const other = [];
  for (const name of names) {
    const base = name.replace(/\.overflow\.md$/, "");
    const m = base.match(/^(\d{4}-\d{2}-\d{2})\.md$/);
    if (m) dates.push(m[1]);
    else if (base === "session-notes.md") notes = true;
    else other.push(base);
  }
  dates.sort();
  const parts = [];
  if (dates.length === 1) parts.push(`daily ${dates[0]}`);
  else if (dates.length > 1) {
    const [lo, hi] = [dates[0], dates.at(-1)];
    parts.push(`daily ${lo}–${lo.slice(0, 4) === hi.slice(0, 4) ? hi.slice(5) : hi}`);
  }
  if (notes) parts.push("notes");
  if (other.length) parts.push(...other.sort());
  const detail = parts.length ? ` (${parts.join("; ")})` : "";
  return `[memory] overflow: ${names.length} file(s)${detail} — review and commit, then: node .playdreams/scripts/memory-write.mjs --prune-overflow`;
}

/** The header line of an overflow record — what the SessionStart banner reads back and reprints. */
export function overflowHeader(label, droppedCount, stamp, budgetChars, discarded) {
  const plural = droppedCount === 1 ? "y" : "ies";
  const lost = discarded
    ? `; overflow is full, ${discarded} oldest entr${discarded === 1 ? "y" : "ies"} discarded`
    : "";
  return `<!-- memory-overflow: ${label} — ${droppedCount} entr${plural} dropped at ${stamp} to fit a ${budgetChars}-char budget${lost} -->\n\n`;
}
