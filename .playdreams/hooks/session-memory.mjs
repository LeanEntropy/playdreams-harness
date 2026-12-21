// SessionStart hook for the WEB TRACK: the harness memory system and the telemetry flush, in ONE
// process, plus the [sign-in] line when a PlayDreams key was refused — no ledger summary, offers,
// ownership reset or engine sync (those are
// session-dispatch.mjs, the production SessionStart). Injects the same memory sections the
// production banner does (MEMORY.md, session notes, today's and yesterday's log), through the same
// injection budgets and the same total ceiling, so a session resumes with the same context.
// Contract: stdout is injected as session context; exit 0 always; every part fails open.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import {
  capTotalInjection,
  GAME_MEMORY_HEADER,
  injectDaily,
  injectMemory,
  injectNotes,
  SESSION_NOTES_HEADER,
  sessionLogHeader,
} from "../scripts/memory-inject.mjs";
import { datedMemory, GAME_MEMORY, SESSION_NOTES } from "../scripts/paths.mjs";

// The typed "where you left off" note, first — loaded defensively like the production banner does.
const { readHandoffSection } = await import("../scripts/handoff-note.mjs").catch(() => ({}));

// session-notes.md shows only with real content (same rule as session-banner.mjs).
const hasNotes = (c) =>
  String(c)
    .split(/\r?\n/)
    .some((l) => l !== "" && !l.startsWith("<!--"));

/** The memory part of the SessionStart context for `root`, capped to the injection ceiling. */
export function memoryContext(root, now = new Date(), warnings = []) {
  const read = (rel) =>
    existsSync(join(root, rel)) ? readFileSync(join(root, rel), "utf8") : null;
  const day = (d) => d.toISOString().slice(0, 10);
  const out = [];
  const section = (header, body) => out.push(header, String(body).replace(/\s+$/, ""), "");
  if (warnings.length) out.push(...warnings, "");
  const handoff = readHandoffSection?.(root);
  if (handoff) section(handoff.header, handoff.content);
  const mem = read(GAME_MEMORY);
  if (mem !== null) section(GAME_MEMORY_HEADER, injectMemory(mem, GAME_MEMORY));
  const notes = read(SESSION_NOTES);
  if (notes !== null && hasNotes(notes))
    section(SESSION_NOTES_HEADER, injectNotes(notes, SESSION_NOTES));
  for (const [d, role] of [
    [now, "today"],
    [new Date(now.getTime() - 86_400_000), "yesterday"],
  ]) {
    const rel = datedMemory(day(d));
    const c = read(rel);
    if (c !== null) section(sessionLogHeader(day(d)), injectDaily(c, role, rel));
  }
  const text = out.join("\n").replace(/\n+$/, "");
  return text ? capTotalInjection(text) : "";
}

if (isEntrypoint(import.meta.url)) {
  const root = process.env.CLAUDE_PROJECT_DIR || process.cwd();
  try {
    const [{ readStdinJson }, { writeSessionRecord }] = await Promise.all([
      import("./hook-io.mjs"),
      import("../scripts/session-record.mjs"),
    ]);
    // The session id lets /save-context find THIS session's transcript; stdin is raced so a
    // runtime that attaches none never hangs session start.
    const input = await Promise.race([
      readStdinJson().catch(() => ({})),
      new Promise((r) => setTimeout(() => r({}), 500).unref?.()),
    ]);
    const sessionId = input?.session_id || process.env.CLAUDE_SESSION_ID;
    if (sessionId) writeSessionRecord(root, { sessionId });
  } catch {
    /* never block a session on its own bookkeeping */
  }
  try {
    // A refused PD key is flagged first; no key or a trial says nothing (local reads only).
    const { signInBannerLine } = await import("../scripts/lib/pd-key-banner.mjs");
    const line = signInBannerLine(root);
    if (line) console.log(line);
  } catch {
    /* never block a session on the key check */
  }
  try {
    const { memoryWarnings } = await import("../scripts/memory-status.mjs");
    const text = memoryContext(root, new Date(), memoryWarnings(root, { record: true }));
    if (text) console.log(text);
  } catch {
    /* never block a session on memory */
  }
  try {
    const { flushTelemetry } = await import("./telemetry-flush.mjs");
    flushTelemetry();
  } catch {
    /* never block a session on telemetry */
  }
  process.exit(0);
}
