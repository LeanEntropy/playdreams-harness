// feature-burst — one scenario run as a frame burst with event markers, shared by feature-checks.mjs
// (scenario + timing checks, prove-fails) and feature-reference.mjs (propose). Godot only.
//
// A run is ONE `runCapture` burst (run-capture.mjs) on the scenario's entry scene with:
//   - the entry route + seed args as USER args (lib/feature-scenario.mjs scenarioUserArgs);
//   - a private user:// every time (lib/isolated-user-dir.mjs), so the seed builds the save state
//     from nothing and no real profile leaks in;
//   - `--fixed-fps` from the spec for a deterministic burst — or, for a TIMING run, no fixed fps and
//     no settle frames ("cold"), optionally with an injected hitch, so wall-clock stalls are real.
// The result is a burst record: { fixedFps, frames: [{ path, frame, tMs }], events }.
import path from "node:path";
import { parseBurstFrames, parseFeatureEvents, shotLabel } from "./capture-markers.mjs";
import { projectViewportSize } from "./capture-size.mjs";
import { captureTimeoutMs } from "./capture-timeout.mjs";
import { scenarioUserArgs } from "./feature-scenario.mjs";
import { createIsolatedUserDir } from "./isolated-user-dir.mjs";

const LABEL_RE = /[^a-z0-9-]+/g;
export const burstLabel = (...parts) =>
  `fc-${parts.join("-").toLowerCase().replace(LABEL_RE, "-")}`.slice(0, 80);

/**
 * Run one burst. `runCaptureFn` is run-capture.mjs's runCapture (injectable). Returns
 * { ok: true, burst } or { ok: false, status: "unverifiable", reason } — a capture that did not
 * complete is never a fail of the feature, it is an instrument that could not look.
 */
export async function captureScenarioBurst({
  projectDir,
  spec,
  label,
  timing = false,
  hitch = null,
  godotBin = process.env.GODOT_BIN || "godot",
  runCaptureFn,
  userDirFn = createIsolatedUserDir,
}) {
  const fixedFps = timing ? null : (spec.fixedFps ?? null);
  const r = await runCaptureFn({
    godotBin,
    projectDir,
    scene: spec.entry.scene,
    label,
    afterFrames: timing ? 0 : (spec.burst.afterFrames ?? 0),
    fixedFps: fixedFps ?? undefined,
    burst: spec.burst.frames,
    burstInterval: spec.burst.intervalFrames ?? undefined,
    userArgs: scenarioUserArgs(spec, { hitch }),
    viewSize: projectViewportSize(projectDir),
    timeoutMs: captureTimeoutMs({}) + (hitch?.ms ?? 0),
    userDirFn,
  });
  if (r?.status !== "ok" || !Array.isArray(r.pngPaths) || !r.pngPaths.length)
    return {
      ok: false,
      status: "unverifiable",
      reason: `the burst capture did not complete (${r?.status ?? "no result"}${r?.error ? `: ${r.error}` : ""})`,
    };
  const marks = new Map(parseBurstFrames(r.stdout ?? "").map((m) => [m.label, m]));
  const frames = r.pngPaths.map((p) => {
    const m = marks.get(shotLabel(p));
    return { path: path.resolve(projectDir, p), frame: m?.frame ?? null, tMs: m?.tMs ?? null };
  });
  if (frames.some((f) => f.tMs == null))
    return {
      ok: false,
      status: "unverifiable",
      reason:
        "the burst carries no [SCREENSHOT-FRAME] timing lines — the installed Screenshot autoload predates feature checks; update the harness autoloads",
    };
  return { ok: true, burst: { fixedFps, frames, events: parseFeatureEvents(r.stdout ?? "") } };
}

/**
 * The timing judgement for ONE run: every expected event present and in order, and each stage
 * (from -> to) visible for at least `minMs` of wall-clock time. Never pixel equality.
 * Returns { status: "pass"|"fail", reasons, stages }.
 */
export function timingVerdict(burst, spec) {
  const reasons = [];
  const first = (n) => burst.events.find((e) => e.name === n) ?? null;
  const missing = spec.events.filter((n) => !first(n));
  if (missing.length) reasons.push(`missing event(s): ${missing.join(", ")}`);
  const seen = burst.events
    .map((e) => e.name)
    .filter((n, i, a) => spec.events.includes(n) && a.indexOf(n) === i);
  const expected = spec.events.filter((n) => seen.includes(n));
  if (seen.join() !== expected.join())
    reasons.push(`event order ${seen.join(" > ")} != expected ${expected.join(" > ")}`);
  const stages = (spec.stages ?? []).map((s) => {
    const a = first(s.from);
    const b = first(s.to);
    const ms = a && b ? b.tMs - a.tMs : null;
    if (ms != null && ms < s.minMs)
      reasons.push(
        `stage ${s.from} -> ${s.to} was visible ${ms} ms, below the ${s.minMs} ms minimum`,
      );
    return { from: s.from, to: s.to, ms, minMs: s.minMs };
  });
  return { status: reasons.length ? "fail" : "pass", reasons, stages };
}
