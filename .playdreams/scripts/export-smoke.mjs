import "./lib/help-gate.mjs";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { androidSpawnOpts, resolveSdk } from "./android-toolchain.mjs";
import { resolveGameRoot } from "./game-dir.mjs";
import { templateAdvice } from "./lib/android-template-version.mjs";
import { EXPORT_SMOKE } from "./lib/build-verify-store.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { resolveGodotBin } from "./lib/godot-bin.mjs";
import { godotExport } from "./lib/godot-export-run.mjs";
import { godotSecrets } from "./lib/godot-secrets.mjs";
import { withPipelineEvent } from "./lib/pipeline-event.mjs";
import { spawnSmokeChild } from "./lib/smoke-child.mjs";
import { savedRows, smokeRows } from "./lib/smoke-target.mjs";
import { timeLimits } from "./lib/time-limits.mjs";
import { windowsDebugSmoke } from "./lib/windows-build.mjs";
import { resolveWindowsPreset, windowsTemplate } from "./lib/windows-preset.mjs";
import { readJsonSafe, SCOPE_STATE } from "./paths.mjs";
import { buildableTargets, detectCapabilities } from "./preflight.mjs";
import { writeJsonAtomic } from "./sprite-studio-fs.mjs";
import { exportLeakCheck } from "./teardown-leak-guard.mjs";
import { report, unverifiable, verdict } from "./verdict.mjs";

// Builds only the platforms the project DECLARED (scope-state.targets) that this computer can BUILD,
// and skips the rest with a logged reason.
// Windows also gets an emptied folder, a check of the files written and a short start
// (lib/windows-build.mjs). Every build here is a debug build; players get export-windows.mjs --release.

const PRESET_OF = { web: "Web", android: "Android", ios: "iOS" };
const OUT_OF = {
  web: ".export/web/index.html",
  android: ".export/android/dbg.apk",
  ios: ".export/ios/dbg.ipa",
};

// Lines that mean the export itself failed (vs harmless logging). Without an icon Godot uses its own.
const NO_ICON = /No project icon specified/;
const EXPORT_ERR_RE =
  /(^ERROR:(?! No project icon specified)|No export template|Can't load export template|export templates? (not|missing)|Could not open template)/i;
export function scanExportErrors(output) {
  return String(output)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && EXPORT_ERR_RE.test(l));
}

export function exportArgs(projectDir, preset, outPath, release = false) {
  const mode = release ? "--export-release" : "--export-debug";
  return ["--headless", "--path", projectDir, mode, preset, outPath];
}

export function exportVerdict({ exitCode, output, artifactExists }) {
  const errors = scanExportErrors(output);
  return {
    ok: exitCode === 0 && errors.length === 0 && !!artifactExists,
    exitCode,
    errorCount: errors.length,
    errors,
    artifactExists: !!artifactExists,
  };
}

// declared ∩ buildable → build; declared-not-buildable → not-buildable-here;
// buildable-not-declared → not-declared.
export function planTargets({ declared = [], buildable = [] }) {
  const all = [...new Set([...declared, ...buildable])];
  return all.map((target) => {
    const d = declared.includes(target),
      b = buildable.includes(target);
    if (d && b) return { target, build: true };
    if (d && !b) return { target, build: false, reason: "not-buildable-here" };
    return { target, build: false, reason: "not-declared" };
  });
}

// Count confirmed artifacts by declared target. Missing rows and explicit skips both
// leave coverage incomplete. Preserve actual failures separately for release policy.
export function exportSmokeVerdict({ declared, results = [] }) {
  if (!declared?.length)
    return unverifiable(
      "this project declares no export targets in scope-state (set them at /new-game) — the export gate built nothing and asserted nothing",
      { of: 0, unit: "declared target(s) built" },
    );
  const attempted = results.filter((r) => r.build !== false && !r.skipped);
  const failed = declared.filter((t) => attempted.some((r) => r.target === t && r.ok === false));
  const skipped = declared.filter(
    (t) => !failed.includes(t) && !attempted.some((r) => r.target === t && r.ok === true),
  );
  const counts = {
    checked: declared.length - failed.length - skipped.length,
    of: declared.length,
    unit: "declared target(s) built",
  };
  const detail = [
    failed.length && `failed: ${failed.join(", ")}`,
    skipped.length && `skipped here: ${skipped.join(", ")}`,
  ]
    .filter(Boolean)
    .join(" — ");
  if (skipped.length) {
    const reasons = skipped.map((t) => {
      const why = results.find((r) => r.target === t)?.reason;
      return `${t}: ${why || "no build result"}`;
    });
    const v = unverifiable(`incomplete export (${reasons.join(", ")})`, { ...counts, detail });
    return failed.length ? Object.freeze({ ...v, failed: Object.freeze(failed) }) : v;
  }
  return verdict({ ...counts, status: failed.length ? "fail" : "pass", detail });
}

/**
 * One export with Godot. `ok` is null when the run says nothing about the game: it was not finished, or
 * Godot could not start. Every result that is not ok has a `reason`.
 */
export async function runExport({
  godotBin,
  projectDir,
  preset,
  outPath,
  release = false,
  spawnOpts,
  limits,
  spawnFn = spawnSmokeChild,
  existsFn = existsSync,
  mkdirFn = mkdirSync,
  say = (line) => console.error(`[export] ${line}`),
}) {
  // Godot's --export-debug requires the output folder to already exist — it
  // won't create it and fails with "Target folder does not exist" otherwise.
  const outAbs = path.isAbsolute(outPath) ? outPath : path.join(projectDir, outPath);
  try {
    mkdirFn(path.dirname(outAbs), { recursive: true });
  } catch {
    /* best effort */
  }
  const args = exportArgs(projectDir, preset, outPath, release);
  const start = () => spawnFn(godotBin, args, spawnOpts);
  const what = `the ${preset} build`;
  const r = await godotExport({ start, out: outAbs, what, limits, say });
  const { output } = r;
  if (r.unfinished)
    return { status: "timeout", unfinished: true, ok: null, output, reason: r.reason };
  if (r.error) {
    const stderr = String(r.error);
    const reason = `Godot could not be started (${stderr})`;
    return { status: "godot_missing", ok: null, stderr, output, reason };
  }
  const v = exportVerdict({ exitCode: r.code ?? 1, output, artifactExists: existsFn(outAbs) });
  if (r.note) say(r.note);
  const templatesMissing = v.errors.some((l) => /export template|template/i.test(l));
  const ended = r.signal
    ? `Godot was ended by ${r.signal}`
    : `Godot ended with exit code ${r.code}`;
  const reason =
    v.errors[0] ?? r.note ?? (v.exitCode ? ended : "Godot reported success but wrote no app");
  return {
    status: templatesMissing && !v.ok ? "templates_missing" : "ran",
    output,
    ...v,
    ...(r.note ? { note: r.note } : {}),
    ...(v.ok ? {} : { reason }),
  };
}

/**
 * Can this computer make the project's Windows debug build? { ok, preset } or { ok: false, reason }.
 * `setup` marks a mistake in the project (no usable preset): a failure, not a skip.
 */
export function windowsReadiness({ projectDir, caps, godotBin }) {
  if (!godotBin) return { ok: false, reason: "not-buildable-here: Godot was not found" };
  const file = path.join(projectDir, "export_presets.cfg");
  const r = resolveWindowsPreset(existsSync(file) ? readFileSync(file, "utf8") : "");
  if (!r.ok) return { ok: false, setup: true, reason: r.reason };
  const t = windowsTemplate({
    mode: "debug",
    preset: r.preset,
    templatesDir: caps.exportTemplatesDir,
    version: caps.godotVersion,
    projectDir,
  });
  return t.ok
    ? { ok: true, preset: r.preset }
    : { ok: false, reason: `not-buildable-here: ${t.reason}` };
}

async function smokeWindows({ godotBin, projectDir, win, root, limits }) {
  if (win.setup) return { ok: false, status: "no_preset", reason: win.reason };
  const { preset } = win;
  const startOpts = { root };
  const exportFn = (o) => runExport({ ...o, limits });
  return windowsDebugSmoke({ godotBin, projectDir, preset, exportFn, startOpts });
}

// CLI: node export-smoke.mjs [harnessRoot]  — reads the project's declared targets
// + this box's capabilities, builds the intersection, prints a JSON summary.
// The harness ROOT holds .env + scope-state; the GAME (config.gameDir, default
// "." == root) is what Godot exports. Keep them distinct — a game under Game/
// must not send scope-state lookups into Game/.playdreams/.
async function main() {
  const harnessRoot = path.resolve(process.argv[2] || ".");
  loadEnvOrExit(harnessRoot);
  const projectDir = resolveGameRoot(harnessRoot);
  const leak = exportLeakCheck(harnessRoot); // a smoke build is a test build: warn, never block
  if (leak) console.error(`[export-smoke] WARNING: ${leak.message}`);
  const godotBin = resolveGodotBin();
  const stateRaw = (() => {
    try {
      return JSON.parse(readFileSync(path.join(harnessRoot, SCOPE_STATE), "utf8"));
    } catch {
      return null;
    }
  })();
  const declared = stateRaw && "targets" in stateRaw ? stateRaw.targets : null;
  const caps = detectCapabilities({ projectDir, env: { ...process.env, GODOT_BIN: godotBin } });
  // Windows depends on the project's own preset, so it is looked at only when the project declares it.
  const win = declared?.includes("windows")
    ? windowsReadiness({ projectDir, caps, godotBin })
    : null;
  const buildable = (godotBin ? buildableTargets(caps) : []).filter((t) => t !== "windows");
  if (win?.ok || win?.setup) buildable.push("windows");
  const save = (v, results = []) => {
    const file = path.join(harnessRoot, EXPORT_SMOKE);
    const before = savedRows(readJsonSafe(file), declared ?? []);
    const targets = smokeRows(declared ?? [], results, { before });
    writeJsonAtomic(file, { declared, verdict: v, targets }, path.dirname(file));
  };
  if (declared === null) {
    const v = exportSmokeVerdict({ declared });
    save(v);
    console.log(JSON.stringify({ ok: false, status: "unverifiable", declared: null, buildable }));
    process.exit(report("export-smoke", v));
  }
  const plan = planTargets({ declared, buildable });
  const limits = timeLimits(harnessRoot);
  const results = [];
  for (const p of plan) {
    if (!p.build) {
      results.push({
        ...p,
        ...(p.target === "windows" ? { reason: win.reason } : {}),
        skipped: true,
      });
      continue;
    }
    // A test build is a build too: a password or key inside waits for the user, for this platform only.
    const secrets = godotSecrets({
      root: harnessRoot,
      project: projectDir,
      preset: p.target === "windows" ? win.preset?.name : PRESET_OF[p.target],
      platform: p.target,
      tag: "export-smoke",
      exit: () => {},
    });
    if (!secrets.before()) {
      const reason = "stopped: a password or key would be inside";
      results.push({ ...p, build: false, skipped: true, reason });
      continue;
    }
    if (p.target === "windows") {
      const row = await smokeWindows({ godotBin, projectDir, win, root: harnessRoot, limits });
      results.push({ target: p.target, ...row });
      console.error(
        `[export-smoke] windows${row.label ? ` (${row.label})` : ""}: ${row.reason ?? "built and started"}`,
      );
      continue;
    }
    if (p.target === "android") {
      const about = { project: projectDir, preset: PRESET_OF.android, godot: godotBin };
      const { warnings, notes } = templateAdvice({ ...about, sdk: resolveSdk(process.env) });
      for (const text of warnings) console.error(`[export-smoke] WARNING: ${text}`);
      for (const text of notes) console.error(`[export-smoke] ${text}`);
    }
    const r = await runExport({
      godotBin,
      projectDir,
      preset: PRESET_OF[p.target],
      outPath: OUT_OF[p.target],
      limits,
      spawnOpts: p.target === "android" ? androidSpawnOpts() : {},
    });
    if (NO_ICON.test(r.output)) console.error("[export-smoke] WARNING: the game has no icon yet");
    const made = path.resolve(projectDir, OUT_OF[p.target]);
    if (r.ok && !secrets.after(p.target === "web" ? path.dirname(made) : made)) {
      r.ok = null; // the build works; the password or key inside is the user's to decide
      r.reason = "stopped: a password or key is inside";
    }
    if (!r.ok) console.error(`[export-smoke] ${p.target}: ${r.reason}`);
    results.push({ target: p.target, ...r });
  }
  const v = exportSmokeVerdict({ declared, results });
  save(v, results);
  console.log(
    JSON.stringify({ ok: v.status === "pass", verdict: v, declared, buildable, results }, null, 2),
  );
  process.exit(report("export-smoke", v));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  withPipelineEvent("export-smoke", main, { untilExit: true });
