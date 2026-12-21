// `telemetry-sync --resend <stream>` (plan 1.7): re-send one local stream in full, once, to repair
// what the collector holds — e.g. a field project's cost ledger, whose RunComfy model ids were mangled
// by the pre-0.2 anonymizer. Idempotent through the 0.6 ids: every row carries the same eventId a
// normal send stamps (its own, or the deterministic legacy one), so the collector keeps one copy
// however often this runs, and the report hides a legacy row once its re-sent copy arrived. The
// cursor is never touched: the normal incremental sync is unaffected.
import { CHUNK_ROWS, payloadOf } from "./telemetry-chunks.mjs";

// CLI name -> stream key (lib/telemetry-cursor.mjs CURSOR_KEYS).
export const RESEND_STREAMS = { cost: "costs" };

/**
 * Send every row of the named stream in chunks. `collect({only, rewind})` returns the stream's
 * entries (telemetry-sync's collectEntries, bound to its roots). Returns {ok, total, sent}; a
 * failing `send` throws after the chunks already accepted (`.sent` on the error).
 */
export async function resendStream({ name, collect, meta, send, dry = false, log = () => {} }) {
  const stream = RESEND_STREAMS[name];
  if (!stream) {
    log(`--resend takes one of: ${Object.keys(RESEND_STREAMS).join(", ")} (got "${name ?? ""}").`);
    return { ok: false, total: 0, sent: 0 };
  }
  const { entries } = collect({ only: stream, rewind: true });
  if (dry) {
    log(`DRY RUN — would re-send ${entries.length} ${name} row(s); the cursor is not touched.`);
    return { ok: true, total: entries.length, sent: 0 };
  }
  let sent = 0;
  for (let i = 0; i < entries.length; i += CHUNK_ROWS) {
    const chunk = entries.slice(i, i + CHUNK_ROWS);
    try {
      await send(payloadOf(meta, chunk));
    } catch (err) {
      err.sent = sent;
      throw err;
    }
    sent += chunk.length;
  }
  log(`re-sent ${sent} ${name} row(s); the collector keeps one copy of each (eventId).`);
  return { ok: true, total: entries.length, sent };
}

/** The CLI branch: run, report, release the lock, exit (2 on a bad stream name). */
export async function runResend({ argv, release, log, ...rest }) {
  const name = argv[argv.indexOf("--resend") + 1];
  let usage = false;
  try {
    usage = !(await resendStream({ name, log, ...rest })).ok;
  } catch (err) {
    log(
      `re-send failed after ${err.sent ?? 0} row(s) (${err.message}); run it again — nothing is counted twice.`,
    );
  } finally {
    release();
  }
  if (usage) process.exit(2);
  process.exit(0);
}
