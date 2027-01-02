// What one art-gen job item costs before anything is spent: the catalogue's upper bound (or a
// declared figure where the catalogue has none), the --probe-live image, and a perception item's
// estimate beside its derived worst case. Split out of art-gen-job-plan.mjs at the 300-line cap.
import { spendCall } from "./generator-spend.mjs";
import { estimateBatchUsd } from "./sprite-studio-backends.mjs";

// jen-generate-cli LIVE_PROBE_SIZE (a test pins the two equal; the CLI module is not imported here).
export const LIVE_PROBE_SIZE = "512x512";

/**
 * What --probe-live spends for one item: jen-generate-cli runs ONE small real image (512x512)
 * before the item on a queue backend, so the probe is priced at the model's own catalogue price for
 * that size (else the item's price, an upper bound). openai and google skip the live stage
 * (request/response APIs, no queue), so it costs nothing there.
 */
export function probePrice(it, itemUsd, cfg) {
  if (it.backend === "openai" || it.backend === "google") return 0;
  try {
    return estimateBatchUsd({ ...it, size: LIVE_PROBE_SIZE, count: 1, cfg }).upperBoundUsd;
  } catch {
    return itemUsd;
  }
}

/**
 * One item's price. A priced model ALWAYS takes the catalogue's upper bound, whatever was
 * declared: a declared figure is honoured only where the catalogue has none (UNPRICED_MODEL), and
 * that item is marked `declaredUsd` so the job needs a human's approval.
 */
export function itemPrice(it, declared, cfg) {
  try {
    return { usd: estimateBatchUsd({ ...it, count: 1, cfg }).upperBoundUsd };
  } catch (e) {
    if (e?.code !== "UNPRICED_MODEL" || !Number.isFinite(declared)) throw e;
    return { usd: declared, declaredUsd: declared };
  }
}

/**
 * The paid calls each item reserves for (reserve `calls`): its image and, with --probe-live, the
 * probe, which runs on the backend's default model. A declared price counts only once a human
 * approved the job.
 */
export const jobCalls = (items, { approved, cfg }) =>
  items.map((it) => {
    const { backend: provider, model, size, quality, declaredUsd } = it;
    const image = spendCall({ provider, model, size, quality });
    const { defaultModel } = cfg?.generation?.runcomfy ?? {};
    const probe = { provider, model: defaultModel, size: LIVE_PROBE_SIZE };
    return [
      approved && Number.isFinite(declaredUsd) ? { ...image, approvedUsd: declaredUsd } : image,
      ...(it.probeUsd ? [spendCall(probe)] : []),
    ];
  });

// A perception item's quote also names the derived worst case (65,536-token output limit; no cap).
export const perceptionQuote = ({ perception: p }) =>
  p ? { perceive: p.mode, estimateUsd: p.estimateUsd, worstCaseUsd: p.worstCaseUsd } : {};

/** True when any item spends at a caller-declared price: such a job always needs a human. */
export const declaresPrice = (items) => items.some((i) => Number.isFinite(i.declaredUsd));
