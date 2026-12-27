import "./lib/script-run.mjs";
import { pathToFileURL } from "node:url";
import { okAgrees } from "./lib/capture-agree.mjs";
import {
  errorNote,
  parseBurstOutput,
  parseRectsMarker,
  parseScreenshotMarker,
  parseSizeMarker,
  shotLabel,
} from "./lib/capture-markers.mjs";
import { CAPTURE_DRAIN_GRACE_MS, captureTimeoutMs } from "./lib/capture-timeout.mjs";
import { importCacheStatus, warmupIfStale } from "./lib/godot-import.mjs";
import { withIsolatedUser } from "./lib/isolated-user-dir.mjs";
import { killTree, spawnSmokeChild, tailLines } from "./lib/smoke-child.mjs";

// Screenshot capture runner for the PlayDreams CLI template.
// Launches Godot, watches stdout for the [SCREENSHOT] marker printed by the
// Screenshot autoload, enforces a timeout, and emits a JSON result.
// Blank-frame gate: pixel-verdict.mjs (shared with run-web-capture.mjs); RECORD: run-capture-cli.mjs.
// Marker parsers (lib/capture-markers.mjs) + okAgrees (lib/capture-agree.mjs) re-exported (budget).
export {
  parseBurstOutput,
  parseRectsMarker,
  parseScreenshotMarker,
  parseSizeMarker,
  READY_TIMEOUT_NOTE,
} from "./lib/capture-markers.mjs";
export { checkCaptureDims } from "./lib/capture-size.mjs";
export { okAgrees };

// Build the Godot argv for a capture run. `--capture=<label>` MUST be passed directly
// (Godot 4.6 does NOT forward args placed after a bare `--` separator to
// OS.get_cmdline_args(), so the Screenshot autoload would never see it). `afterFrames`,
// when set, lets a scene that spawns/advances state render before the shot is taken
// (the autoload otherwise captures the first — often empty — frame).
//
// CAPTURE TIMING (I046/I062/I065). `afterFrames` counts RENDER frames while forced-state code
// typically advances on REAL time (`create_timer`). A hidden window can run far above 60fps,
// so a modest frame count elapses BEFORE the state is applied and the capture silently shows the
// PRE-forced state — a passing, non-blank, WRONG screenshot. Three timings, in preference order:
//   1. `onReady`  -> `--capture-on-ready` (+ `--capture-ready-timeout=<s>`): the game calls
//      `Screenshot.mark_ready()` once its state is built and the shot is taken on that SIGNAL.
//      Deterministic — no tuning, and a state that never arrives fails loudly (ready_timeout)
//      instead of capturing the wrong frame. PREFERRED.
//   2. `afterSeconds` -> `--capture-after-seconds=<s>`: a real-time wait, for a project that
//      cannot call into the autoload.
//   3. `fixedFps` -> Godot's engine-level `--fixed-fps <n>`: pins the frame delta, which makes a
//      frame count and a `create_timer` advance in lockstep — it makes `afterFrames` MEAN
//      seconds (N / fps) instead of "however fast this box renders".
export function captureArgs({
  projectDir,
  scene,
  label,
  afterFrames,
  afterSeconds,
  onReady,
  readyTimeout,
  fixedFps,
  burst,
  burstInterval,
  width,
  height,
  viewSize = null, // no size requested: the project's own viewport (lib/capture-size.mjs)
  extraArgs = [],
  userArgs = [],
}) {
  const args = [
    "--path",
    projectDir,
    // Windowed: headless renders nothing. On Windows the hidden spawn (lib/env-child.mjs) hides the
    // window, NOT this position: Godot pulls an off-desktop start back onto the screen (4.8).
    "--position",
    "5000,5000",
  ];
  // Engine-level fixed frame delta — must precede the scene like every other engine flag.
  if (fixedFps != null) args.push("--fixed-fps", String(fixedFps));
  // Store-dimension capture: request the exact window size (Godot's --resolution)
  // AND tell the Screenshot autoload to enforce it against OS window-manager clamping
  // (--capture-size). Both flags MUST precede the scene, like every other capture arg.
  const size = width != null && height != null ? { width, height } : viewSize;
  if (size) {
    const wxh = `${size.width}x${size.height}`;
    args.push("--resolution", wxh, `--capture-size=${wxh}`);
  }
  args.push(scene, `--capture=${label}`);
  if (afterFrames != null) args.push(`--capture-after-frames=${afterFrames}`);
  if (afterSeconds != null) args.push(`--capture-after-seconds=${afterSeconds}`);
  if (onReady) {
    args.push("--capture-on-ready");
    if (readyTimeout != null) args.push(`--capture-ready-timeout=${readyTimeout}`);
  }
  if (burst != null && burst > 1) {
    args.push(`--capture-burst=${burst}`);
    if (burstInterval != null) args.push(`--capture-burst-interval=${burstInterval}`);
  }
  // Project-defined flags forwarded verbatim, AFTER the capture flags so they can
  // never displace them. A screenshot is only evidence about a DELIBERATELY
  // CONSTRUCTED state, and the only way a project can be told which state to
  // build is its own command line (Godot 4.6 does not forward args past a bare
  // `--`, so they must be real argv entries).
  for (const a of extraArgs) args.push(String(a));
  // --user-arg values go after a bare `--`, LAST: Godot hands them to OS.get_cmdline_user_args()
  // (and hides them from get_cmdline_args()), for a rig that reads only user args (I050/I330).
  if (userArgs.length > 0) args.push("--", ...userArgs.map(String));
  return args;
}

// Launch Godot on `scene`, wait for the [SCREENSHOT] marker, resolve a result (`spawnFn` injectable).
// Result: { status: "ok"|"no_marker"|"timeout"|"error"|"godot_missing"|"import_unverifiable", pngPath?, error?, note?,
// stderr?, stdoutTail } — EVERY result carries stdoutTail (the last 40 lines, [] when nothing ran);
// a timeout also carries { elapsedMs, timeoutMs }.
// `timeoutMs` omitted -> derived from the requested waits (captureTimeoutMs). An ok result also
// carries `size` (the autoload's [SCREENSHOT-SIZE] line for the judged PNG, or null) and the FULL
// `stdout`: after the success marker the child is drained to its exit, bounded by `drainGraceMs`
// (then killTree), so output a rig prints after the shot is kept and a hung child still dies.
// Every option not named below is a captureArgs option, forwarded as-is.
export function runCapture({
  godotBin,
  timeoutMs: timeoutArg,
  importTimeoutMs, // the warmup's own budget; undefined -> DEFAULT_IMPORT_TIMEOUT_MS (600 s)
  statusFn = importCacheStatus, // stale-cache probe, injectable for tests
  spawnFn: spawnFnRaw = spawnSmokeChild, // POSIX: a group leader, so killTree reaches descendants
  userDirFn = null, // per-run isolated user:// factory; null = none (idx37, see withIsolatedUser)
  drainGraceMs = CAPTURE_DRAIN_GRACE_MS, // post-success drain bound
  ...argOpts
}) {
  const { projectDir, afterSeconds, onReady, readyTimeout, burst } = argOpts;
  const isBurst = burst != null && burst > 1;
  // Budget derived from the waits this capture asked for (capture-timeout.mjs), never a flat 45 s.
  const timeoutMs = timeoutArg ?? captureTimeoutMs({ onReady, readyTimeout, afterSeconds });
  const { spawnFn, finalize } = withIsolatedUser(userDirFn, spawnFnRaw);
  // Import warmup ONLY on a stale cache (lib/godot-import.mjs), on its own budget; an incomplete
  // pass resolves `import_unverifiable` instead of capturing a half-imported project. A warm cache
  // spawns the capture synchronously (no await gap), so a marker on the first tick is never missed.
  const warm = statusFn(projectDir).stale
    ? warmupIfStale({ godotBin, projectDir, spawnFn, statusFn, timeoutMs: importTimeoutMs })
    : null;
  const capture = () =>
    new Promise((resolve) => {
      let child;
      try {
        child = spawnFn(godotBin, captureArgs(argOpts));
      } catch (e) {
        resolve({ status: "godot_missing", stderr: String(e) });
        return;
      }

      let stdout = "";
      let stderr = "";
      let decided = false; // a verdict is chosen; later markers are only collected
      let resolved = false;
      let closed = false;
      let okPending = null; // the success verdict, waiting for the child's exit (drain)
      let drainTimer;
      const started = Date.now();

      // `stdout` included for callers that read past the [SCREENSHOT] marker (the controls witness
      // parses [WITNESS] lines from a PNG-less run). Additive — a `result` key still overrides it.
      const settle = (result, code = null) => {
        if (resolved) return;
        resolved = true;
        clearTimeout(timer);
        clearTimeout(drainTimer);
        resolve({ stderr, stdout, ...okAgrees(result, `${stdout}\n${stderr}`, code) });
      };
      // A failed settle kills the child's WHOLE tree (killTree: taskkill /T /F on Windows, the process
      // group on POSIX) unless it already exited — a bare child.kill() left descendants alive, and a
      // hung or draw-stalled Godot must never outlive its verdict (I078/I080). A saved capture quits
      // itself, so success waits for that exit (draining stdout) and kills only past the grace.
      const finish = async (result) => {
        if (decided) return;
        decided = true;
        clearTimeout(timer);
        if (closed) return settle(result);
        if (result.status === "ok") {
          okPending = result;
          drainTimer = setTimeout(() => killTree(child).then(() => settle(result)), drainGraceMs);
          return;
        }
        await killTree(child);
        settle(result);
      };

      const timer = setTimeout(
        () =>
          finish({
            status: "timeout",
            // A timer may fire a millisecond early against Date.now(); the budget did elapse.
            elapsedMs: Math.max(timeoutMs, Date.now() - started),
            timeoutMs,
            stdoutTail: tailLines(stdout),
          }),
        timeoutMs,
      );

      child.on("error", (e) => finish({ status: "godot_missing", stderr: String(e) }));

      child.stdout?.on("data", (d) => {
        stdout += d.toString();
        if (decided) return;
        if (isBurst) {
          // Burst: wait for the DONE marker (per-frame markers accumulate); an
          // error marker fails immediately — a partial set lies to the verdict.
          const b = parseBurstOutput(stdout);
          const last = shotLabel(b.pngPaths.at(-1));
          if (b.error) finish({ status: "error", error: b.error, ...errorNote(b.error) });
          else if (b.done)
            finish({
              status: "ok",
              pngPaths: b.pngPaths,
              expected: b.expected,
              // The judged (last) frame's own size line; an unlabelled one is not associable.
              size: last ? parseSizeMarker(stdout, { label: last, allowUnlabelled: false }) : null,
            });
          return;
        }
        const m = parseScreenshotMarker(stdout);
        if (!m.found) return;
        if (m.status === "ok")
          finish({
            status: "ok",
            pngPath: m.pngPath,
            size: parseSizeMarker(stdout, { label: shotLabel(m.pngPath) }),
            ...(parseRectsMarker(stdout) ?? {}),
          });
        else finish({ status: "error", error: m.error, ...errorNote(m.error) });
      });

      child.stderr?.on("data", (d) => {
        stderr += d.toString();
      });

      child.on("close", (code) => {
        closed = true;
        if (okPending) return settle(okPending, code); // drained: the game quit after its shot
        // Process ended before any [SCREENSHOT] marker was seen. A clean exit
        // means the capture point was never reached (distinct from a hang,
        // which the timer reports as "timeout").
        if (code === 0) finish({ status: "no_marker" });
        else finish({ status: "error", error: `godot exited ${code}` });
      });
    });
  const run = warm ? warm.then((fail) => fail ?? capture()) : capture();
  return finalize(run.then((r) => ({ stdoutTail: tailLines(r.stdout ?? ""), ...r })));
}

// The CLI driver (argv, capture, floors, record) lives in run-capture-cli.mjs (300-line cap); it
// statically imports this module, so the entry guard reaches it by dynamic import to avoid a cycle.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  import("./run-capture-cli.mjs").then((m) => m.main());
}
