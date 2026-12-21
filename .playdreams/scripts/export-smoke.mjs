import "./lib/help-gate.mjs";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { resolveGameRoot } from "./game-dir.mjs";
import { EXPORT_SMOKE } from "./lib/build-verify-store.mjs";
import { spawn } from "./lib/env-child.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { resolveGodotBin } from "./lib/godot-bin.mjs";
import { withPipelineEvent } from "./lib/pipeline-event.mjs";
import { SCOPE_STATE } from "./paths.mjs";
import { buildableTargets, detectCapabilities } from "./preflight.mjs";
import { writeJsonAtomic } from "./sprite-studio-fs.mjs";
import { exportLeakCheck } from "./teardown-leak-guard.mjs";
import { report, unverifiable, verdict } from "./verdict.mjs";

// Target-aware + capability-aware export gate: builds only the platforms the
// project DECLARED (scope-state.targets) that are also BUILDABLE on this box,
// and skips the rest with a logged reason. Pure fns (exportArgs/scanExportErrors/
// exportVerdict/planTargets) are unit-tested; runExport mirrors run-smoke.mjs.

const PRESET_OF = { web: "Web", android: "Android", ios: "iOS" };
const OUT_OF = {
  web: ".export/web/index.html",
  android: ".export/android/dbg.apk",
  ios: ".export/ios/dbg.ipa",
};

// Lines that mean the export itself failed (vs harmless logging).
const EXPORT_ERR_RE =
  /(^ERROR:|No export template|Can't load export template|export templates? (not|missing)|Could not open template)/i;
export function scanExportErrors(output) {
  return String(output)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && EXPORT_ERR_RE.test(l));
}

export function exportArgs(projectDir, preset, outPath) {
  return ["--headless", "--path", projectDir, "--export-debug", preset, outPath];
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
  ].filter(Boolean).join(" — ");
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

export function runExport({
  godotBin,
  projectDir,
  preset,
  outPath,
  timeoutMs = 180000,
  spawnFn = spawn,
  existsFn = existsSync,
  mkdirFn = mkdirSync,
}) {
  return new Promise((resolve) => {
    // Godot's --export-debug requires the output folder to already exist — it
    // won't create it and fails with "Target folder does not exist" otherwise.
    const outAbs = path.isAbsolute(outPath) ? outPath : path.join(projectDir, outPath);
    try {
      mkdirFn(path.dirname(outAbs), { recursive: true });
    } catch {
      /* best effort */
    }
    let child;
    try {
      child = spawnFn(godotBin, exportArgs(projectDir, preset, outPath));
    } catch (e) {
      resolve({ status: "godot_missing", ok: false, stderr: String(e) });
      return;
    }
    let out = "";
    let settled = false;
    const finish = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child.kill();
      } catch {
        /* gone */
      }
      resolve(r);
    };
    const timer = setTimeout(
      () => finish({ status: "timeout", ok: false, output: out }),
      timeoutMs,
    );
    child.on("error", (e) => finish({ status: "godot_missing", ok: false, stderr: String(e) }));
    child.stdout?.on("data", (d) => {
      out += d.toString();
    });
    child.stderr?.on("data", (d) => {
      out += d.toString();
    });
    child.on("close", (code) => {
      const artifactExists = existsFn(outAbs);
      const v = exportVerdict({ exitCode: code ?? 1, output: out, artifactExists });
      const templatesMissing = v.errors.some((l) => /export template|template/i.test(l));
      finish({
        status: templatesMissing && !v.ok ? "templates_missing" : "ran",
        output: out,
        ...v,
      });
    });
  });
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
  const { readFileSync } = await import("node:fs");
  const stateRaw = (() => {
    try {
      return JSON.parse(readFileSync(path.join(harnessRoot, SCOPE_STATE), "utf8"));
    } catch {
      return null;
    }
  })();
  const declared = stateRaw && "targets" in stateRaw ? stateRaw.targets : null;
  const caps = detectCapabilities({ projectDir, env: { ...process.env, GODOT_BIN: godotBin } });
  const buildable = godotBin ? buildableTargets(caps) : [];
  const save = (v) => {
    const file = path.join(harnessRoot, EXPORT_SMOKE);
    writeJsonAtomic(file, { declared, verdict: v }, path.dirname(file));
  };
  if (declared === null) {
    const v = exportSmokeVerdict({ declared });
    save(v);
    console.log(JSON.stringify({ ok: false, status: "unverifiable", declared: null, buildable }));
    process.exit(report("export-smoke", v));
  }
  const plan = planTargets({ declared, buildable });
  const results = [];
  for (const p of plan) {
    if (!p.build) {
      results.push({ ...p, skipped: true });
      continue;
    }
    const r = await runExport({
      godotBin,
      projectDir,
      preset: PRESET_OF[p.target],
      outPath: OUT_OF[p.target],
    });
    results.push({ target: p.target, ...r });
  }
  const v = exportSmokeVerdict({ declared, results });
  save(v);
  console.log(
    JSON.stringify({ ok: v.status === "pass", verdict: v, declared, buildable, results }, null, 2),
  );
  process.exit(report("export-smoke", v));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  withPipelineEvent("export-smoke", main, { untilExit: true });
