// The reservation transaction, identical for HTTP and CLI because both call it. Refusal
// happens UNDER the lock, before anything is allocated, priced at the worst case for the
// whole batch — never per item, never an average.

import { addPending, dropPending, heldEvents, modelsOf, reservedEvent } from "./ledger-pending.mjs";
import { itemModelsOf, itemShares, modelCapOf, spendByModel, sumByModel } from "./model-budget.mjs";
import { checkSpendClaim, isSpendKey, markSpendUsed } from "./spend-approvals.mjs";
import { approvalNeeded, BASE_CAPS } from "./spend-limits.mjs";
import {
  refuse,
  refuseConfig,
  refuseModel,
  refuseUnapproved,
} from "./sprite-studio-budget-refusals.mjs";
import { readJson, withLock, writeJsonAtomic } from "./sprite-studio-fs.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { appendEvent, readEvents, replayLedger } from "./sprite-studio-ledger.mjs";
import { paths } from "./sprite-studio-paths.mjs";

// The caps come from spend-limits.mjs (project config; the env may only tighten). A caller that
// passes none gets the harness defaults, never anything read from the environment.
export { spendCaps } from "./spend-limits.mjs";

const startOfDay = (iso) => `${iso.slice(0, 10)}T00:00:00.000Z`;
const startOfMonth = (iso) => `${iso.slice(0, 7)}-01T00:00:00.000Z`;

// Each model's monthly cap (model-budget.mjs), on the batch's per-model share. Only a caller that
// passes caps.perModelMonthUsd (spendCaps always does) and names its items' models is checked.
function assertModelCaps(all, { stamp, caps, models }) {
  if (!caps.perModelMonthUsd || !models) return;
  const spent = spendByModel(all.filter((e) => String(e.t ?? "") >= startOfMonth(stamp)));
  const batch = sumByModel(models.ids, models.shares);
  for (const [id, batchUsd] of Object.entries(batch)) {
    const cap = modelCapOf(caps.perModelMonthUsd, id);
    const total = Math.round(((spent[id] ?? 0) + batchUsd) * 1e9) / 1e9;
    if (Number.isFinite(cap) && total > cap) refuseModel(id, cap, spent[id] ?? 0, batchUsd);
  }
}

/** { ids, shares } for a job's items, or null when the caller did not name the models. */
function jobModels({ models, itemUsd, count, worstCaseUsd }) {
  const ids = itemModelsOf(models, count);
  return ids ? { ids, shares: itemShares(count, itemUsd, worstCaseUsd) } : null;
}

function assertCaps(all, { stamp, worstCaseUsd, caps, runStartedAt, approved, models }) {
  if (caps.configError) refuseConfig(caps.configError, caps.configCode);
  const runTotals = replayLedger(all.filter((e) => String(e.t ?? "") >= runStartedAt));
  const dayTotals = replayLedger(all.filter((e) => String(e.t ?? "") >= startOfDay(stamp)));
  if (runTotals.totalAgainstCap + worstCaseUsd > caps.perRunUsd)
    refuse("per-run", caps.perRunUsd, runTotals, worstCaseUsd);
  // An owner-set daily limit is an approval line, not a wall (approvalNeeded, below).
  if (!caps.dailyPreapproval && dayTotals.totalAgainstCap + worstCaseUsd > caps.perDayUsd)
    refuse("per-day", caps.perDayUsd, dayTotals, worstCaseUsd);
  // The config's promises: an approval never raises the monthly budget.
  if (Number.isFinite(caps.perMonthUsd)) {
    const monthTotals = replayLedger(all.filter((e) => String(e.t ?? "") >= startOfMonth(stamp)));
    if (monthTotals.totalAgainstCap + worstCaseUsd > caps.perMonthUsd)
      refuse("monthly", caps.perMonthUsd, monthTotals, worstCaseUsd);
  }
  assertModelCaps(all, { stamp, caps, models });
  const why = approved ? null : approvalNeeded(caps, worstCaseUsd, dayTotals.totalAgainstCap);
  if (why) refuseUnapproved(why === "daily" ? caps.perDayUsd : caps.approvalAboveUsd, worstCaseUsd);
}

/**
 * The caps reserve() would apply, checked WITHOUT the lock and without reserving: a caller's early
 * answer (art-gen refuses BUDGET_EXCEEDED before it asks anyone to approve). reserve() stays the
 * authority. `approved: true` checks the money caps only. `models` / `itemUsd` as for reserve().
 */
export function precheckCaps(root, o) {
  const { worstCaseUsd, caps, runStartedAt, approved = true, now } = o;
  const stamp = (now ?? (() => new Date().toISOString()))();
  const count = Array.isArray(o.models) ? o.models.length : 1;
  assertCaps(heldEvents(root, null, stamp), {
    stamp,
    worstCaseUsd,
    caps,
    runStartedAt: runStartedAt ?? stamp,
    approved,
    models: jobModels({ models: o.models, itemUsd: o.itemUsd, count, worstCaseUsd }),
  });
}

export function reserve(root, opts) {
  const {
    operationId,
    idempotencyKey,
    count,
    worstCaseUsd,
    allocate,
    requestDigest = null,
    caps = BASE_CAPS,
    runStartedAt,
    now = () => new Date().toISOString(),
    // True only when the call passed an approval (page key, approved card, the human terminal).
    approved = false,
    // The items' model ids (one id for all, or one per item) and, for a mixed batch, each item's
    // price: the per-model monthly caps are checked on them and they ride on the reserved event.
    models,
    itemUsd,
    // Per item, the paid calls it holds money for (generator-spend.mjs spendCall): the generator
    // draws on the reservation for exactly these, once each. None listed: nothing may draw on it.
    calls,
  } = opts;
  if (!Number.isInteger(count) || count < 1)
    throw new StoreError("BAD_FIELD", "count must be a positive integer");
  if (!Number.isFinite(worstCaseUsd) || worstCaseUsd < 0)
    throw new StoreError("BAD_FIELD", "worstCaseUsd must be a non-negative number");
  const p = paths(root);
  const idemPath = p.idemFile(idempotencyKey);

  return withLock(p.ledgerLock, () => {
    // Durable and with no expiry: a repeat returns the original ids from disk whether or
    // not the process restarted in between.
    //
    // A key names ONE submission. Reusing it for a DIFFERENT request is a client bug, and the
    // failure it produces is the quiet kind: no double-spend, but the caller gets the first
    // batch's ids back with ok:true and the work it actually asked for never happens. So the
    // digest of the request that created the record is stored alongside it and a mismatch is
    // refused loudly. `requestDigest` is optional and a record written without one still
    // replays — a caller that cannot fingerprint its request (or a record predating this
    // field) keeps the old behaviour rather than being locked out of its own reservation.
    const prior = readJson(idemPath, null);
    if (prior) {
      if (
        requestDigest != null &&
        prior.requestDigest != null &&
        prior.requestDigest !== requestDigest
      )
        throw new StoreError(
          "IDEMPOTENCY_MISMATCH",
          `Idempotency-Key "${idempotencyKey}" was already used for a different request. A key names one submission: reuse it to retry that submission, and use a new key for a new one.`,
        );
      // ANY prior claim — committed OR a crash-interrupted pending one — replays the ORIGINAL ids
      // and NEVER allocates or reserves a second time (C1). A pending record is resumed to exactly
      // one reservation before it is returned.
      return resumeReservation(root, p, idemPath, prior, { caps, runStartedAt, now });
    }

    const stamp = now();
    const job = jobModels({ models, itemUsd, count, worstCaseUsd });
    assertCaps(heldEvents(root, null, stamp), {
      stamp,
      worstCaseUsd,
      caps,
      runStartedAt,
      approved,
      models: job,
    });
    // A spend approval id as the key binds this FIRST reservation to that durable record: it must
    // exist (an evicted or missing one refuses), be approved, sealed and unexpired, name the same
    // operation and plan this call's check saw, and price within; marked used once the claim is
    // durable, so a used approval only ever replays an existing reservation.
    const spend = isSpendKey(idempotencyKey);
    if (spend)
      checkSpendClaim(root, idempotencyKey, { quoteUsd: worstCaseUsd, now: Date.parse(stamp) });

    // allocate() runs INSIDE ledger.lock, and it is the callback that takes the character's
    // store.lock — always in that order (ledger.lock outer, store.lock inner).
    const items = allocate();
    if (!Array.isArray(items) || items.length !== count)
      throw new StoreError("BAD_FIELD", `allocate() must return exactly ${count} ids`);
    // C1 — the ordering is the fix. The idempotency claim is made DURABLE carrying the allocated ids
    // as `pending` BEFORE the reservation event is appended; THEN the reservation; THEN the claim is
    // finalized to `committed`. A crash at ANY point recovers to exactly one reservation. The claim
    // is listed in ledger-pending.mjs meanwhile, so a crash leaves a hold every admission counts.
    const base = {
      operationId,
      idempotencyKey,
      items,
      reservedUsd: worstCaseUsd,
      requestDigest,
      at: stamp,
      ...(job ? { models: job.ids, itemUsd: job.shares } : {}),
      ...(calls ? { calls } : {}),
    };
    addPending(root, idempotencyKey, { usd: worstCaseUsd, t: stamp, ...modelsOf(base) });
    writeJsonAtomic(idemPath, { ...base, status: "pending" }, p.tmp);
    if (spend) markSpendUsed(root, idempotencyKey, Date.parse(stamp));
    appendEvent(root, reservedEvent(base));
    const record = { ...base, status: "committed" };
    writeJsonAtomic(idemPath, record, p.tmp);
    dropPending(root, idempotencyKey);
    return { ...record, replayed: false };
  });
}

// Resume a prior idempotency claim under the ledger lock, returning the ORIGINAL ids and never
// allocating again. A `committed` record (or a legacy one with no status) simply replays. A
// `pending` record crashed mid-transaction: when its reservation event is missing, the caps are
// checked again (every other hold counted) before it is appended. Then it is finalized.
function resumeReservation(root, p, idemPath, prior, { caps, runStartedAt, now }) {
  if (prior.status !== "pending") return { ...prior, replayed: true };
  const key = prior.idempotencyKey;
  if (!readEvents(root).some((e) => e.kind === "reserved" && e.idem === key)) {
    const count = prior.items?.length ?? 1;
    const job = Array.isArray(prior.models)
      ? jobModels({
          models: prior.models,
          itemUsd: prior.itemUsd,
          count,
          worstCaseUsd: prior.reservedUsd,
        })
      : null;
    // Checked and recorded in the SAME period (stamped now); a refusal keeps the claim pending
    // (still counted as a hold), so a later retry under room recovers the original ids.
    const stamp = now();
    assertCaps(heldEvents(root, key, stamp), {
      stamp,
      worstCaseUsd: prior.reservedUsd,
      caps,
      runStartedAt: runStartedAt ?? stamp,
      approved: true,
      models: job,
    });
    appendEvent(root, reservedEvent({ ...prior, at: stamp }));
  }
  const record = { ...prior, status: "committed" };
  writeJsonAtomic(idemPath, record, p.tmp);
  dropPending(root, key);
  return { ...record, replayed: true };
}

export function markBatchSubmitted(root, { operationId, items }) {
  const p = paths(root);
  withLock(p.ledgerLock, () => appendEvent(root, { op: operationId, kind: "submitted", items }));
}

// Scan the raw log (not replayLedger's aggregate) so the guard below can tell "never
// reserved" apart from "already resolved" — replayLedger only exposes the unresolved set,
// which collapses both of those to "absent".
function itemState(events, op, item) {
  let reserved = false;
  let resolved = false;
  for (const e of events) {
    if (e.kind === "reserved" && e.op === op && (e.items ?? []).includes(item)) reserved = true;
    if (
      (e.kind === "charged" || e.kind === "released" || e.kind === "adjusted") &&
      e.op === op &&
      e.item === item
    )
      resolved = true;
  }
  return { reserved, resolved };
}

// `event` comes from billing.ledgerEventFor(): the ONE event that resolves an item's share.
// This function is the ledger's only caller for resolution events, so it is where the two
// double-counting sequences replayLedger's own doc comment warns about (see Task 12's design
// notes) get prevented at emission, without touching sprite-studio-ledger.mjs itself:
//   - an item with no matching reservation would add its usd to chargedUsd with nothing to
//     net against — refused as a caller error, never silently recorded.
//   - a second resolution of an already-resolved item (e.g. a repeated webhook) would
//     accumulate the charge again — ignored as a no-op, since a retry must be safe.
export function resolveItem(root, event) {
  const p = paths(root);
  withLock(p.ledgerLock, () => {
    const { reserved, resolved } = itemState(readEvents(root), event.op, event.item);
    if (!reserved)
      throw new StoreError(
        "BAD_FIELD",
        `cannot resolve item "${event.item}" for op "${event.op}": no reservation on record`,
      );
    if (resolved) {
      console.error(
        `[sprite-studio] ignoring duplicate resolution of "${event.item}" for op "${event.op}" — already resolved`,
      );
      return;
    }
    appendEvent(root, event);
  });
}

export function costReport(root, { since } = {}) {
  const events = readEvents(root, { since });
  const { chargedUsd, reservedUsd, unknownUsd, unresolved } = replayLedger(events);
  // `unresolved` is additive to the interface's documented shape. Reservations never expire
  // (see design question (b): silently dropping a stuck reservation from the cap could let
  // the same spend happen twice if the provider call is actually still in flight) — the only
  // safe smallest fix is giving an operator visibility into exactly what is stuck, which this
  // field provides without weakening the cap itself.
  return { chargedUsd, reservedUsd, unknownUsd, events, unresolved };
}
