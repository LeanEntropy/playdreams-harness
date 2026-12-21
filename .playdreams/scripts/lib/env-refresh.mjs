// Pick-up after a Keys page save, without a restart. A long-running process loaded its env
// once (loadEnvInto), which overwrote process.env; re-resolving against that overwritten env would
// read old file values back as "OS". So each process keeps a SNAPSHOT of the OS env taken before
// its first load, resolves the effective env against it before and after a write, and applies the
// difference over ALL keys (a publisher switch drops the old file's keys too). Names only leave.
import { resolveEnv } from "./env-layers.mjs";

const blank = (v) => v === undefined || v === null || v === "";

/** The effective env for `root` over `snapshot`; on a config error, the snapshot alone. */
export function effectiveEnv(root, snapshot, resolve = resolveEnv) {
  try {
    return resolve({ root, osEnv: { ...snapshot }, warn: () => {} }).env;
  } catch {
    return { ...snapshot };
  }
}

// On win32 a worker_thread's process.env is a plain, case-sensitive copy (probed on Node 22: a
// lowercase inherited name stayed lowercase there), so every case variant goes before a set or
// clear. In the main thread the same deletes are harmless: its env folds case.
function dropVariants(target, key, platform) {
  if (platform !== "win32") return;
  const up = key.toUpperCase();
  for (const n of Object.keys(target)) if (n !== key && n.toUpperCase() === up) delete target[n];
}

/** Apply before -> after onto `target`. Returns the changed key names, sorted. */
export function applyEnvDiff(target, before, after, platform = process.platform) {
  const changed = [];
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (before[k] === after[k] && target[k] === after[k]) continue;
    dropVariants(target, k, platform);
    if (blank(after[k]) && !(k in after)) delete target[k];
    else target[k] = after[k];
    if (before[k] !== after[k]) changed.push(k);
  }
  return changed.sort();
}

/**
 * createEnvRefresher({ root, snapshot, target, platform, resolve }) -> { refresh() -> changed }.
 * `snapshot` is the OS env before the first load (copied here); `target` is the env to keep
 * current (process.env). The first `before` is resolved at creation.
 */
export function createEnvRefresher({
  root,
  snapshot,
  target = process.env,
  platform = process.platform,
  resolve = resolveEnv,
}) {
  const base = { ...(snapshot ?? target) };
  let last = effectiveEnv(root, base, resolve);
  return {
    refresh() {
      const next = effectiveEnv(root, base, resolve);
      const changed = applyEnvDiff(target, last, next, platform);
      last = next;
      return changed;
    },
  };
}
