// export-android --install-android-build-template (I042): pass Godot's own flag on the export command,
// but SUPERVISED. Headless, the flag has been seen to fall through to a headless editor and hang
// forever (Godot 4.6.2), so the run is killed at a timeout and fails with one named remedy rather than
// wedging the build. Success is proven, not assumed: exit 0 with no android/build is a failure too.
import { existsSync } from "node:fs";
import path from "node:path";
import { longRun } from "./lib/long-run.mjs";
import { spawnSmokeChild } from "./lib/smoke-child.mjs";
import { timeLimits } from "./lib/time-limits.mjs";

export const TEMPLATE_FLAG = "--install-android-build-template";
export const TEMPLATE_TIMEOUT_MS = timeLimits().totalMs;
export const TEMPLATE_REMEDY =
  "open the project in the Godot editor and run Project > Install Android Build Template… (it writes " +
  "<project>/android/build), then re-run export-android WITHOUT --install-android-build-template";

export function templateInstalled(project, existsFn = existsSync) {
  return existsFn(path.join(project, "android", "build", "build.gradle"));
}

// Pure: pass the flag only when asked AND the template is not already there.
export function templateStep({ requested, installed }) {
  if (!requested) return { install: false, note: null };
  if (installed)
    return { install: false, note: "android build template already installed — not reinstalling" };
  return {
    install: true,
    note: "installing the android build template with this export (timeout-supervised)",
  };
}

// Pure: grade a supervised run ({ status:"timeout" } | { status:"godot_missing" } | { code }).
export function templateOutcome(result, { installedAfter, timeoutMs }) {
  if (result.status === "timeout")
    return {
      ok: false,
      status: "template_install_timeout",
      reason: `${result.reason ?? `Godot did not finish within ${Math.round(timeoutMs / 1000)}s`}: installing the template and exporting did not both finish, and Godot was stopped. That is no fault of the game. If it was the install that hangs (it can in a headless editor): ${TEMPLATE_REMEDY}`,
    };
  if (result.status === "godot_missing")
    return {
      ok: false,
      status: "godot_launch_failed",
      reason: `Godot did not launch (${result.stderr}). Remedy: point GODOT_BIN at the engine`,
    };
  if (result.code !== 0)
    return { ok: false, status: "godot_failed", reason: `godot exited ${result.code}` };
  if (!installedAfter)
    return {
      ok: false,
      status: "template_not_installed",
      reason: `godot exited 0 but android/build/build.gradle is absent — the template was not installed. Remedy: ${TEMPLATE_REMEDY}`,
    };
  return { ok: true, status: "exported", reason: "template installed and export finished" };
}

export async function runTemplateExport({
  cmd,
  args,
  project,
  timeoutMs = TEMPLATE_TIMEOUT_MS,
  spawnOpts = {},
  io = process,
  existsFn = existsSync,
}) {
  const child = spawnSmokeChild(cmd, args, { ...spawnOpts, stdio: ["ignore", "pipe", "pipe"] });
  const r = await longRun(child, {
    limits: { ...timeLimits(), totalMs: timeoutMs },
    onOutput: (d, to) => io[to].write(d),
    say: (line) => io.stdout.write(`[export-android] ${line}\n`),
  });
  const result = r.unfinished
    ? { status: "timeout", reason: r.reason }
    : r.error
      ? { status: "godot_missing", stderr: String(r.error) }
      : { code: r.code };
  return templateOutcome(result, {
    installedAfter: templateInstalled(project, existsFn),
    timeoutMs,
  });
}
