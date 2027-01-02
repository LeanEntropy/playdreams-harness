import assert from "node:assert/strict";
import { test } from "node:test";
import { parseBurstFrames, parseFeatureEvents } from "./capture-markers.mjs";
import { captureScenarioBurst, timingVerdict } from "./feature-burst.mjs";
import {
  hitchUserArgs,
  parseHitchArgs,
  scenarioUserArgs,
  validateScenario,
} from "./feature-scenario.mjs";

const SPEC = {
  schema: "feature-scenario/1",
  entry: { scene: "res://scenes/streak.tscn", args: ["--route=victory"] },
  seed: { args: ["--seed-profile=day3"] },
  fixedFps: 30,
  burst: { frames: 3, intervalFrames: 2 },
  events: ["day_marked", "bloom_start", "bloom_end"],
  tolerances: { frameDelta: 8, maxDiffFraction: 0.02, eventMs: 100 },
  stages: [{ from: "bloom_start", to: "bloom_end", minMs: 400 }],
};

test("marker parsers: feature events (frame optional) and burst frame timing", () => {
  const out = [
    "[FEATURE-EVENT] day_marked 1200 frame=40",
    "noise [FEATURE-EVENT] not_at_line_start 5",
    "[FEATURE-EVENT] error=bad_name",
    "[FEATURE-EVENT] bloom_start 1500\r",
    "[SCREENSHOT-FRAME] label=fc-x-b000 frame=12 t_ms=900",
    "[SCREENSHOT-FRAME] label=fc-x-b001 frame=x t_ms=950",
  ].join("\n");
  assert.deepEqual(parseFeatureEvents(out), [
    { name: "day_marked", tMs: 1200, frame: 40 },
    { name: "bloom_start", tMs: 1500, frame: null },
  ]);
  assert.deepEqual(parseBurstFrames(out), [{ label: "fc-x-b000", frame: 12, tMs: 900 }]);
});

test("hitch args: built and parsed like feature_markers.gd (both needed, capped, malformed = off)", () => {
  assert.deepEqual(hitchUserArgs({ ms: 300, frame: 5 }), [
    "--pd-hitch-ms=300",
    "--pd-hitch-frame=5",
  ]);
  assert.deepEqual(parseHitchArgs(["--x", "--pd-hitch-ms=300", "--pd-hitch-frame=5"]), {
    ms: 300,
    frame: 5,
  });
  assert.deepEqual(parseHitchArgs(["--pd-hitch-ms=99999", "--pd-hitch-frame=0"]), {
    ms: 10000,
    frame: 0,
  });
  assert.equal(parseHitchArgs(["--pd-hitch-ms=300"]), null);
  assert.equal(parseHitchArgs(["--pd-hitch-ms=abc", "--pd-hitch-frame=5"]), null);
  assert.equal(parseHitchArgs(["--pd-hitch-ms=0", "--pd-hitch-frame=5"]), null);
  assert.equal(parseHitchArgs(["--pd-hitch-ms=100", "--pd-hitch-frame=-1"]), null);
});

test("scenario args: entry route, then seed, then hitch; harness-owned or odd args are refused", () => {
  assert.deepEqual(scenarioUserArgs(SPEC, { hitch: { ms: 10, frame: 1 } }), [
    "--route=victory",
    "--seed-profile=day3",
    "--pd-hitch-ms=10",
    "--pd-hitch-frame=1",
  ]);
  const bad = {
    ...SPEC,
    entry: { scene: "res://a.tscn", args: ["--capture=x", "rm -rf /", "--pd-hitch-ms=5"] },
  };
  const errs = validateScenario(bad).errors.join("\n");
  assert.match(errs, /--capture=x is a harness-owned flag/);
  assert.match(errs, /"rm -rf \/" is not a plain --flag/);
  assert.match(errs, /--pd-hitch-ms=5 is a harness-owned flag/);
  assert.match(
    validateScenario({ ...SPEC, entry: { scene: "res://../x.tscn" } }).errors.join(),
    /entry\.scene/,
  );
});

test("captureScenarioBurst: fixed fps, isolated user dir, user args; frames timed from markers", async () => {
  let seen;
  const fake = async (o) => {
    seen = o;
    return {
      status: "ok",
      pngPaths: ["screenshots/l-b000.png", "screenshots/l-b001.png"],
      stdout:
        "[SCREENSHOT-FRAME] label=l-b000 frame=10 t_ms=500\n[FEATURE-EVENT] day_marked 520 frame=11\n[SCREENSHOT-FRAME] label=l-b001 frame=12 t_ms=566\n",
    };
  };
  const dirFn = () => null;
  const r = await captureScenarioBurst({
    projectDir: "/g",
    spec: SPEC,
    label: "l",
    runCaptureFn: fake,
    userDirFn: dirFn,
  });
  assert.equal(r.ok, true);
  assert.equal(seen.fixedFps, 30);
  assert.equal(seen.userDirFn, dirFn);
  assert.deepEqual(seen.userArgs, ["--route=victory", "--seed-profile=day3"]);
  assert.deepEqual(
    r.burst.frames.map((f) => f.frame),
    [10, 12],
  );
  assert.deepEqual(r.burst.events, [{ name: "day_marked", tMs: 520, frame: 11 }]);
  const cold = await captureScenarioBurst({
    projectDir: "/g",
    spec: SPEC,
    label: "l",
    timing: true,
    hitch: { ms: 50, frame: 2 },
    runCaptureFn: fake,
  });
  assert.equal(seen.fixedFps, undefined);
  assert.equal(seen.afterFrames, 0);
  assert.ok(seen.userArgs.includes("--pd-hitch-ms=50"));
  assert.equal(cold.ok, true);
});

test("captureScenarioBurst: a failed capture or an old autoload (no frame markers) is unverifiable", async () => {
  const failed = await captureScenarioBurst({
    projectDir: "/g",
    spec: SPEC,
    label: "l",
    runCaptureFn: async () => ({ status: "timeout" }),
  });
  assert.deepEqual([failed.ok, failed.status], [false, "unverifiable"]);
  const old = await captureScenarioBurst({
    projectDir: "/g",
    spec: SPEC,
    label: "l",
    runCaptureFn: async () => ({ status: "ok", pngPaths: ["screenshots/l-b000.png"], stdout: "" }),
  });
  assert.match(old.reason, /predates feature checks/);
});

test("timingVerdict: order and minimum stage duration, never pixels", () => {
  const ev = (pairs) => ({ events: pairs.map(([name, tMs]) => ({ name, tMs, frame: null })) });
  assert.equal(
    timingVerdict(
      ev([
        ["day_marked", 0],
        ["bloom_start", 100],
        ["bloom_end", 600],
      ]),
      SPEC,
    ).status,
    "pass",
  );
  const short = timingVerdict(
    ev([
      ["day_marked", 0],
      ["bloom_start", 100],
      ["bloom_end", 200],
    ]),
    SPEC,
  );
  assert.equal(short.status, "fail");
  assert.match(short.reasons.join(), /visible 100 ms, below the 400 ms minimum/);
  const order = timingVerdict(
    ev([
      ["bloom_start", 0],
      ["day_marked", 10],
      ["bloom_end", 900],
    ]),
    SPEC,
  );
  assert.match(order.reasons.join(), /event order/);
  assert.match(
    timingVerdict(ev([["day_marked", 0]]), SPEC).reasons.join(),
    /missing event\(s\): bloom_start, bloom_end/,
  );
});
