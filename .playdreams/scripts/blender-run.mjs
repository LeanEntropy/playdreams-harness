// blender-run — run one PlayDreams bpy script headless, the reliable way:
// `blender -b [file.blend] --factory-startup --python-exit-code 1 -P <script> -- <args>`.
// Without --python-exit-code a failing script still exits 0; --factory-startup keeps user add-ons
// (and their network calls) out. Every script prints ONE final `PD_RESULT <json>` line; no line
// means the script did not finish, whatever the exit code says.
// Process safety: every run is bounded (5 min by default; the caller's timeoutMs overrides,
// e.g. blender-glb --timeout-sec), and a timeout stops ONLY the child this run spawned, never a Blender the user has
// open. A script must never save over the .blend it was handed: the input is hashed before and
// after, and a changed file fails the run loudly (work on a copy, write to a new path).
// Launch contract adapted from scenario-labs/skills skills/dcc/blender/scenario-blender-expert/references/bpy-reliability.md (MIT, (c) 2026 Scenario).
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn as spawnChild, spawnSync } from "./lib/env-child.mjs";

export const RESULT_PREFIX = "PD_RESULT ";
export const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
export const SCRIPTS_DIR = join(dirname(fileURLToPath(import.meta.url)), "blender");

export function blenderArgs(script, scriptArgs = [], { blend = null } = {}) {
  const file = blend ? [blend] : [];
  return [
    "-b",
    ...file,
    "--factory-startup",
    "--python-exit-code",
    "1",
    "-P",
    script,
    "--",
    ...scriptArgs,
  ];
}

export function parseResult(stdout) {
  const lines = String(stdout ?? "")
    .split(/\r?\n/)
    .filter((l) => l.startsWith(RESULT_PREFIX));
  if (!lines.length) return null;
  try {
    return JSON.parse(lines.at(-1).slice(RESULT_PREFIX.length));
  } catch {
    return null;
  }
}

const tail = (s) =>
  String(s ?? "")
    .trim()
    .split(/\r?\n/)
    .slice(-5)
    .join(" | ");

const fileHash = (p) =>
  p && existsSync(p) ? createHash("sha256").update(readFileSync(p)).digest("hex") : null;

export const timeoutFor = (timeoutMs) =>
  Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS;

export function runBlender({
  bin,
  script,
  args = [],
  blend = null,
  spawn = spawnSync,
  timeoutMs = null,
}) {
  const timeout = timeoutFor(timeoutMs);
  const before = fileHash(blend);
  const r = spawn(bin, blenderArgs(script, args, { blend }), {
    encoding: "utf8",
    timeout,
    killSignal: "SIGKILL",
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (blend && before !== fileHash(blend))
    return {
      ok: false,
      reason: `the script changed the input .blend ${blend}: work on a copy and write to a new path`,
    };
  if (r.error?.code === "ETIMEDOUT")
    return {
      ok: false,
      reason: `blender timed out after ${Math.round(timeout / 1000)}s; only the Blender process this run started was stopped (pass a longer timeout for a heavy scene, e.g. --timeout-sec)`,
    };
  if (r.error) return { ok: false, reason: `blender did not run: ${r.error.message}` };
  const result = parseResult(r.stdout);
  if (r.status !== 0)
    return {
      ok: false,
      reason: `blender exited ${r.status}: ${tail(r.stderr) || tail(r.stdout)}`,
      result,
    };
  if (!result)
    return {
      ok: false,
      reason: "blender exited 0 but printed no PD_RESULT line: the script did not finish",
    };
  if (result.ok === false)
    return { ok: false, reason: result.error ?? "the script reported a failure", result };
  return { ok: true, result };
}

const OUTPUT_CAP = 4 * 1024 * 1024; // keep the tail: the PD_RESULT line is the last one
const KILL_GRACE_MS = 5000;

/** The outcome of a finished child, judged exactly as runBlender judges it. */
function judge(code, stdout, stderr) {
  const result = parseResult(stdout);
  if (code !== 0)
    return { ok: false, reason: `blender exited ${code}: ${tail(stderr) || tail(stdout)}`, result };
  if (!result)
    return {
      ok: false,
      reason: "blender exited 0 but printed no PD_RESULT line: the script did not finish",
    };
  if (result.ok === false)
    return { ok: false, reason: result.error ?? "the script reported a failure", result };
  return { ok: true, result };
}

// The cancellable form for long jobs (Character Studio): same argv and PD_RESULT contract as
// runBlender. An abort or a timeout kills ONLY the child this run spawned (SIGKILL; on Windows,
// TerminateProcess) and resolves once it has closed. Never rejects.
export function runBlenderAsync({
  bin,
  script,
  args = [],
  blend = null,
  signal,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  spawn = spawnChild,
}) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve({ ok: false, reason: "cancelled" });
    const timeout = timeoutFor(timeoutMs);
    const before = fileHash(blend);
    let child;
    try {
      child = spawn(bin, blenderArgs(script, args, { blend }), {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (e) {
      return resolve({ ok: false, reason: `blender did not run: ${e.message}` });
    }
    let stdout = "";
    let stderr = "";
    let stopped = null;
    let done = false;
    let grace = null;
    const keep = (s, d) => {
      const next = s + d;
      return next.length > OUTPUT_CAP ? next.slice(-OUTPUT_CAP) : next;
    };
    child.stdout?.setEncoding?.("utf8");
    child.stderr?.setEncoding?.("utf8");
    child.stdout?.on("data", (d) => {
      stdout = keep(stdout, d);
    });
    child.stderr?.on("data", (d) => {
      stderr = keep(stderr, d);
    });
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(grace);
      signal?.removeEventListener("abort", onAbort);
      resolve(r);
    };
    const stoppedResult = () =>
      stopped === "cancelled"
        ? { ok: false, reason: "cancelled" }
        : {
            ok: false,
            reason: `blender timed out after ${Math.round(timeout / 1000)}s; only the Blender process this run started was stopped`,
          };
    const stop = (why) => {
      if (stopped || done) return;
      stopped = why;
      try {
        child.kill("SIGKILL");
      } catch {}
      // A child that never reports close still releases the caller.
      grace = setTimeout(() => finish(stoppedResult()), KILL_GRACE_MS);
      grace.unref?.();
    };
    const onAbort = () => stop("cancelled");
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => stop("timeout"), timeout);
    timer.unref?.();
    child.on("error", (e) => finish({ ok: false, reason: `blender did not run: ${e.message}` }));
    child.on("close", (code) => {
      if (stopped) return finish(stoppedResult());
      if (blend && before !== fileHash(blend))
        return finish({
          ok: false,
          reason: `the script changed the input .blend ${blend}: work on a copy and write to a new path`,
        });
      finish(judge(code, stdout, stderr));
    });
  });
}
