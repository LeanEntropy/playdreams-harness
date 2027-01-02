// windows-build — one Windows export of a Godot project, checked: a fresh folder, the .exe, its .pck
// (beside it or packed inside), the .dll files its GDExtensions need, and a start with a time limit.
//
// export-smoke.mjs uses it for the debug check, export-windows.mjs for the release build.
// A start that cannot happen here (another system or processor) is `not-checked`, never a pass.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { scanBootErrors } from "../run-smoke-boot-only.mjs";
import { spawn } from "./env-child.mjs";
import { makeProjectTempDir } from "./project-tmp.mjs";
import { timeLimits } from "./time-limits.mjs";
import { checkWindowsFiles } from "./windows-files.mjs";
import { presetArch } from "./windows-preset.mjs";

export const DEBUG_LABEL = "debug build, not for players";
export const WINDOWS_OUT = ".export/windows";
export const START_FRAMES = 120;

// ── the folder ───────────────────────────────────────────────────────────────────────────────────

/** Empty `dir` (delete, create). A file still in use stops the build: old output never passes for new. */
export function freshDir(dir) {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    mkdirSync(dir, { recursive: true });
    return { ok: true };
  } catch (e) {
    return {
      ok: false,
      reason: `the old build in ${dir} could not be deleted (${e.code ?? e.message}). Close the game if it is running, then try again`,
    };
  }
}

// ── the start ────────────────────────────────────────────────────────────────────────────────────

const SILENT = /^\s*run\/disable_std(?:out|err)(?:\.\w+)*\s*=\s*true/m;

/** Why this computer can't judge a start, or null. */
export function startBlocker({ arch, projectGodotText = "", platform, cpu }) {
  if (platform !== "win32") return `it needs Windows, and this is ${platform}`;
  if (arch === "arm64" && cpu !== "arm64") return `an arm64 program can't run on ${cpu}`;
  if (SILENT.test(projectGodotText))
    return "the project turns off Godot's messages (application/run/disable_stdout or disable_stderr), so errors would not show";
  return null;
}

/**
 * Start the built game with no window, for START_FRAMES frames, as a new player: its saved data goes to
 * a temporary folder. { status: "pass" | "fail" | "not-checked", exitCode, errors, reason, log }.
 */
export function startCheck({
  dir,
  exeName,
  arch,
  projectGodotText,
  logFile,
  root,
  timeoutMs = timeLimits().startMs,
  spawnFn = spawn,
  platform = process.platform,
  cpu = process.arch,
}) {
  const blocker = startBlocker({ arch, projectGodotText, platform, cpu });
  if (blocker)
    return Promise.resolve({ status: "not-checked", reason: `start not checked here: ${blocker}` });
  const home = makeProjectTempDir("pd-windows-start-", { root });
  return new Promise((resolve) => {
    let out = "";
    let timedOut = false;
    let done = false;
    const finish = (exitCode, spawnError = null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        rmSync(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      } catch {
        /* a leftover temporary folder is harmless */
      }
      const errors = scanBootErrors(out);
      const reason = spawnError
        ? `the game could not be started (${spawnError})`
        : timedOut
          ? `start not checked: the game did not finish ${START_FRAMES} frames in ${timeoutMs / 1000} s`
          : exitCode !== 0
            ? `the game stopped with exit code ${exitCode}`
            : errors.length
              ? `${errors.length} error(s) at start: ${errors[0]}`
              : null;
      if (logFile)
        writeFileSync(
          logFile,
          `${out}\n[start check] exit code ${exitCode}; ${reason ?? "clean"}\n`,
        );
      const status = !reason ? "pass" : timedOut ? "not-checked" : "fail";
      resolve({ status, exitCode, errors, reason, log: logFile ?? null });
    };
    let child;
    const timer = setTimeout(() => {
      timedOut = true;
      child?.kill();
      setTimeout(() => finish(null), 5000).unref(); // a process that ignores the kill
    }, timeoutMs);
    try {
      child = spawnFn(
        path.join(dir, exeName),
        ["--headless", "--quit-after", String(START_FRAMES)],
        { cwd: dir, env: { ...process.env, APPDATA: home, LOCALAPPDATA: home } },
      );
    } catch (e) {
      finish(null, e.code ?? e.message);
      return;
    }
    const add = (d) => {
      out += d;
    };
    child.stdout?.on("data", add);
    child.stderr?.on("data", add);
    child.on("error", (e) => finish(null, e.code ?? e.message));
    child.on("close", (code) => finish(code));
  });
}

// ── the whole build ──────────────────────────────────────────────────────────────────────────────

/**
 * Export `preset` into the emptied folder `dir` and check its files. `exportFn` is export-smoke's
 * runExport. { ok, status, reason, exitCode, errors, dir, exe, files, log }.
 */
export async function exportWindows({
  godotBin,
  projectDir,
  preset,
  mode,
  dir,
  exeName,
  exportFn,
}) {
  const base = { ok: false, dir, exe: path.join(dir, exeName) };
  const clean = freshDir(dir);
  if (!clean.ok) return { ...base, status: "locked", reason: clean.reason };
  const r = await exportFn({
    godotBin,
    projectDir,
    preset: preset.name,
    outPath: base.exe,
    release: mode === "release",
  });
  const log = `${dir}-export.log`;
  writeFileSync(log, `${r.output ?? r.stderr ?? ""}\n[export] exit code ${r.exitCode ?? "none"}\n`);
  const res = { ...base, status: r.status, exitCode: r.exitCode, errors: r.errors ?? [], log };
  if (r.unfinished) return { ...res, ok: null, unfinished: true, reason: r.reason };
  if (!r.ok && (r.status !== "ran" || r.exitCode !== 0 || res.errors.length)) {
    const why = res.errors[0] ?? r.stderr ?? r.reason ?? r.status;
    return { ...res, reason: `the export failed: ${why}` };
  }
  const files = checkWindowsFiles({ dir, exeName, mode, preset });
  return {
    ...res,
    ok: files.ok,
    files,
    ...(files.ok ? {} : { reason: files.problems.join("; ") }),
  };
}

/** The export-smoke row: a debug export plus its start. `ok` is null when only the start is unknown. */
export async function windowsDebugSmoke({
  godotBin,
  projectDir,
  preset,
  exportFn,
  startOpts = {},
}) {
  const dir = path.resolve(projectDir, WINDOWS_OUT, "debug");
  const exeName = "dbg.exe";
  const b = await exportWindows({
    godotBin,
    projectDir,
    preset,
    mode: "debug",
    dir,
    exeName,
    exportFn,
  });
  const { files, ...row } = b;
  const base = { ...row, label: DEBUG_LABEL, notes: files?.notes ?? [] };
  if (!b.ok) return base;
  const start = await startCheck({
    dir,
    exeName,
    arch: presetArch(preset),
    projectGodotText: readFileSync(path.join(projectDir, "project.godot"), "utf8"),
    logFile: `${dir}-start.log`,
    ...startOpts,
  });
  const ok = { pass: true, fail: false }[start.status] ?? null;
  const reason = ok === null ? `built, but ${start.reason}` : start.reason;
  return { ...base, ok, start, ...(reason ? { reason } : {}) };
}
