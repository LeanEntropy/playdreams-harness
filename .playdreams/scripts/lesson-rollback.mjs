// THE UNDO HALF of the lesson channel, and the helpers approve shares with it: the rollback blob
// (destination pre-image + the hash of what was written), `reject`, `rollback`, the targeted-test
// runner and the never-failing telemetry row. `approve` itself lives in lesson-apply.mjs, which
// re-exports everything here so no import site moved.
//
// Rollback restores the pre-image only while the destination still hashes to what the approval
// wrote — a destination edited since is refused rather than silently rewound.
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { appendAudit, readCandidate, writeCandidate } from "./lesson-events.mjs";
import { routeFor } from "./lesson-routes.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { withLock } from "./lib/memory-lock.mjs";
import { guardedReplace } from "./lib/persona-log-write.mjs";
import { spawnEnvForTests } from "./lib/test-tmp.mjs";
import { LESSON_ROLLBACK_DIR } from "./paths.mjs";
import { appendEvent } from "./telemetry.mjs";

export const sha = (s) =>
  createHash("sha256")
    .update(s ?? "")
    .digest("hex");
export const readText = (p, fsLike) =>
  fsLike.existsSync(p) ? fsLike.readFileSync(p, "utf8") : null;

export const rollbackPath = (root, id) => join(root, LESSON_ROLLBACK_DIR, `${id}.json`);

export function writeRollbackBlob(root, blob, fsLike = nodeFs) {
  const rb = rollbackPath(root, blob.id);
  fsLike.mkdirSync(dirname(rb), { recursive: true });
  fsLike.writeFileSync(rb, `${JSON.stringify(blob)}\n`);
  return rb;
}

/**
 * Run a read -> check -> replace of `dest` under the EXCLUSIVE memory lock when it is a persona
 * log (an md-log route), where approvals and archival would otherwise lose each other's writes;
 * other destinations have their own writers. Throws a retriable LockBusyError on a held lock.
 */
export function underLogLock(route, dest, fn, { fsLike = nodeFs, lockOpts = {} } = {}) {
  if (route.kind !== "md-log") return fn();
  return withLock(dest, fn, { fsLike, ...lockOpts, exclusive: true }).value;
}

/**
 * Rewind `dest` to the blob's pre-image only while it still holds exactly what the approval wrote
 * (else `refusal`), through guardedReplace: a write that slips in before its re-read is a retriable
 * conflict, never erased.
 */
export function restoreGuarded(dest, blob, refusal, fsLike = nodeFs) {
  const cur = readText(dest, fsLike);
  if (sha(cur) !== blob.postHash) throw new Error(refusal);
  guardedReplace(dest, cur, blob.preImage, { fsLike });
}

// The telemetry row is the anti-rubber-stamp measure (proposed vs approved vs rejected per role
// and session); it must never fail the write it describes.
export function lessonTelemetry(root, data, { fsLike = nodeFs, now } = {}) {
  try {
    return appendEvent("lesson", data, { root, fsLike, now });
  } catch {
    return null;
  }
}

/** Default runner: a child process at the project root, output captured, failure reported. */
export function execRunner(root) {
  // A child `node --test` must not inherit the parent test runner's NODE_TEST_CONTEXT: under it the
  // child reports as a worker and exits 0 even when its tests fail, which read as a passing verdict.
  const env = spawnEnvForTests();
  return (argv) => {
    try {
      const output = execFileSync(process.execPath, argv, {
        cwd: root,
        stdio: "pipe",
        encoding: "utf8",
        env,
      });
      return { ok: true, argv, output };
    } catch (e) {
      return { ok: false, argv, output: `${e.stdout ?? ""}${e.stderr ?? ""}` || e.message };
    }
  };
}

export function loadFor(root, id, verb, fsLike) {
  const c = readCandidate(root, id, { fsLike });
  if (!c)
    throw new Error(
      `no lesson candidate "${id}" — node .playdreams/scripts/lesson-propose.mjs list`,
    );
  if (verb === "approve" && c.status === "applied") return { c, noop: true };
  const want = verb === "rollback" ? "applied" : "proposed";
  if (c.status !== want)
    throw new Error(
      `lesson ${id} is ${c.status} — only a${want === "applied" ? "n applied" : " proposed"} candidate can be ${verb === "rollback" ? "rolled back" : `${verb}d`}`,
    );
  return { c, noop: false };
}

export function reject(
  root,
  id,
  { by = "", reason, now = () => new Date().toISOString(), fsLike = nodeFs } = {},
) {
  if (!String(reason ?? "").trim()) throw new Error("reject needs --reason (the owner's words)");
  const { c } = loadFor(root, id, "reject", fsLike);
  const ts = now();
  writeCandidate(
    root,
    { ...c, status: "rejected", rejectedAt: ts, rejectedBy: by, reason: String(reason) },
    { fsLike },
  );
  appendAudit(root, { id, action: "rejected", by, reason: String(reason) }, { now, fsLike });
  lessonTelemetry(
    root,
    { action: "rejected", role: c.role, id, by, session: c.session ?? "", scope: c.scope },
    { fsLike, now },
  );
  return { ok: true, id, status: "rejected" };
}

/** Restore the destination's pre-image byte-exact. Refused for a non-applied id or a changed file. */
export function rollback(
  root,
  id,
  { by = "", now = () => new Date().toISOString(), fsLike = nodeFs, lockOpts = {} } = {},
) {
  const { c } = loadFor(root, id, "rollback", fsLike);
  const rb = rollbackPath(root, id);
  if (!fsLike.existsSync(rb)) throw new Error(`no rollback record for lesson ${id} (${rb})`);
  const blob = JSON.parse(fsLike.readFileSync(rb, "utf8"));
  const dest = join(root, blob.destination);
  underLogLock(
    routeFor(c.role),
    dest,
    () =>
      restoreGuarded(
        dest,
        blob,
        `${blob.destination} changed since lesson ${id} was applied — rollback refused; remove the entry by hand`,
        fsLike,
      ),
    { fsLike, lockOpts },
  );
  const ts = now();
  writeCandidate(
    root,
    { ...c, status: "rolled-back", rolledBackAt: ts, rolledBackBy: by },
    { fsLike },
  );
  appendAudit(
    root,
    { id, action: "rolled-back", by, destination: blob.destination },
    { now, fsLike },
  );
  lessonTelemetry(
    root,
    { action: "rolled-back", role: c.role, id, by, session: c.session ?? "", scope: c.scope },
    { fsLike, now },
  );
  return {
    ok: true,
    id,
    destination: blob.destination,
    restored: blob.preImage === null ? "deleted" : "pre-image",
  };
}
