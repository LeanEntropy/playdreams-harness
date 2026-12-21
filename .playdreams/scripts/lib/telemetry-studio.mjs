// SPRITE STUDIO SPEND -> central cost rows (plan 3.3). The studio's durable ledger
// (sprite-studio-ledger.mjs, fsync'd per row) is THE authoritative source for studio jobs: every
// `charged` event — success AND failure (wan.mjs books a failed RunComfy request charged at the
// reserved bound) — becomes one cost row. Nothing else emits cost for a studio job, so nothing
// double-counts it.
//
// IDEMPOTENCY. Each row carries `chargeId = <provider>:<operationId>:<item>` — the operation id
// plus the item, because one image operation reserves and charges SEVERAL items (a video take
// operation has exactly one, so there it is provider + operationId). Its `eventId` derives from
// operation + item alone, so a charge re-read (cursor reset, `--resend`, a duplicate ledger row from a
// crash-recovery revisit) collapses at the collector's unique index, and cost-ledger's
// `distinctCharges` (inside summarizeCost) makes
// every local total count each chargeId once.
//
// Provider + model come from the job record the charge settles (images: jobs/<id>.json;
// takes: <char>/actions/<a>/takes/<t>/take.json), read-only. A record that cannot be found
// leaves "unknown" — never a guessed provider.
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { summarizeCost } from "../cost-ledger.mjs";
import { STORE_REL } from "../sprite-studio-paths.mjs";

export const STUDIO_LEDGER = `${STORE_REL}/ledger/events.jsonl`;

const readJson = (p, fsLike) => {
  try {
    return JSON.parse(fsLike.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
};
const dirs = (p, fsLike) => {
  try {
    return fsLike
      .readdirSync(p, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch {
    return [];
  }
};

/** `${operationId}/${itemId}` -> the job record, for every image job and video take in the store. */
export function studioJobIndex(root = ".", { fsLike = nodeFs } = {}) {
  const store = nodePath.join(root, STORE_REL);
  const index = new Map();
  const put = (rec) => {
    if (rec?.operationId && rec?.itemId) index.set(`${rec.operationId}/${rec.itemId}`, rec);
  };
  const jobs = nodePath.join(store, "jobs");
  let names = [];
  try {
    names = fsLike.readdirSync(jobs).filter((n) => n.endsWith(".json"));
  } catch {
    /* no image jobs */
  }
  for (const n of names) put(readJson(nodePath.join(jobs, n), fsLike));
  for (const ch of dirs(store, fsLike)) {
    const actions = nodePath.join(store, ch, "actions");
    for (const a of dirs(actions, fsLike))
      for (const t of dirs(nodePath.join(actions, a, "takes"), fsLike))
        put(readJson(nodePath.join(actions, a, "takes", t, "take.json"), fsLike));
  }
  return index;
}

const str = (v) => (typeof v === "string" && v ? v : "");
const providerOf = (rec) =>
  str(rec?.provenanceMeta?.providerId) || str(rec?.request?.provider) || str(rec?.request?.backend);
const modelOf = (rec) =>
  str(rec?.provenanceMeta?.modelId) || str(rec?.request?.modelId) || str(rec?.request?.model);
const OUTCOME = { succeeded: "pass", failed: "fail" };

// Keyed on operation + item only, so a provider resolved differently between two reads (a job
// record that appeared later) can never mint a second id for the same charge.
export const chargeEventId = (projectId, op, item) =>
  createHash("sha256").update(`${projectId}|studio-charge|${op}/${item}`).digest("hex");

/**
 * A mapper for the `studio` sync stream: ledger row -> cost row, or null for every non-`charged`
 * row. The job index is built lazily, once, on the first charged row.
 */
export function studioCostMapper(root = ".", projectId = "", { fsLike = nodeFs } = {}) {
  let index = null;
  return (e) => {
    if (e?.kind !== "charged" || !e.op || !e.item) return null;
    index ??= studioJobIndex(root, { fsLike });
    const rec = index.get(`${e.op}/${e.item}`);
    const provider = providerOf(rec) || "unknown";
    const chargeId = `${provider}:${e.op}:${e.item}`;
    return {
      ts: str(e.t),
      source: "sprite-studio",
      provider,
      model: modelOf(rec) || "unknown",
      operation: rec?.kind === "take" ? "video" : "image",
      n: 1,
      estCostUsd: null,
      actualCostUsd: typeof e.usd === "number" ? e.usd : null,
      outcome: OUTCOME[rec?.jobState] ?? "other",
      chargeId,
      eventId: chargeEventId(projectId, e.op, e.item),
    };
  };
}

/** Every charged studio cost row in the ledger (the local report's input). */
export function studioCostRows(root = ".", { fsLike = nodeFs } = {}) {
  let text = "";
  try {
    text = fsLike.readFileSync(nodePath.join(root, STUDIO_LEDGER), "utf8");
  } catch {
    return [];
  }
  const map = studioCostMapper(root, "", { fsLike });
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    const row = map(e);
    if (row) out.push(row);
  }
  return out;
}

// `telemetry-report --cost`: the cost ledger plus every studio charge, each charge counted once.
export function renderCost(costRows, studioRows) {
  const s = summarizeCost([...costRows, ...studioRows]);
  const usd = (n) => `$${n.toFixed(2)}`;
  const lines = [
    `spend (known): ${usd(s.totalUsd)} over ${s.count} row(s) — cost ledger + Art Studio charges, each charge once`,
  ];
  for (const [p, v] of Object.entries(s.byProvider).sort((a, b) => b[1] - a[1]))
    lines.push(`  ${p}: ${usd(v)}`);
  if (s.unknownCount) lines.push(`UNPRICED: ${s.unknownCount} row(s) — the total is a lower bound`);
  if (s.provisionalCount) lines.push(`provisional pricing: ${s.provisionalCount} row(s)`);
  return lines.join("\n");
}
