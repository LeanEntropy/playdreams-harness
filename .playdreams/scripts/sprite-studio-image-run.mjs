// The two pieces of the image lifecycle that touch the OUTSIDE world — a child process and a
// wall clock. Kept out of sprite-studio-images.mjs so that file is pure lifecycle: this is the
// seam the tests replace (runCli) and the one they never need to run (the lease heartbeat).
import { SPEND_ITEM_ENV } from "./generator-spend.mjs";
import { spawn } from "./lib/env-child.mjs";
import { ACCEPT_RECEIPT_ENV, parseAcceptedLine } from "./runcomfy-poll.mjs";
import { claimLease } from "./sprite-studio-jobs.mjs";
import { extendLease } from "./sprite-studio-take-lease.mjs";
import { STUDIO_ACTOR_ENV } from "./sprite-studio-take-provenance.mjs";

const CLI = ".playdreams/scripts/jen-generate-cli.mjs";

// A lease must outlive the SLOWEST healthy provider call, not the average one: a `high`/`xhigh`
// image can sit for minutes, and jen-generate-cli retries internally on top of that. Ten minutes
// is the ceiling with real margin; the heartbeat renews at a fifth of it, so two consecutive
// missed renewals (a busy event loop, a blocked lock) still leave the lease standing. Without the
// renewal recoverJobs would see an expired lease on a working process and force
// submitted-without-job-id, a false-positive manual reconciliation of a job that is merely slow.
// It only extends a lease this call still holds: one that was freed or taken is never claimed back.
export const LEASE_TTL_MS = 10 * 60_000;
export const LEASE_HEARTBEAT_MS = LEASE_TTL_MS / 5;

export function beginLease(root, itemId, opts) {
  const { owner, ttlMs = LEASE_TTL_MS, heartbeatMs = LEASE_HEARTBEAT_MS, locator } = opts;
  claimLease(root, itemId, { owner, ttlMs, locator });
  const timer = setInterval(() => {
    try {
      if (!extendLease(root, itemId, { owner, ttlMs, loc: locator })) clearInterval(timer);
    } catch (e) {
      // A busy lock is no proof that the lease was lost, and throwing from a timer would take the
      // process down mid-flight — which is exactly the crash the lease exists to survive.
      console.error(`[sprite-studio] lease renewal failed for ${itemId}: ${e.message}`);
    }
  }, heartbeatMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

// The real CLI seam. One spawn per image (a Windows spawn costs ~420-500ms, so nothing here
// shells out more than once per deliverable); stdout is the CLI's JSON results array.
// `onAccepted(receipt)` fires the moment the CLI reports the provider accepted (a stderr receipt
// line, runcomfy-poll.mjs), while the call is still running: the id is on disk before any poll.
export async function spawnGenerateCli(o) {
  const { argv, cwd, spawnFn = spawn, actorEnv, onAccepted, operationId, imageId } = o;
  return await new Promise((resolve, reject) => {
    // jen-generate-cli resolves config itself (loadJenConfig), provider keys included.
    // The studio is a human at the page: the CLI's art record names human:studio-ui, never the
    // server process's own actor (an agent that launched the server).
    const child = spawnFn(process.execPath, [CLI, ...argv], {
      cwd,
      windowsHide: true,
      harnessChild: true,
      // A playdreams tool call names its own actor (actorEnv: PD_ART_ACTOR/VIA/BY), never a human.
      env: {
        ...process.env,
        PD_ART_ACTOR: STUDIO_ACTOR_ENV,
        ...(actorEnv ?? {}),
        [ACCEPT_RECEIPT_ENV]: "1",
        // Which held reservation the generator spends from; it checks the ledger itself.
        ...(operationId && imageId ? { [SPEND_ITEM_ENV]: `${operationId}/${imageId}` } : {}),
      },
    });
    let out = "";
    let err = "";
    let seen = 0; // how much of `err` has been scanned for whole receipt lines
    child.stdout.on("data", (c) => {
      out += c;
    });
    child.stderr.on("data", (c) => {
      err += c;
      const end = err.lastIndexOf("\n");
      if (end < seen) return;
      for (const line of err.slice(seen, end).split("\n")) {
        const receipt = parseAcceptedLine(line);
        if (receipt) onAccepted?.(receipt);
      }
      seen = end + 1;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      let results = [];
      try {
        results = JSON.parse(out);
      } catch {
        // No parseable stdout says NOTHING about whether the provider billed, so this becomes an
        // ok:false result with no billing block — which the lifecycle reads as "unknown", never
        // as a free failure.
        results = [
          { ok: false, error: err.trim() || `jen-generate-cli exited ${code} with no JSON` },
        ];
      }
      resolve({ code, results, stderr: err });
    });
  });
}
