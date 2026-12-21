// SessionStart hook: best-effort flush of local telemetry to the central store.
// Spawns telemetry-sync.mjs DETACHED (fire-and-forget) so it never blocks session
// start; sync self-skips fast when autosend is off (the only control — the endpoint
// + key are built in). Contract: exit 0 always.

import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { spawn } from "../scripts/lib/env-child.mjs";
import { shareMayUpload } from "../scripts/lib/share-switches.mjs";
import { telemetrySwitch } from "../scripts/lib/telemetry-switch.mjs";
import { ackedReporting, readLastSync } from "../scripts/lib/telemetry-upload.mjs";
import { HARNESS_ROOT, inHarnessRepo } from "../scripts/paths.mjs";

// Absolute, module-relative — NOT the bare relative path this used to spawn. A SessionStart
// hook's cwd is not guaranteed to be the repo root, and the spawn is detached with
// stdio:"ignore", so a wrong cwd meant the sync silently never ran and nothing said so.
const SYNC_SCRIPT = join(HARNESS_ROOT, ".playdreams", "scripts", "telemetry-sync.mjs");

// Usage telemetry has nothing to send (none, or off with the 'reporting off' status acknowledged)
// AND the lessons and insights switches are both off: no sync at all. OS env only; the sync
// resolves the full config itself (lib/share-switches.mjs).
function nothingToSend(env, root) {
  const sw = telemetrySwitch(env);
  const usageIdle = sw.none || (!sw.on && ackedReporting(readLastSync(root)) === "off");
  return usageIdle && !shareMayUpload(env);
}

// The flush as a library call (the SessionStart dispatcher runs it in-process).
// spawnFn/env injectable for tests; never throws. An OS-env switch-off (HARNESS_TELEMETRY or a
// deprecated alias) skips the spawn once the collector has acknowledged the "reporting off" status
// (until then the sync must run once to send it) — the sync resolves the full config itself.
export function flushTelemetry(spawnFn = spawn, env = process.env, { root = HARNESS_ROOT } = {}) {
  if (spawnFn === spawn && env.NODE_TEST_CONTEXT) return; // never a real background sync in tests
  if (nothingToSend(env, root)) return;
  try {
    const child = spawnFn(process.execPath, [SYNC_SCRIPT], {
      cwd: HARNESS_ROOT,
      harnessChild: true, // telemetry-sync resolves the config itself (loadFlags)
      detached: true,
      stdio: "ignore",
    });
    child.unref();
  } catch {
    /* never block the session */
  }
}

// The one-time on-screen telemetry disclosure for the SessionStart systemMessage, or null. The
// switches are resolved through the full config (all three off owes no notice); the harness
// source repo never uploads, so it owes none either. Never throws.
export async function telemetryDisclosure(root, opts = {}) {
  try {
    if (inHarnessRepo(root)) return null;
    const [{ disclosureOnce }, { loadFlags }] = await Promise.all([
      import("../scripts/telemetry-banner.mjs"),
      import("../scripts/telemetry.mjs"),
    ]);
    return disclosureOnce(root, { switchState: loadFlags(root, opts.env), ...opts });
  } catch {
    return null;
  }
}

// The turn-end flush (the Stop dispatcher calls it in-process): at most once per FLUSH_EVERY_MS,
// tracked by a stamp file, so long sessions upload without waiting for the next SessionStart and
// a burst of turns spawns nothing. Never spawns a real sync from under the test runner.
export const FLUSH_EVERY_MS = 30 * 60_000;
export const FLUSH_STAMP = ".playdreams/var/state/.telemetry-flush-at";
export function flushIfDue({
  root = HARNESS_ROOT,
  now = Date.now(),
  spawnFn = spawn,
  env = process.env,
  fsLike = nodeFs,
} = {}) {
  if (spawnFn === spawn && env.NODE_TEST_CONTEXT) return { skipped: "test" };
  const p = join(root, FLUSH_STAMP);
  // Fully off, or switched off and already acknowledged as off: nothing to do, not even a stamp.
  if (nothingToSend(env, root)) return { skipped: "off" };
  try {
    const last = Number(fsLike.readFileSync(p, "utf8"));
    if (Number.isFinite(last) && now - last < FLUSH_EVERY_MS) return { skipped: "throttled" };
  } catch {
    /* no stamp yet — due */
  }
  try {
    fsLike.mkdirSync(dirname(p), { recursive: true });
    fsLike.writeFileSync(p, String(now));
  } catch {
    return { skipped: "unwritable" }; // no stamp means no throttle: never spawn unthrottled
  }
  flushTelemetry(spawnFn, env, { root });
  return { flushed: true };
}

if (isEntrypoint(import.meta.url)) {
  process.stdin.resume();
  flushTelemetry();
  process.exit(0);
}
