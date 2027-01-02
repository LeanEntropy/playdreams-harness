// Reservation claims in flight, counted by the caps (sol review #7). reserve() writes the claim's
// entry here BEFORE its pending idempotency record and removes it after the reservation event is on
// the ledger, all under ledger.lock. A crash in between leaves the entry, so every later admission
// counts that hold (pendingUsd) and a resumed claim rechecks the caps before its event is appended.
// An entry whose idempotency record never got written (the crash came first) holds nothing.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { readJson, writeJsonAtomic } from "./sprite-studio-fs.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { readEvents } from "./sprite-studio-ledger.mjs";
import { paths } from "./sprite-studio-paths.mjs";

const fileOf = (root) => join(root, "ledger", "pending-claims.json");
// Fail closed: an unreadable index would hide holds, so it refuses every admission instead.
const read = (root) => {
  if (!existsSync(fileOf(root))) return {};
  const v = readJson(fileOf(root), null);
  if (!v || typeof v.claims !== "object" || !v.claims || Array.isArray(v.claims))
    throw new StoreError(
      "LEDGER_CORRUPT",
      "ledger/pending-claims.json is unreadable: reconciliation needed",
    );
  return v.claims;
};
const write = (root, claims) => writeJsonAtomic(fileOf(root), { claims }, paths(root).tmp);

/** Record a claim in flight (caller holds ledger.lock). */
export function addPending(root, key, entry) {
  write(root, { ...read(root), [key]: entry });
}

/** Drop a claim once its reservation event is on the ledger, or it was refused (caller holds the lock). */
export function dropPending(root, key) {
  const c = read(root);
  if (!Object.hasOwn(c, key)) return;
  delete c[key];
  write(root, c);
}

/**
 * The uncounted holds: claims whose idempotency record exists but whose reservation event is not
 * on the ledger yet, minus `except` (the claim being resumed). → [{ key, usd, models, itemUsd, t }].
 */
export function uncountedClaims(root, events, except = null) {
  const onLedger = new Set(events.filter((e) => e.kind === "reserved").map((e) => e.idem));
  const p = paths(root);
  return Object.entries(read(root))
    .filter(([k]) => k !== except && !onLedger.has(k) && readJson(p.idemFile(k), null))
    .map(([key, e]) => ({ key, ...e }));
}

export const modelsOf = (r) =>
  Array.isArray(r.models) ? { models: r.models, itemUsd: r.itemUsd } : {};
export const reservedEvent = (r) => ({
  op: r.operationId,
  t: r.at,
  kind: "reserved",
  usd: r.reservedUsd,
  items: r.items,
  idem: r.idempotencyKey,
  ...modelsOf(r),
  ...(r.calls ? { calls: r.calls } : {}),
});
/** The ledger plus every claim in flight it does not show yet (sol review #7), minus `except`. */
// An uncounted hold is outstanding NOW: it counts in the current run, day and month (`stamp`),
// whenever its claim was made, until its reservation event lands (sol confirmation #7).
export const heldEvents = (root, except = null, stamp = null) => {
  const events = readEvents(root);
  const held = uncountedClaims(root, events, except).map((c) => ({
    op: "pending",
    t: stamp ?? c.t,
    kind: "reserved",
    usd: c.usd,
    // Allocation ids are absent here. Only the model list reliably gives the batch size.
    items:
      Array.isArray(c.models) && c.models.length
        ? c.models.map((_, i) => `${c.key}#${i}`)
        : [c.key],
    idem: c.key,
    ...modelsOf(c),
  }));
  return [...events, ...held];
};
