// The budget is an APPEND-ONLY event log. "Read today's total, compare, then submit" is not
// a cap: two tabs and a CLI can each read $24 against a $25 cap and collectively spend $27.
// The cap here is charged + unresolved-reserved, and an unresolved reservation counts
// forever until something resolves it.
//
// Locking note: the caller already holds ledger.lock (Task 12's transaction) before calling
// appendEvent. This module never takes a lock itself and never rewrites the file — it only
// ever appends one line.
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import { reservationShares } from "./model-budget.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { paths } from "./sprite-studio-paths.mjs";

// "drawn": the generator used part of an item's reservation (generator-spend.mjs). It moves no total.
export const EVENT_KINDS = ["reserved", "submitted", "drawn", "charged", "released", "adjusted"];

// DURABLE append (C2): the row is written AND fsync'd before this returns, so an event we
// acknowledge to a caller (a reservation, a charge) is on disk before the paid POST it guards —
// a crash after that POST can never lose the reservation and leave a charge outside cap accounting.
// fs seams are injectable so a test can prove fsync was invoked. One open/write/fsync/close per row.
export function appendEvent(root, event, deps = {}) {
  const { openFn = openSync, writeFn = writeSync, fsyncFn = fsyncSync, closeFn = closeSync } = deps;
  if (!EVENT_KINDS.includes(event.kind))
    throw new StoreError("BAD_FIELD", `ledger kind must be one of ${EVENT_KINDS.join(" | ")}`);
  if (typeof event.op !== "string" || !event.op)
    throw new StoreError("BAD_FIELD", "every ledger event carries an operationId");
  const row = { t: new Date().toISOString(), ...event };
  const file = paths(root).ledgerEvents;
  mkdirSync(dirname(file), { recursive: true });
  const fd = openFn(file, "a");
  try {
    writeFn(fd, `${JSON.stringify(row)}\n`);
    fsyncFn(fd);
  } finally {
    closeFn(fd);
  }
  return row;
}

export function readEvents(root, { since } = {}) {
  let text = "";
  try {
    text = readFileSync(paths(root).ledgerEvents, "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") return [];
    throw new StoreError(
      "LEDGER_UNREADABLE",
      "Cannot verify spend. The user can restore read access to ledger/events.jsonl " +
        "and retry with the ! prefix or in a terminal.",
    );
  }
  // Read back on Windows, Linux and macOS alike, so split on either line ending, and a trailing
  // "\r" a bare "\n" split would leave dangling is stripped by trim() before parse.
  const raw = text.split(/\r\n|\r|\n/);
  // The index of the LAST non-empty line — the ONLY position a torn line is tolerable. Because
  // appendEvent fsyncs each row whole before returning, an unparseable line can be an in-flight
  // crash artifact ONLY at the very end (a write that never acknowledged). A torn line anywhere
  // earlier corrupts an event fsync already acknowledged — e.g. a committed reservation — so it
  // must be DETECTED, never silently dropped into a lost-reservation / silent-zero settlement.
  let lastNonEmpty = -1;
  for (let i = raw.length - 1; i >= 0; i--)
    if (raw[i].trim() !== "") {
      lastNonEmpty = i;
      break;
    }
  const rows = [];
  for (let i = 0; i < raw.length; i++) {
    const line = raw[i].trim();
    if (!line) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      if (i !== lastNonEmpty)
        throw new StoreError(
          "LEDGER_CORRUPT",
          `ledger event log corrupt at line ${i + 1}: a durably-appended event is unreadable — reconciliation needed`,
        );
      // else: a torn TRAILING line from an unacknowledged in-flight append — tolerated, skip.
    }
  }
  return since ? rows.filter((r) => String(r.t ?? "") >= since) : rows;
}

export function replayLedger(events) {
  const items = new Map(); // `${op}/${item}` -> { op, item, share, submitted, resolved }
  let chargedUsd = 0;
  for (const e of events) {
    if (e.kind === "reserved") {
      const shares = reservationShares(e);
      for (const [i, id] of (e.items ?? []).entries())
        items.set(`${e.op}/${id}`, {
          op: e.op,
          item: id,
          share: shares[i],
          submitted: false,
          resolved: false,
        });
      continue;
    }
    if (e.kind === "submitted") {
      for (const id of e.items ?? []) {
        const rec = items.get(`${e.op}/${id}`);
        if (rec) rec.submitted = true;
      }
      continue;
    }
    const rec = items.get(`${e.op}/${e.item}`);
    if (e.kind === "charged") {
      chargedUsd += e.usd ?? 0;
      if (rec) rec.resolved = true;
    } else if (e.kind === "released") {
      if (rec) rec.resolved = true;
    } else if (e.kind === "adjusted") {
      chargedUsd += e.usd ?? 0;
      // An adjustment is a statement about the real amount, so once one exists the item's
      // reservation estimate must stop counting too — otherwise an `adjusted` that arrives
      // before any `charged`/`released` (a correction posted early, or a caller bug) leaves the
      // item's share still counted as reserved/unknown ON TOP OF the adjustment delta, inflating
      // totalAgainstCap by the full share. Terminal, exactly like `charged`.
      if (rec) rec.resolved = true;
    }
  }
  let reservedUsd = 0;
  let unknownUsd = 0;
  const unresolved = [];
  for (const rec of items.values()) {
    if (rec.resolved) continue;
    unresolved.push({ op: rec.op, item: rec.item, usd: rec.share, submitted: rec.submitted });
    if (rec.submitted) unknownUsd += rec.share;
    else reservedUsd += rec.share;
  }
  return {
    chargedUsd,
    reservedUsd,
    unknownUsd,
    totalAgainstCap: chargedUsd + reservedUsd + unknownUsd,
    unresolved,
  };
}
