import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { RECONCILE_PENDING, SCREENSHOTS_DIR } from "../scripts/paths.mjs";
import { runReconcileDetect, shouldArm } from "./reconcile-detect.mjs";

// Helper timestamps
const T1 = 1000; // older
const T2 = 2000; // newer

test("arms when a fresh capture exists and nothing pending", () => {
  assert.equal(
    shouldArm({ newestCaptureMs: T2, reconcileSeenMs: T1, alreadyPending: false }),
    true,
  );
});

test("arms when reconcileSeenMs is null (never reconciled) and capture exists", () => {
  assert.equal(
    shouldArm({ newestCaptureMs: T2, reconcileSeenMs: null, alreadyPending: false }),
    true,
  );
});

test("does NOT arm when already pending", () => {
  assert.equal(
    shouldArm({ newestCaptureMs: T2, reconcileSeenMs: T1, alreadyPending: true }),
    false,
  );
});

test("does NOT arm when no capture (newestCaptureMs is null)", () => {
  assert.equal(
    shouldArm({ newestCaptureMs: null, reconcileSeenMs: null, alreadyPending: false }),
    false,
  );
});

test("does NOT arm when newest capture is older than last reconcile-seen", () => {
  assert.equal(
    shouldArm({ newestCaptureMs: T1, reconcileSeenMs: T2, alreadyPending: false }),
    false,
  );
});

test("does NOT arm when capture equals reconcile-seen exactly (not strictly newer)", () => {
  assert.equal(
    shouldArm({ newestCaptureMs: T2, reconcileSeenMs: T2, alreadyPending: false }),
    false,
  );
});

test("runReconcileDetect defaults to the harness install root, not cwd", () => {
  // This is a Stop hook: its cwd is the last tool call's directory. The old process.cwd()
  // default meant the mkdirSync(recursive) below could plant a stray `.playdreams/var/state/`
  // there. The Stop dispatcher passes the runtime-supplied root explicitly; this is the default.
  const original = process.cwd();
  const nested = makeTempDir("ph-reconcile-cwd-");
  try {
    process.chdir(nested);
    // No screenshots anywhere => shouldArm is false => nothing is written at all. What matters
    // is that the arming decision was made about the INSTALL root, not about `nested`.
    assert.deepEqual(runReconcileDetect(), { armed: false });
    assert.ok(!existsSync(join(nested, ".playdreams")), "must not touch the cwd");
  } finally {
    process.chdir(original);
    rmSync(nested, { recursive: true, force: true });
  }
});

test("runReconcileDetect arms only inside the root it is given", () => {
  const root = makeTempDir("ph-reconcile-");
  try {
    mkdirSync(join(root, SCREENSHOTS_DIR), { recursive: true });
    writeFileSync(join(root, SCREENSHOTS_DIR, "shot.png"), "x");
    assert.deepEqual(runReconcileDetect(root), { armed: true });
    assert.ok(existsSync(join(root, RECONCILE_PENDING)));
    // Second call is a no-op: the flag is already pending.
    assert.deepEqual(runReconcileDetect(root), { armed: false });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
