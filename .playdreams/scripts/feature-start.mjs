// feature-start — the ONE place a production feature begins: sets the ledger's current feature and
// stamps its per-feature UI baseline (ui-baseline.mjs), which the turn-end art gate compares against.
//
// Called STRUCTURALLY, not from memory:
//   - `scope-state.mjs set-feature --start <id>` (the /execute-plan production-lane step);
//   - sprint-status.mjs, when a legacy GDS story moves to `in-progress` (the retired GDS production
//     path; kept so a story already in flight at upgrade still starts), with the story key as the id.
// A no-op for the prototype lane and the web engine (the art gate never applies there) and when there
// is no ledger. REFUSED when another feature is in flight (parallel stories never displace it) and
// when the id already has a baseline (baselines are immutable — no restart-to-rebaseline, even after
// done). Uncommitted or untracked Jen-class files at start do NOT refuse it: the baseline records
// `startDirty` + the paths (or `unverifiable` with no git) and the gate repeats it as a WARNING.
//
// TRANSACTION. Ledger + baseline are written under ONE owner-token lock (sprite-studio-lock.mjs) so
// two story workers cannot both pass the "nothing in flight" check; if the baseline stamp fails
// after the ledger write, only the start's own fields are rolled back (rollbackStart). The first
// successful stamp records `artGate.since` in the ledger: from then on a feature with a missing or
// mismatched baseline is UNVERIFIABLE at the gate, never grandfathered.
import { join } from "node:path";
import { readConfig } from "./game-dir.mjs";
import { SCOPE_STATE, STATE_DIR } from "./paths.mjs";
import { loadState, saveState } from "./scope-state.mjs";
import { acquireLock, releaseLock } from "./sprite-studio-lock.mjs";
import { readUiBaseline, stampedIds, stampUiBaseline, uiUncommitted } from "./ui-baseline.mjs";

export const FEATURE_START_LOCK = `${STATE_DIR}/feature-start.wlock`;

// Pure: a fresh lifecycle under `id`. Refuses to restart a feature that is still in flight.
export function startFeature(s, id, { title = null, now = () => new Date().toISOString() } = {}) {
  if (!id || typeof id !== "string") throw new Error("set-feature --start needs a feature id");
  const cur = s.feature ?? {};
  if (cur.id === id && cur.status && cur.status !== "done")
    throw new Error(`feature ${id} is already in flight (${cur.status}); its UI baseline is fixed`);
  const at = now();
  const feature = {
    id,
    title,
    status: null,
    fixAttempts: 0,
    fixBudget: null, // no per-feature override: the owner's default applies (fix-budget.mjs)
    baselineAt: at,
  };
  const artGate = s.artGate?.since ? s.artGate : { since: at };
  return { ...structuredClone(s), feature, artGate, updatedAt: at };
}

// Undo ONLY what the start wrote, on the ledger as it is NOW (re-read): the feature (when it is still
// ours) and a newly set artGate.since. Any other field — another writer's gate stamp or status update
// landing between our write and the failure — survives. scope-state.mjs has no shared ledger lock, so
// a write landing between this re-read and the save is the one remaining (sub-millisecond) window.
function rollbackStart(statePath, before, ours) {
  const cur = loadState(statePath);
  if (!cur) return;
  const patched = { ...cur };
  if (cur.feature?.id === ours.feature.id && cur.feature?.baselineAt === ours.feature.baselineAt)
    patched.feature = before.feature;
  if (cur.updatedAt === ours.updatedAt) patched.updatedAt = before.updatedAt;
  if (!before.artGate?.since && cur.artGate?.since === ours.artGate.since)
    patched.artGate = before.artGate;
  saveState(patched, statePath); // an `undefined` field is dropped when the ledger is serialized
}

function decideStart(root, id, s) {
  if (!s) return "no scope ledger";
  if (s.lane === "prototype") return "prototype lane (no art gate)";
  const engine = s.engine?.engine ?? readConfig(root)?.engine ?? null;
  if (engine === "web") return "web engine (no art gate)";
  const cur = s.feature ?? {};
  if (cur.id && cur.status !== "done")
    return cur.id === id
      ? `feature ${id} already in flight`
      : `feature ${cur.id} is in flight — not displaced`;
  if (stampedIds(readUiBaseline(root)).includes(id))
    return `feature ${id} already has a UI baseline — baselines are immutable; start a NEW feature id`;
  return null;
}

// RESUME (`set-feature --resume <id>`): re-activate a feature that already HAS a baseline — later work
// on a done feature. No rebaseline; status `built` opens a new verify epoch (startedAt). Its baseline
// must still be the CURRENT one: a baseline another feature has since replaced no longer describes
// the UI, and the art gate would read the resumed feature as unverifiable at turn end.
export function resumeFeatureState(
  s,
  id,
  { title = null, now = () => new Date().toISOString() } = {},
) {
  const at = now();
  const prev = s.feature?.id === id ? s.feature : null; // same id: its fix attempts carry over
  const feature = {
    id,
    title: title ?? prev?.title ?? null,
    status: "built",
    fixAttempts: prev?.fixAttempts ?? 0,
    fixBudget: prev?.fixBudget ?? null,
    baselineAt: prev?.baselineAt ?? null,
    startedAt: at,
    resumedAt: at,
  };
  return { ...structuredClone(s), feature, updatedAt: at };
}

function decideResume(root, id, s) {
  const skip = decideStart(root, id, s);
  if (skip && !/already has a UI baseline/.test(skip)) return skip;
  const b = readUiBaseline(root);
  if (!stampedIds(b).includes(id))
    return `feature ${id} has no UI baseline — start it with set-feature --start ${id}`;
  if (b.featureId !== id)
    return `feature ${id}'s UI baseline was replaced by ${b.featureId}'s — resuming would leave the art gate unverifiable; start a NEW feature id`;
  return null;
}

/** Resume `id` (see resumeFeatureState). Returns { resumed, reason, featureId? }. */
export function resumeFeature(root, id, { title = null, lockOpts = {} } = {}) {
  const statePath = join(root, SCOPE_STATE);
  let held;
  try {
    held = acquireLock(join(root, FEATURE_START_LOCK), {
      waitMs: 5000,
      log: () => {},
      ...lockOpts,
    });
  } catch (e) {
    return { resumed: false, reason: `feature-start lock unavailable: ${e.message}` };
  }
  try {
    const s = loadState(statePath);
    const refusal = decideResume(root, id, s);
    if (refusal) return { resumed: false, reason: refusal };
    saveState(resumeFeatureState(s, id, { title }), statePath);
    return { resumed: true, featureId: id, reason: "resumed; existing UI baseline kept" };
  } finally {
    releaseLock(held, { log: () => {} });
  }
}

/**
 * Start `id` in the ledger at `root` and stamp its UI baseline. Returns { started, reason, ... }.
 * `stamp` / `lockOpts` are test seams.
 */
export function beginFeature(
  root,
  id,
  { title = null, stamp = stampUiBaseline, lockOpts = {} } = {},
) {
  const statePath = join(root, SCOPE_STATE);
  const quick = decideStart(root, id, loadState(statePath)); // cheap skip without the lock
  if (quick && /no scope ledger|prototype|web engine/.test(quick))
    return { started: false, reason: quick };
  let held;
  try {
    held = acquireLock(join(root, FEATURE_START_LOCK), {
      waitMs: 5000,
      log: () => {},
      ...lockOpts,
    });
  } catch (e) {
    return { started: false, reason: `feature-start lock unavailable: ${e.message}` };
  }
  try {
    const s = loadState(statePath); // re-read UNDER the lock: the decision is made on fresh state
    const refusal = decideStart(root, id, s);
    if (refusal) return { started: false, reason: refusal };
    const uncommitted = uiUncommitted(root); // recorded on the baseline; the gate WARNS, never refuses
    const next = startFeature(s, id, { title });
    saveState(next, statePath);
    let b;
    try {
      b = stamp(root, id, { uncommitted });
    } catch (e) {
      rollbackStart(statePath, s, next); // no feature without its baseline — and nobody else's write lost
      return {
        started: false,
        reason: `UI baseline stamp failed, ledger rolled back: ${e.message}`,
      };
    }
    return {
      started: true,
      featureId: id,
      uiFiles: b.count,
      uncommitted: uncommitted.status,
      reason: "started; UI baseline stamped",
    };
  } finally {
    releaseLock(held, { log: () => {} });
  }
}
