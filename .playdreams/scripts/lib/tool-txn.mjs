// tool-txn — the journal every offered tool update (tool-currency.mjs apply) runs under. One file per
// transaction in var/tool-currency/txn/<id>.json; each step is RECORDED BEFORE IT RUNS (j.state), so
// a crash leaves a journal `recover` can resume forward or roll back. The work itself happens under
// the project-wide update lock (lib/update-lock.mjs) shared with the migration and update-harness.
// Outcomes (§2.6 of the tool-currency plan):
//   kept             only after the new version is confirmed running
//   pending-restart  staged + checked + active; kept once a launcher start from the new tree is seen
//   pending-verify   Unity editor closed: the joint transaction resumes when it is open
//   failed           nothing active changed
//   rolled-back      the previous version is restored and confirmed
//   rollback-failed  printed with the exact manual steps
import nodeFs from "node:fs";
import nodePath from "node:path";
import { appendEvent } from "../telemetry.mjs";
import { readJson, writeJson } from "./mcp-external.mjs";
import { TXN_DIR } from "./tool-txn-read.mjs";
import { acquireUpdateLock } from "./update-lock.mjs";

export { interruptedLines, interruptedTxns, listTxns, TXN_DIR } from "./tool-txn-read.mjs";

export const OUTCOMES = [
  "kept",
  "pending-restart",
  "pending-verify",
  "failed",
  "rolled-back",
  "rollback-failed",
];
export const TERMINAL = new Set(["kept", "failed", "rolled-back", "rollback-failed"]);
export const WAITING = new Set(["pending-restart", "pending-verify"]);
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;

export const txnPath = (root, id) => nodePath.join(root, TXN_DIR, `${id}.json`);
/** A per-transaction scratch dir (snapshots of files a rollback restores). */
export const txnDir = (root, id) => nodePath.join(root, TXN_DIR, id);

/** A fresh journal for `plan`, written before any work. */
export function createTxn(root, plan, { now = Date.now(), fs = nodeFs } = {}) {
  const stamp = new Date(now).toISOString().replace(/[-:]/g, "").replace(/\..*/, "");
  const first = `${stamp}-${String(plan.tool).replace(/[^A-Za-z0-9]+/g, "_")}-${process.pid}`;
  // Never reuse an id: a second update within the same second would restage over the active tree.
  let id = first;
  for (let n = 2; fs.existsSync(txnPath(root, id)); n++) id = `${first}-${n}`;
  if (!ID.test(id)) throw new Error(`bad transaction id ${id}`);
  const j = {
    schema: 1,
    id,
    planId: plan.id,
    tool: plan.tool,
    class: plan.class,
    pkg: plan.pkg ?? null,
    global: !!plan.global,
    from: plan.from ?? null,
    to: plan.version,
    where: plan.where ?? null,
    state: "started",
    outcome: null,
    steps: [],
    startedAt: new Date(now).toISOString(),
  };
  save(root, j, { fs });
  return j;
}

export function save(root, j, { fs = nodeFs } = {}) {
  writeJson(fs, txnPath(root, j.id), j);
  return j;
}

/** Record `state` (the step about to run) before it runs. */
export function enter(root, j, state, data = {}, { fs = nodeFs } = {}) {
  Object.assign(j, data, { state });
  j.steps = [...(j.steps ?? []), { step: state, at: new Date().toISOString() }].slice(-60);
  maybeCrash(`before:${state}`);
  return save(root, j, { fs });
}

/**
 * Close (or park) a transaction with an outcome and send one `tool-update` event (no paths).
 * Never throws on telemetry.
 */
export function conclude(
  root,
  j,
  outcome,
  extra = {},
  { fs = nodeFs, os = process.platform } = {},
) {
  if (!OUTCOMES.includes(outcome)) throw new Error(`unknown outcome ${outcome}`);
  Object.assign(j, extra, { outcome, state: outcome, endedAt: new Date().toISOString() });
  save(root, j, { fs });
  try {
    appendEvent(
      "tool-update",
      {
        tool: j.tool,
        from: j.from ?? null,
        to: j.to ?? null,
        outcome,
        failedCheck: j.failedCheck ?? null,
        os,
      },
      { root },
    );
  } catch {
    /* telemetry never changes an update's outcome */
  }
  return j;
}

/** Run `fn` under the update lock; { locked: holder } when another live process holds it. */
export function withLock(root, holder, fn) {
  const l = acquireUpdateLock(root, { holder });
  if (l.held) return { locked: l.holder };
  try {
    return fn();
  } finally {
    l.release();
  }
}
export async function withLockAsync(root, holder, fn) {
  const l = acquireUpdateLock(root, { holder });
  if (l.held) return { locked: l.holder };
  try {
    return await fn();
  } finally {
    l.release();
  }
}

/**
 * TEST-ONLY crash points: PLAYDREAMS_TXN_CRASH_AT=<point> makes the process exit hard (no finally,
 * the lock left behind) — honoured only inside a test run, never in a user session.
 */
export function maybeCrash(point) {
  const want = process.env.PLAYDREAMS_TXN_CRASH_AT;
  if (!want || want !== point) return;
  if (!(process.env.NODE_TEST_CONTEXT || process.env.PLAYDREAMS_TEST_CHILD)) return;
  process.exit(86);
}

export { readJson, writeJson };
