// skill-gap-scan: the Stop-time gap check runs at most once per session, only when the telemetry log
// changed, never throws, and records its own offer delivery.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { TELEMETRY_LOG } from "../paths.mjs";
import { onStopGapScan, SCAN_CURSOR, shouldScan } from "./skill-gap-scan.mjs";
import { OFFER_STATE } from "./skill-offer-state.mjs";
import { makeTempDir } from "./test-tmp.mjs";

test("scans once per session and only when the log changed", () => {
  assert.equal(shouldScan(null, 10, "s1"), true);
  assert.equal(shouldScan({ size: 10, session: "s0" }, 10, "s1"), false);
  assert.equal(shouldScan({ size: 10, session: "s1" }, 20, "s1"), false);
  assert.equal(shouldScan({ size: 10, session: "s0" }, 20, "s1"), true);
});

test("a missing or corrupt telemetry log proposes nothing and does not throw", () => {
  const root = makeTempDir("pd-scan-");
  assert.deepEqual(onStopGapScan({ session_id: "s1" }, { root }).proposed, []);
  const log = join(root, TELEMETRY_LOG);
  mkdirSync(dirname(log), { recursive: true });
  writeFileSync(log, "{not json\n");
  assert.deepEqual(onStopGapScan({ session_id: "s2" }, { root }).proposed, []);
});

test("a new gap yields one offer line", () => {
  const root = makeTempDir("pd-scan-hit-");
  const r = onStopGapScan(
    { session_id: "s1" },
    {
      root,
      detectFn: () => ({ proposals: [{}], unavailable: [] }),
      proposeFn: () => [
        { id: "G-1", kind: "skill-gap", status: "proposed", proposedName: "hex-grid" },
      ],
      sizeOf: () => 5,
    },
  );
  assert.deepEqual(r.proposed, ["G-1"]);
  assert.match(r.line, /\[skills\].*hex-grid/);
  const state = JSON.parse(readFileSync(join(root, OFFER_STATE), "utf8"));
  assert.ok(state["G-1"].stop, "the Stop delivery is recorded");
});

test("the cursor is written after a scan, so the same session does not scan again", () => {
  const root = makeTempDir("pd-scan-cursor-");
  let calls = 0;
  const opts = {
    root,
    detectFn: () => {
      calls++;
      return { proposals: [], unavailable: [] };
    },
    proposeFn: () => [],
    sizeOf: () => 7,
  };
  assert.equal(onStopGapScan({ session_id: "s1" }, opts).ran, true);
  const cursor = JSON.parse(readFileSync(join(root, SCAN_CURSOR), "utf8"));
  assert.equal(cursor.size, 7);
  assert.equal(cursor.session, "s1");
  assert.equal(onStopGapScan({ session_id: "s1" }, opts).ran, false);
  assert.equal(calls, 1);
});

test("a throwing detector fails open and leaves no cursor", () => {
  const root = makeTempDir("pd-scan-boom-");
  const r = onStopGapScan(
    { session_id: "s1" },
    {
      root,
      detectFn: () => {
        throw new Error("boom");
      },
      sizeOf: () => 5,
    },
  );
  assert.deepEqual(r, { ran: false, proposed: [], line: "" });
  assert.throws(() => readFileSync(join(root, SCAN_CURSOR), "utf8"));
});
