// THE SESSIONSTART INJECTION PROJECTION. Pure — node-builtins only, no side effects, no file
// writes. It decides what SMALL projection of each memory source the SessionStart banner
// re-injects, under a hard total ceiling.
//
// This is the OTHER half of the memory budget, and it is deliberately SEPARATE from storage.
// memory-write.mjs bounds what lands ON DISK (6000 chars/file, unchanged). This module bounds
// what the banner RE-INJECTS every session — a thing the write budget never actually did, since
// a pinned-exception file could store (and therefore inject) far more than 6000 chars. The full
// record stays on disk; the banner gets a handoff-sized projection and a pointer to the rest.
//
// "chars" everywhere = UTF-16 code units (String.length), matching the bounded write.
import { ANCHOR_MARK } from "../hooks/transcript-anchors.mjs";
import { AUTO_MARK } from "./memory-daily.mjs";

// Per-source injection budgets (chars). Sized so the normal AND worst case sum below the ceiling,
// so capTotalInjection is a backstop that essentially never fires (see _memory-budget.md).
export const MEMORY_INJECT_BUDGET = 1500; // MEMORY.md, injected whole up to this
export const DAILY_PINNED_INJECT_TODAY = 2500;
export const DAILY_PINNED_INJECT_YESTERDAY = 1500;
export const ANCHORS_INJECT_TODAY = 500;
export const ANCHORS_INJECT_YESTERDAY = 400;
export const NOTES_INJECT_BUDGET = 800;
export const SESSIONSTART_INJECTION_CEILING = 9000;

// Banner section headers — capTotalInjection locates droppable sections by these exact lines.
// session-banner.mjs's composeBanner emits the same literals; session-banner.test.mjs asserts the
// two never drift, so these stay copies rather than a runtime import (composeBanner must not
// depend on this newer module at import time — SessionStart must never fail to load).
export const GAME_MEMORY_HEADER = "=== GAME MEMORY (permanent facts) ===";
export const SESSION_NOTES_HEADER = "=== SESSION NOTES (current status) ===";
export const sessionLogHeader = (date) => `=== SESSION LOG: ${date} ===`;
const SESSION_LOG_RE = /^=== SESSION LOG: .+ ===$/;
const ANY_HEADER_RE = /^=== .+ ===$/;

// The recovery pointer every projected section ends with — names the on-disk file (recovers
// hand-authored pinned text) AND transcript-search.mjs (recovers dropped auto detail).
export const HANDOFF_PREFIX = "[handoff]";
function handoffLine(filePath) {
  return `${HANDOFF_PREFIX} full log: ${filePath} — dropped detail: node .playdreams/scripts/transcript-search.mjs "<term>"`;
}

// Keep whole lines from the top of `s` until adding the next would exceed `room` chars. A line
// boundary is never mid-line, mid-heading, mid-list-item or mid-identifier — the truncation
// guarantee the whole module rests on.
function keepLines(s, room) {
  if (room <= 0) return "";
  const lines = String(s).split("\n");
  const out = [];
  let used = 0;
  for (const line of lines) {
    const add = out.length ? line.length + 1 : line.length; // +1 for the rejoining "\n"
    if (used + add > room) break;
    out.push(line);
    used += add;
  }
  return out.join("\n");
}

// The truncation notice, exported so the #13 diagnostic (memory-status.mjs) finds the kept prefix
// with the very string this module writes — the report cannot disagree with the injection.
export const truncationNotice = (filePath) => `\n[truncated — full handoff in ${filePath}]`;

// Boundary-safe truncate with an explicit notice pointing at the on-disk file.
function truncatePinned(text, budget, filePath) {
  const s = String(text ?? "").replace(/\s+$/, "");
  if (budget == null || s.length <= budget) return s;
  const notice = truncationNotice(filePath);
  const kept = keepLines(s, Math.max(0, budget - notice.length));
  return kept + notice;
}

// PINNED region: everything ABOVE the first AUTO_MARK line. Marker parsing is BY LINE (a line
// whose trimmed text starts with the marker), so marker-like text inside prose never triggers,
// and the FIRST AUTO_MARK line wins for the boundary. Marker-less → the whole content is pinned.
function pinnedRegion(text) {
  const lines = String(text).split("\n");
  const i = lines.findIndex((l) => l.trim().startsWith(AUTO_MARK));
  return (i < 0 ? lines : lines.slice(0, i)).join("\n").replace(/\s+$/, "");
}

// ANCHORS slice: from the first ANCHOR_MARK line to EOF. Absent (heavy days drop it from disk) →
// contributes nothing, no error.
function anchorsRegion(text) {
  const lines = String(text).split("\n");
  const i = lines.findIndex((l) => l.trim().startsWith(ANCHOR_MARK));
  return i < 0 ? "" : lines.slice(i).join("\n").replace(/\s+$/, "");
}

/**
 * Project a daily log for injection: pinned region (boundary-safe truncated at `pinnedBudget`
 * with a notice) + anchors slice (`ANCHOR_MARK`→EOF, capped at `anchorsBudget`, absent-tolerant)
 * + a one-line pointer. NO auto-region bullets. Returns a string (possibly empty-ish, just the
 * pointer, if the file had no pinned content and no anchors).
 */
export function projectDailyForInjection(content, { pinnedBudget, anchorsBudget, filePath } = {}) {
  const text = String(content ?? "");
  const pinned = truncatePinned(pinnedRegion(text), pinnedBudget, filePath);
  const anchorsRaw = anchorsRegion(text);
  const anchors =
    anchorsBudget == null || anchorsRaw.length <= anchorsBudget
      ? anchorsRaw
      : keepLines(anchorsRaw, anchorsBudget);
  const parts = [];
  if (pinned) parts.push(pinned);
  if (anchors) parts.push(anchors);
  parts.push(handoffLine(filePath));
  return parts.join("\n\n");
}

/**
 * Project session-notes.md: all-pinned (it carries no AUTO_MARK), boundary-safe truncated at
 * `budget` with a notice, plus the same pointer.
 */
export function projectNotesForInjection(content, { budget, filePath } = {}) {
  const pinned = truncatePinned(String(content ?? ""), budget, filePath);
  const parts = [];
  if (pinned) parts.push(pinned);
  parts.push(handoffLine(filePath));
  return parts.join("\n\n");
}

/** Cap MEMORY.md (permanent facts) at `budget`, injected whole, boundary-safe. */
export function capForInjection(content, budget, filePath = "MEMORY.md") {
  return truncatePinned(String(content ?? ""), budget, filePath);
}

// Per-role daily budgets — the single place today/yesterday map to their pinned/anchor budgets.
export const DAILY_BUDGETS = {
  today: { pinnedBudget: DAILY_PINNED_INJECT_TODAY, anchorsBudget: ANCHORS_INJECT_TODAY },
  yesterday: {
    pinnedBudget: DAILY_PINNED_INJECT_YESTERDAY,
    anchorsBudget: ANCHORS_INJECT_YESTERDAY,
  },
};

// Thin call-site helpers that bind each source to its budget, so session-banner stays compact.
export const injectMemory = (content, filePath) =>
  capForInjection(content, MEMORY_INJECT_BUDGET, filePath);
export const injectNotes = (content, filePath) =>
  projectNotesForInjection(content, { budget: NOTES_INJECT_BUDGET, filePath });
export const injectDaily = (content, role, filePath) =>
  projectDailyForInjection(content, { ...DAILY_BUDGETS[role], filePath });

// ── capTotalInjection: the deterministic backstop on the final rendered payload ──────────────

const matcherFn = (m) => (typeof m === "function" ? m : (l) => m.test(l));

function nthMatch(lines, matcher, occurrence) {
  const test = matcherFn(matcher);
  let seen = -1;
  for (let i = 0; i < lines.length; i++) {
    if (test(lines[i]) && ++seen === occurrence) return i;
  }
  return -1;
}

// A section runs from its header line to the next section header, or to just past its handoff
// pointer (projected sections end with one), whichever comes first; else to EOF.
function sectionEnd(lines, start) {
  for (let i = start + 1; i < lines.length; i++) {
    if (ANY_HEADER_RE.test(lines[i])) return i;
    if (lines[i].startsWith(HANDOFF_PREFIX)) return i + 1;
  }
  return lines.length;
}

function dropSection(lines, matcher, occurrence) {
  const start = nthMatch(lines, matcher, occurrence);
  if (start < 0) return lines;
  let end = sectionEnd(lines, start);
  while (end < lines.length && lines[end] === "") end++; // eat the trailing blank line
  return lines.slice(0, start).concat(lines.slice(end));
}

// Remove just the anchors sub-block of a section, keeping its pinned region and the pointer.
function dropSectionAnchors(lines, matcher, occurrence) {
  const start = nthMatch(lines, matcher, occurrence);
  if (start < 0) return lines;
  const end = sectionEnd(lines, start);
  const rel = lines.slice(start, end).findIndex((l) => l.trim().startsWith(ANCHOR_MARK));
  if (rel < 0) return lines;
  let anchorStart = start + rel;
  let anchorEnd = end;
  if (end - 1 >= 0 && lines[end - 1].startsWith(HANDOFF_PREFIX)) anchorEnd = end - 1;
  while (anchorEnd > anchorStart && lines[anchorEnd - 1] === "") anchorEnd--; // trim inner blanks
  while (anchorStart > start && lines[anchorStart - 1] === "") anchorStart--; // and the separator
  return lines.slice(0, anchorStart).concat(lines.slice(anchorEnd));
}

function hardTruncate(s, ceiling) {
  const notice = "\n[injection capped at the SessionStart ceiling — full logs on disk]";
  return keepLines(s, Math.max(0, ceiling - notice.length)) + notice;
}

// The memory status lines ([memory] / [auto-memory], memory-status.mjs) sit above the memory
// sections. Over the ceiling they are withheld FIRST — with the one blank line that follows their
// block, so what remains is exactly the banner composed without them — and a single pointer takes
// their place only if it still fits after the memory drops. A status line never costs memory.
export const STATUS_POINTER =
  "[memory] status notices withheld for space — run: node .playdreams/scripts/memory-write.mjs --check";
const STATUS_LINE_RE = /^\[(?:memory|auto-memory)\] /;
const isMemoryHeader = (l) =>
  l === GAME_MEMORY_HEADER || l === SESSION_NOTES_HEADER || SESSION_LOG_RE.test(l);

function withholdStatus(lines) {
  const firstMemory = lines.findIndex(isMemoryHeader);
  const stop = firstMemory < 0 ? lines.length : firstMemory;
  const drop = new Set();
  for (let i = 0; i < stop; i++) if (STATUS_LINE_RE.test(lines[i])) drop.add(i);
  if (!drop.size) return { lines, at: -1 };
  const last = Math.max(...drop);
  if (lines[last + 1] === "") drop.add(last + 1);
  return { lines: lines.filter((_, i) => !drop.has(i)), at: Math.min(...drop) };
}

/**
 * Deterministic BACKSTOP on the FINAL rendered banner. Drops the lowest-priority memory parts
 * first until the payload fits `ceiling`; a final hard-truncate guarantees the result is ALWAYS
 * ≤ ceiling. Keep-priority high→low: MEMORY.md → today pinned → session-notes → today anchors →
 * yesterday pinned → yesterday anchors (so they drop in the reverse of that order).
 * Memory status lines are withheld before any memory part (withholdStatus).
 */
export function capTotalInjection(final, ceiling = SESSIONSTART_INJECTION_CEILING) {
  let lines = String(final).split("\n");
  let at = -1;
  if (String(final).length > ceiling) ({ lines, at } = withholdStatus(lines));
  const drops = [
    (l) => dropSectionAnchors(l, SESSION_LOG_RE, 1), // yesterday anchors (2nd session log)
    (l) => dropSection(l, SESSION_LOG_RE, 1), // yesterday pinned
    (l) => dropSectionAnchors(l, SESSION_LOG_RE, 0), // today anchors (1st session log)
    (l) => dropSection(l, (x) => x === SESSION_NOTES_HEADER, 0), // session-notes
    (l) => dropSection(l, SESSION_LOG_RE, 0), // today pinned
    (l) => dropSection(l, (x) => x === GAME_MEMORY_HEADER, 0), // game memory
  ];
  for (const drop of drops) {
    if (lines.join("\n").length <= ceiling) break;
    lines = drop(lines);
  }
  if (at >= 0 && lines.join("\n").length + STATUS_POINTER.length + 1 <= ceiling)
    lines.splice(at, 0, STATUS_POINTER);
  const out = lines.join("\n");
  return out.length <= ceiling ? out : hardTruncate(out, ceiling);
}
