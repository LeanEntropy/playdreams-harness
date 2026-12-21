// Hook-liveness canary: the counters, the verdict, and the active probe.
// The canary's whole job is to make a silent PreToolUse blackout visible, so the
// cases that matter are (a) a real blackout is flagged, (b) normal work never
// is, and (c) nothing here can throw into a hook.
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  livenessBanner,
  livenessExit,
  livenessVerdict,
  probeDispatcher,
  QUIET_STOP_THRESHOLD,
  readLiveness,
  stampLiveness,
  STOP_DARK_THRESHOLD,
} from "./hook-liveness.mjs";
import { withLock } from "./lib/memory-lock.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { HOOK_LIVENESS } from "./paths.mjs";
import { EXIT } from "./verdict.mjs";

const withRoot = (fn) => {
  const root = makeTempDir("hook-liveness-");
  try {
    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

// ── counters ──────────────────────────────────────────────────────────────────

test("a missing record reads as blank rather than throwing", () => {
  withRoot((root) => {
    assert.deepEqual(readLiveness(root), {
      pretool: { n: 0, ts: null },
      stop: { n: 0, ts: null },
      quietStops: 0,
      seenPretoolN: 0,
    });
  });
});

test("a truncated/garbage record reads as blank (a racing write must not break a hook)", () => {
  withRoot((root) => {
    stampLiveness("PreToolUse", { root }); // creates the dir
    writeFileSync(join(root, HOOK_LIVENESS), '{"pretool":{"n":3,');
    assert.equal(readLiveness(root).pretool.n, 0);
  });
});

test("PreToolUse and Stop each bump their own counter and timestamp", () => {
  withRoot((root) => {
    stampLiveness("PreToolUse", { root, now: 1000 });
    stampLiveness("PreToolUse", { root, now: 2000 });
    const rec = stampLiveness("Stop", { root, now: 3000 });
    assert.equal(rec.pretool.n, 2);
    assert.equal(rec.stop.n, 1);
    assert.equal(rec.pretool.ts, new Date(2000).toISOString());
    assert.equal(rec.stop.ts, new Date(3000).toISOString());
    // Persisted, not just returned.
    assert.equal(readLiveness(root).pretool.n, 2);
  });
});

test("an unknown event is a no-op (no counter moves, no file churn)", () => {
  withRoot((root) => {
    stampLiveness("PreToolUse", { root });
    const before = readFileSync(join(root, HOOK_LIVENESS), "utf8");
    stampLiveness("PostToolUse", { root });
    assert.equal(readFileSync(join(root, HOOK_LIVENESS), "utf8"), before);
  });
});

// ── the blackout signal ───────────────────────────────────────────────────────

const required = { stopRequired: true, stopRegistered: true };
const noStop = (n) => ({ pretool: { n }, stop: { n: 0 }, quietStops: 0, seenPretoolN: 0 });

test("982 PreToolUse calls without a required, registered Stop suggest a dark gate", () => {
  const v = livenessVerdict(noStop(982), required);
  assert.equal(v.status, "stop-dark-suspected");
  assert.match(livenessBanner(v), /^\[hooks\].*Stop.*982/);
});

test("a lost Stop registration is visible regardless of the tool count or previous Stops", () => {
  for (const n of [0, 1, 49, 50, 982]) {
    const v = livenessVerdict({ ...noStop(n), stop: { n: 1 } }, { stopRequired: true });
    assert.equal(v.status, "stop-unregistered");
    assert.match(livenessBanner(v), /^\[hooks\].*Stop.*\.claude\/settings\.json/);
  }
});

test("only a required, registered Stop with zero fires is suspect at 50 calls", () => {
  assert.equal(STOP_DARK_THRESHOLD, 50);
  assert.equal(livenessVerdict(noStop(0), required).status, "unknown");
  assert.equal(livenessVerdict(noStop(49), required).status, "live");
  assert.equal(livenessVerdict(noStop(50), required).status, "stop-dark-suspected");
  assert.equal(livenessVerdict({ ...noStop(982), stop: { n: 1 } }, required).status, "live");
  assert.equal(livenessVerdict(noStop(982)).status, "live");
  assert.equal(livenessVerdict(noStop(982), { stopRegistered: true }).status, "live");
});

test("only the 50th PreToolUse without a Stop crosses, with the warning latched on disk", () => {
  withRoot((root) => {
    for (let n = 1; n <= 51; n++) {
      const rec = stampLiveness("PreToolUse", { root });
      assert.equal(rec.crossed, n === 50, `call ${n}`);
    }
    assert.equal(readLiveness(root).stopDarkWarned, true);
    assert.equal(stampLiveness("Stop", { root }).crossed, false);
    assert.equal(stampLiveness("PostToolUse", { root }).crossed, false);
  });
});

test("the first stamp on an older dark record warns once, a prior Stop rules it out", () => {
  withRoot((root) => {
    stampLiveness("Stop", { root });
    const seed = (rec) => writeFileSync(join(root, HOOK_LIVENESS), JSON.stringify(rec));
    seed({ ...noStop(49), stop: { n: 1 } });
    assert.equal(stampLiveness("PreToolUse", { root }).crossed, false);
    seed(noStop(982));
    assert.equal(stampLiveness("PreToolUse", { root }).crossed, true);
    assert.equal(stampLiveness("PreToolUse", { root }).crossed, false);
  });
});

test("a competing writer cannot claim the same threshold crossing", () => {
  withRoot((root) => {
    const file = join(root, HOOK_LIVENESS);
    withLock(file, () => {
      writeFileSync(file, JSON.stringify(noStop(49)));
      assert.equal(stampLiveness("PreToolUse", { root }).crossed, false);
      assert.equal(readLiveness(root).pretool.n, 49);
    });
    assert.equal(stampLiveness("PreToolUse", { root }).crossed, true);
  });
});

test("a turn that fires PreToolUse resets the quiet-stop streak", () => {
  withRoot((root) => {
    for (let i = 0; i < QUIET_STOP_THRESHOLD; i++) stampLiveness("Stop", { root });
    assert.equal(readLiveness(root).quietStops, QUIET_STOP_THRESHOLD);
    stampLiveness("PreToolUse", { root });
    const rec = stampLiveness("Stop", { root });
    assert.equal(rec.quietStops, 0, "one PreToolUse fire clears the alarm");
    assert.equal(livenessVerdict(rec).status, "live");
  });
});

test("BLACKOUT: consecutive turn-ends with zero PreToolUse fires trip the verdict", () => {
  withRoot((root) => {
    stampLiveness("PreToolUse", { root }); // a healthy turn first
    stampLiveness("Stop", { root });
    let rec;
    for (let i = 0; i < QUIET_STOP_THRESHOLD; i++) rec = stampLiveness("Stop", { root });
    const v = livenessVerdict(rec);
    assert.equal(v.status, "blackout-suspected");
    assert.equal(v.quietStops, QUIET_STOP_THRESHOLD);
    assert.match(v.detail, /zero PreToolUse hook fires/);
  });
});

test("one quiet turn below the threshold is still 'live' (no false alarm on a talk-only turn)", () => {
  withRoot((root) => {
    stampLiveness("PreToolUse", { root });
    stampLiveness("Stop", { root });
    const rec = stampLiveness("Stop", { root });
    assert.equal(livenessVerdict(rec).status, "live");
  });
});

test("no history at all is 'unknown', never an alarm", () => {
  assert.equal(livenessVerdict(null).status, "unknown");
  assert.equal(livenessVerdict(undefined).status, "unknown");
  withRoot((root) => assert.equal(livenessVerdict(readLiveness(root)).status, "unknown"));
});

test("the verdict is purely counter-driven — an idle session can never alarm", () => {
  // Same record, an hour apart: no wall-clock term exists, so the verdict is stable.
  const rec = {
    pretool: { n: 9, ts: null },
    stop: { n: 9, ts: null },
    quietStops: 0,
    seenPretoolN: 9,
  };
  assert.equal(livenessVerdict(rec).status, "live");
});

// ── surfacing ─────────────────────────────────────────────────────────────────

test("the banner line appears ONLY on a suspected blackout", () => {
  assert.equal(livenessBanner({ status: "live", quietStops: 0, detail: "x" }), null);
  assert.equal(livenessBanner({ status: "unknown", quietStops: 0, detail: "x" }), null);
  assert.equal(livenessBanner(null), null);
  const line = livenessBanner({ status: "blackout-suspected", quietStops: 4, detail: "4 turns" });
  assert.match(line, /^\[hooks\]/);
  assert.match(line, /DARK/);
  assert.match(line, /hook-liveness\.mjs --probe/, "the line must name the follow-up command");
});

// ── the active probe ──────────────────────────────────────────────────────────

test("probeDispatcher confirms the real dispatcher denies via JSON + exit 0", () => {
  // Repo root, real child process: this is the check a human runs after the
  // counters go dark, to tell "runtime is not calling us" from "we regressed".
  const root = join(import.meta.dirname, "..", "..");
  const p = probeDispatcher({ root });
  assert.equal(p.ok, true, `probe failed: ${p.reason}`);
  assert.match(p.reason, /secret/i);
});

test("probeDispatcher reports (never throws) when the dispatcher is absent", () => {
  withRoot((root) => {
    const p = probeDispatcher({ root });
    assert.equal(p.ok, false);
    assert.match(p.reason, /dispatcher not found/);
  });
});

// ── THE CANARY THAT EXITED 0 ON A DETECTED BLACKOUT ──────────────────────────
// `--strict` gated the only nonzero exit, and nothing mandates passing it. These tests fail against
// the version whose last line was
//   `if (verdict.status === "blackout-suspected" && argv.includes("--strict")) process.exit(1)`.

const silent = { log() {}, error() {} };

test("a DETECTED blackout fails by default — --strict is no longer what makes it count", () => {
  const v = livenessVerdict({ pretool: { n: 4 }, stop: { n: 9 }, quietStops: 99 });
  assert.equal(v.status, "blackout-suspected");
  assert.equal(
    livenessExit(v, null),
    EXIT.fail,
    "the one state this canary exists to detect is a FAIL",
  );
});

test("NO HEARTBEATS is unverifiable, not a pass — a fresh box and a blackout look identical here", () => {
  const v = livenessVerdict({ pretool: { n: 0 }, stop: { n: 0 } });
  assert.equal(v.status, "unknown");
  assert.equal(livenessExit(v, null), EXIT.unverifiable);
});

test("a live install passes, and a failed --probe fails even when the heartbeat looks live", () => {
  const live = livenessVerdict({ pretool: { n: 12 }, stop: { n: 5 }, quietStops: 0 });
  assert.equal(livenessExit(live, null), EXIT.pass);
  assert.equal(livenessExit(live, { ok: true }), EXIT.pass);
  assert.equal(livenessExit(live, { ok: false, reason: "wrong deny shape" }), EXIT.fail);
});

test("a passing probe never rescues an unverifiable heartbeat into a pass", () => {
  const unknown = livenessVerdict({ pretool: { n: 0 }, stop: { n: 0 } });
  assert.equal(
    livenessExit(unknown, { ok: true }),
    EXIT.unverifiable,
    "the probe proves the harness's own code path, never that the runtime invokes it",
  );
});
