// Reconcile stuck spend, and cancel from the CLI. Reconcile is THE ONLY path that can settle a take
// whose `billingStatus` is `unknown`, and it settles ONLY from an authoritative provider response:
// it re-queries (polls) the provider for every unknown take, books a provider-reported charge or
// releases a provider-confirmed no-charge, and leaves anything the provider still cannot price
// `unknown` with the reservation RETAINED. It NEVER resolves by inference, timeout or default.
//
// It also SURFACES the population no automatic path can settle — `submitted-without-job-id` (no
// handle to re-query), takes the provider still will not price, and `reconcileNeeded` settlements
// (a charge whose ledger write was lost, spec C2) — so an operator triaging by status cannot miss a
// take that MAY have been charged.
import "./lib/script-run.mjs";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { loadJenConfig } from "./jen-config.mjs";
import { defaultImportFn } from "./sprite-studio-generate-run.mjs";
import { finalizeJob, readJobRecord, TERMINAL } from "./sprite-studio-jobs.mjs";
import { readEvents, replayLedger } from "./sprite-studio-ledger.mjs";
import { isTakeId, storeRoot } from "./sprite-studio-paths.mjs";
import { cancelTake } from "./sprite-studio-take-cancel.mjs";
import { underLease } from "./sprite-studio-take-lease.mjs";
import { billingOf, onSucceeded, resolveTakeReservation } from "./sprite-studio-take-resolve.mjs";
import { pollOpts, takeLocator } from "./sprite-studio-take-run.mjs";
import { providerCtxFor, providerForRecord } from "./video-providers/index.mjs";

const isoNow = () => new Date().toISOString();

/**
 * Every take.json in the store, as `{ characterId, actionId, takeId, rec }`. A character directory
 * is one with an `actions/` subtree, so the store's reserved siblings (tmp, ledger, images, jobs,
 * captures) are skipped without a name blocklist. An unreadable / non-JSON take.json is skipped, not
 * fatal — the scan reports what it can read and moves on.
 */
export function scanTakes(root, read = (file) => JSON.parse(readFileSync(file, "utf8"))) {
  const out = [];
  for (const characterId of dirs(root)) {
    const actionsDir = join(root, characterId, "actions");
    for (const actionId of dirs(actionsDir)) {
      const takesDir = join(actionsDir, actionId, "takes");
      for (const takeId of dirs(takesDir)) {
        if (!isTakeId(takeId)) continue;
        let rec;
        try {
          rec = read(join(takesDir, takeId, "take.json"));
        } catch {
          continue;
        }
        if (rec && typeof rec === "object") out.push({ characterId, actionId, takeId, rec });
      }
    }
  }
  return out;
}

function dirs(path) {
  try {
    return readdirSync(path, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch {
    return [];
  }
}

/**
 * Re-query the provider for every `unknown` take and settle only from its authoritative answer.
 * Returns a report: what resolved (charged / released), what is still unknown, and the three
 * unresolved populations an operator must act on by hand.
 */
export async function reconcile(
  root,
  {
    provider,
    ctx,
    resolve = () => ({ provider, ctx }),
    iso = isoNow,
    filterId = null,
    importFn,
  } = {},
) {
  const report = {
    scanned: 0,
    requeried: 0,
    resolved: [],
    stillUnknown: [],
    submittedWithoutJobId: [],
    reconcileNeeded: [],
  };
  for (const { characterId, actionId, takeId, rec } of scanTakes(root)) {
    if (filterId && characterId !== filterId) continue;
    report.scanned++;
    const ids = { characterId, actionId, takeId };

    // A lost-ledger-write settlement is surfaced as its own line REGARDLESS of billing status: it
    // finalized under an ordinary `succeeded`/`failed` jobState, so triage-by-status alone misses it.
    if (rec.reconcileNeeded === true)
      report.reconcileNeeded.push({
        ...ids,
        jobState: rec.jobState,
        ledgerError: rec.ledgerError ?? null,
        billingStatus: rec.billingStatus,
        reservedUsd: rec.reservedUsd ?? null,
      });

    if (rec.billingStatus !== "unknown") continue; // only unknown billing is reconcilable

    // No provider handle: it can NEVER be re-queried, so it can never be settled automatically.
    if (!rec.providerJobId) {
      report.submittedWithoutJobId.push({ ...ids, jobState: rec.jobState });
      continue;
    }

    report.requeried++;
    let settled;
    try {
      // each take is re-queried at the provider that ran it
      settled = await settleFromPoll(root, ids, { ...resolve(rec), iso, importFn });
    } catch (e) {
      settled = { reason: `poll failed: ${e.message}` };
    }
    if (settled.resolved) report.resolved.push({ ...ids, ...settled });
    else report.stillUnknown.push({ ...ids, jobState: rec.jobState, reason: settled.reason });
  }
  // The spend-today totals from the SAME authoritative accounting the cap uses (charged + reserved +
  // unknown), so the report shows the dollar exposure, not just the triage lists. Global by design —
  // the cap is not per-character even when a --id filter narrows the scan.
  report.totals = replayLedger(readEvents(root));
  return report;
}

// One authoritative poll -> the settled billing, or a reason it stays unknown. NEVER releases or
// charges on anything but a provider terminal state whose billing the provider itself reports.
//
// It holds the take lease from the question to the answer, the SAME serialization cancel uses (I1): a
// take that a runner is driving is SKIPPED (left as it is) rather than settled under the runner, and
// the record is read under the lease, so a take finalized since the scan is not double-booked.
async function settleFromPoll(root, ids, deps) {
  const loc = takeLocator(root, ids);
  const owner = `reconciler_${randomUUID()}`;
  try {
    return await underLease(root, ids, { owner, loc }, async (renew) => {
      const rec = readJobRecord(root, ids.takeId, loc);
      if (TERMINAL.has(rec.jobState)) return { reason: "already settled by the runner" };
      const opts = pollOpts(deps, rec, loc, renew);
      const status = await opts.provider.poll(rec.providerJobId, opts.ctx);
      if (!renew()) return { reason: "taken over by the runner" };
      if (status.state === "succeeded") return collect(root, ids, rec, status, opts);
      return settleUnderLease(root, ids, rec, status, deps.iso, loc);
    });
  } catch (e) {
    if (e.code === "LEASE_HELD") return { reason: "leased by the runner; left unknown" };
    throw e;
  }
}

// The provider made the clip. The take is settled only once the clip is saved, on the same path as
// the runner's; until then it stays open and the studio goes on trying.
async function collect(root, ids, rec, status, opts) {
  const out = await onSucceeded(root, ids, rec, opts, status.billing);
  const now = readJobRecord(root, ids.takeId, opts.loc);
  if (!TERMINAL.has(out.jobState))
    return {
      reason: `the video is made but not collected yet: ${now.pollError ?? now.error ?? "?"}`,
    };
  return {
    resolved: "charged",
    jobState: out.jobState,
    actualUsd: now.actualUsd,
    billingBasis: now.billingBasis,
    ...(now.result?.import?.keptTake ? { keptTake: now.result.import.keptTake } : {}),
  };
}

function settleUnderLease(root, ids, rec, status, iso, loc) {
  const { state, billing } = status;

  if (state === "failed" || state === "cancelled") {
    const after = resolveTakeReservation(root, refOf(rec, ids), billingOf(rec), {
      ...billing,
      confirmed: billing?.status === "not-charged",
    });
    // A failure whose billing the provider will NOT confirm stays unknown, reservation retained.
    const why = status.error?.message ?? `provider ${state} but billing unconfirmed`;
    if (after.billingStatus === "unknown") return { resolved: null, reason: why };
    finalizeJob(root, ids.takeId, {
      jobState: state,
      billing: after,
      result: { reconciledFrom: rec.jobState },
      now: iso,
      locator: loc,
    });
    return { resolved: after.billingStatus, jobState: state };
  }

  // pending / running / an unmapped status: the provider still cannot price it — leave it unknown.
  return { resolved: null, reason: `provider still ${state}` };
}

const refOf = (rec, ids) => ({ operationId: rec.operationId, takeId: ids.takeId });

// ---- CLI ---------------------------------------------------------------------------------------

function parseFlags(argv) {
  const f = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--reconcile") f.reconcile = true;
    else if (a === "--cancel") f.cancel = true;
    else if (a === "--id") f.id = argv[++i];
    else if (a === "--action") f.action = argv[++i];
    else if (a === "--take") f.take = argv[++i];
    else if (a === "--repo") f.repo = argv[++i];
  }
  return f;
}

// The real provider + transport for one take record: the adapter that offers its model, with
// that provider's own key from the project config.
function realResolver(repoRoot) {
  const cfg = loadJenConfig(repoRoot);
  return (rec) => {
    const provider = providerForRecord(rec?.request?.modelId);
    return { provider, ctx: providerCtxFor(provider.info.providerId, cfg, rec ?? {}) };
  };
}

const usd = (n) => `$${(Number.isFinite(n) ? n : 0).toFixed(2)}`;

export function formatReport(r) {
  const lines = [
    `scanned ${r.scanned} take(s), re-queried ${r.requeried}`,
    `resolved: ${r.resolved.length}`,
    ...r.resolved.map(
      (t) =>
        `  [+] ${t.characterId}/${t.actionId}/${t.takeId} -> ${t.jobState} (${t.resolved})${t.keptTake ? `; ${t.keptTake} stays the chosen take` : ""}`,
    ),
    `still unknown (provider could not price): ${r.stillUnknown.length}`,
    ...r.stillUnknown.map((t) => `  [?] ${t.characterId}/${t.actionId}/${t.takeId} -> ${t.reason}`),
    `submitted-without-job-id (check the provider console): ${r.submittedWithoutJobId.length}`,
    ...r.submittedWithoutJobId.map((t) => `  [?] ${t.characterId}/${t.actionId}/${t.takeId}`),
    `lost ledger write (reconcile-needed): ${r.reconcileNeeded.length}`,
    ...r.reconcileNeeded.map(
      (t) => `  [!] ${t.characterId}/${t.actionId}/${t.takeId} -> ${t.jobState} (${t.ledgerError})`,
    ),
  ];
  // The dollar exposure the triage lists imply: what an operator is actually on the hook for today.
  if (r.totals) {
    const { chargedUsd, reservedUsd, unknownUsd, totalAgainstCap } = r.totals;
    lines.push(
      `spent today: charged ${usd(chargedUsd)} + reserved ${usd(reservedUsd)} + unknown ${usd(unknownUsd)} = ${usd(totalAgainstCap)}`,
    );
  }
  return lines.join("\n");
}

export async function runReconcileCli(argv, deps = {}) {
  const flags = parseFlags(argv);
  const repoRoot = flags.repo ?? process.cwd();
  const root = deps.root ?? storeRoot(repoRoot);
  const iso = deps.iso ?? isoNow;
  // An injected provider (tests) is used for every take; otherwise each take resolves its own.
  const resolve = deps.provider
    ? () => ({ provider: deps.provider, ctx: deps.ctx })
    : realResolver(repoRoot);
  const log = deps.log ?? console.log;
  if (flags.cancel) {
    const ids = { characterId: flags.id, actionId: flags.action, takeId: flags.take };
    const { provider, ctx } = resolve(readJobRecord(root, ids.takeId, takeLocator(root, ids)));
    const out = await cancelTake(root, ids, { provider, ctx, iso });
    log(JSON.stringify(out, null, 2));
    return out;
  }
  const importFn = deps.importFn ?? defaultImportFn;
  const report = await reconcile(root, { resolve, iso, filterId: flags.id ?? null, importFn });
  log(formatReport(report));
  return report;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
  runReconcileCli(process.argv.slice(2)).catch((e) => {
    console.error(`[sprite-studio] reconcile: ${e.message}`);
    process.exit(1);
  });
