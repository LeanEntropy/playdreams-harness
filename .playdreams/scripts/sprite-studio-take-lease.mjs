// One take (or one image, through beginLease), worked on by one runner at a time.
import { withLock } from "./sprite-studio-fs.mjs";
import {
  claimLease,
  imageLocator,
  patchCore,
  readJobRecord,
  releaseLease,
} from "./sprite-studio-jobs.mjs";

export const DEFAULT_LEASE_TTL_MS = 60_000;
/** For the import: ffmpeg and the clean-up block the process, so no timer can renew meanwhile. */
export const IMPORT_LEASE_TTL_MS = 10 * 60_000;

/**
 * Extend the lease of `owner`, never shorten it. False when it is no longer that owner's: another
 * runner holds the take, or held it, finished and freed it. A new claim would then do the work again.
 * Without `loc` it is an image's lease.
 */
export function extendLease(
  root,
  itemId,
  { owner, ttlMs, now = Date.now, loc = imageLocator(root, itemId) },
) {
  return withLock(loc.lock, () => {
    const { lease, updatedAt } = readJobRecord(root, itemId, loc);
    if (lease?.owner !== owner) return false;
    const expiresAt = Math.max(lease.expiresAt, now() + ttlMs);
    patchCore(root, itemId, { lease: { owner, expiresAt } }, () => updatedAt, loc);
    return true;
  });
}

/**
 * Run `fn(renew)` while holding the take's lease; throws LEASE_HELD when another runner has it. One
 * step can outlast the lease (a slow poll, a download of minutes, a long extraction), so it is
 * renewed on a timer, and by `renew(ttlMs?)` at each blocking boundary: false means that another
 * runner took the take meanwhile and this one must record nothing more.
 */
export async function underLease(root, ids, { owner, now = Date.now, loc }, fn) {
  const renew = (ttlMs = DEFAULT_LEASE_TTL_MS) => {
    try {
      return extendLease(root, ids.takeId, { owner, ttlMs, now, loc });
    } catch (e) {
      console.error(`[sprite-studio] take lease renewal failed for ${ids.takeId}: ${e.message}`);
      return true; // a busy lock is no proof that the take was lost
    }
  };
  claimLease(root, ids.takeId, { owner, ttlMs: DEFAULT_LEASE_TTL_MS, now, locator: loc });
  const beat = setInterval(() => renew(), DEFAULT_LEASE_TTL_MS / 5);
  beat.unref?.();
  try {
    return await fn(renew);
  } finally {
    clearInterval(beat);
    try {
      releaseLease(root, ids.takeId, { locator: loc, owner });
    } catch (e) {
      console.error(`[sprite-studio] could not release take lease ${ids.takeId}: ${e.message}`);
    }
  }
}
