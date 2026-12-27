// Build a Windows release of a Godot game: a checked .zip with its sha256, ready to hand to players.
//
//   node .playdreams/scripts/export-windows.mjs --add-preset                add a Windows export preset if there is none
//   node .playdreams/scripts/export-windows.mjs --release [--track <t>]     build, pack, start and check the game
//        [--preset <name>] [--project <dir>] [--no-verify-engine]
//
// Output: <project>/.export/windows/zip/<name>-<version>-windows-<arch>.zip and .sha256. What the checks
// find is a warning, and the .zip is kept. The debug check is export-smoke.mjs, not this script.
// --track is production by default; internal, closed or open only warn about placeholder art.
// Exit 0 = the .zip was made; read its warnings. 1 = it could not be made. 2 = Godot or its export
// template is missing. Signing, SmartScreen and Steam: _windows-export.md.
import "./lib/help-gate.mjs";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { engineVersionCompat, pickGodotBin, projectEngineVersion } from "./export-android.mjs";
import { resolveGameRoot } from "./game-dir.mjs";
import { classifyVersion, untestedNote } from "./lib/engine-version.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { resolveGodotBin } from "./lib/godot-bin.mjs";
import { chosenFrom } from "./lib/pick-preset.mjs";
import { withPipelineEvent } from "./lib/pipeline-event.mjs";
import { addWindowsPreset, resolveWindowsPreset, windowsTemplate } from "./lib/windows-preset.mjs";
import { hasProject, releaseWindows } from "./lib/windows-release.mjs";
import { repoRoot } from "./paths.mjs";
import { detectCapabilities } from "./preflight.mjs";
import { report, unverifiable, verdict } from "./verdict.mjs";

const TOOL = "export-windows";
const UNIT = "Windows release build(s)";
const VALUED = { "--project": "project", "--preset": "preset", "--track": "track" };
const FLAGS = {
  "--release": "release",
  "--add-preset": "addPreset",
  "--no-verify-engine": "noVerifyEngine",
};

export function parseArgs(argv) {
  const o = { track: "production" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (FLAGS[a]) o[FLAGS[a]] = true;
    else if (VALUED[a] && argv[i + 1] && !argv[i + 1].startsWith("--")) o[VALUED[a]] = argv[++i];
    else return { error: VALUED[a] ? `${a} needs a value` : `unknown argument "${a}"` };
  }
  if (!!o.release === !!o.addPreset) return { error: "pass one of --release or --add-preset" };
  return o;
}

const failed = (reason) => verdict({ status: "fail", checked: 0, of: 1, unit: UNIT, reason });

/** Write the preset into export_presets.cfg. Returns the line to print, or { error }. */
export function addPreset(project) {
  const file = path.join(project, "export_presets.cfg");
  const r = addWindowsPreset(existsSync(file) ? readFileSync(file, "utf8") : "");
  if (!r.ok) return { error: r.reason };
  if (!r.changed)
    return { line: `nothing to do: the project already has the Windows preset "${r.name}"` };
  writeFileSync(file, r.text);
  return {
    line: `added the preset "${r.name}" to ${file}${r.exclude ? ` (it leaves out what your first preset leaves out: ${r.exclude})` : ""}`,
  };
}

/** Godot and the project agree, the preset exists and its release template is installed; then build. */
export async function buildRelease(args, { root, project, env = process.env, log, ...deps }) {
  const text = readFileSync(path.join(project, "project.godot"), "utf8");
  const majorMinor = projectEngineVersion(text);
  const picked = pickGodotBin({ projectMajorMinor: majorMinor, env });
  const godotBin = picked.source === "PATH" ? resolveGodotBin({ env }) : picked.bin;
  if (!godotBin) return unverifiable("Godot was not found (set GODOT_BIN)", { of: 1, unit: UNIT });
  const caps = detectCapabilities({
    projectDir: project,
    env: { ...env, GODOT_BIN: godotBin },
    harnessRoot: root,
  });
  const binary = /^\d+\.\d+/.exec(caps.godotVersion ?? "")?.[0] ?? null;
  const compat = engineVersionCompat({
    projectMajorMinor: majorMinor,
    binMajorMinor: binary,
  });
  const mismatch = !compat.ok && !args.noVerifyEngine ? [compat.reason] : [];
  if (binary && classifyVersion("godot", binary, { root }) === "untested-forward")
    log(untestedNote("godot", binary, { root }));

  const file = path.join(project, "export_presets.cfg");
  const presets = existsSync(file) ? readFileSync(file, "utf8") : "";
  const r = resolveWindowsPreset(presets, args.preset, { release: true });
  if (!r.ok) return failed(r.reason);
  const templateFor = (mode) =>
    windowsTemplate({
      mode,
      preset: r.preset,
      templatesDir: caps.exportTemplatesDir,
      version: caps.godotVersion,
      projectDir: project,
    });
  const template = templateFor("release");
  if (!template.ok) return unverifiable(template.reason, { of: 1, unit: UNIT });
  log(
    `Godot ${caps.godotVersion ?? "?"}, preset "${r.preset.name}"${chosenFrom(r.among)}, template ${template.path}`,
  );

  const b = await releaseWindows({
    godotBin,
    project,
    root,
    preset: r.preset,
    track: args.track,
    log,
    debugTemplate: templateFor("debug"),
    ...deps,
  });
  const findings = [...b.findings, ...mismatch];
  for (const text of findings) log(`WARNING: ${text}`);
  if (b.status === "fail") return failed(b.reason);
  if (b.status === "unverifiable") return unverifiable(b.reason, { of: 1, unit: UNIT });
  log(`${b.zip}\nsha256 ${b.sha256}`);
  log("not signed: Windows may warn players the first time they start it (_windows-export.md)");
  const n = findings.length;
  const detail = n
    ? `the .zip was made, with ${n} warning(s) above`
    : "started and stopped cleanly from the unpacked .zip";
  return verdict({ status: "pass", checked: 1, of: 1, unit: UNIT, detail });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const log = (m) => console.log(`[${TOOL}] ${m}`);
  if (args.error) {
    console.error(`[${TOOL}] ${args.error}. See --help`);
    process.exit(1);
  }
  const root = repoRoot(import.meta.url);
  loadEnvOrExit(root);
  const project = path.resolve(args.project ?? resolveGameRoot(root));
  if (!hasProject(project)) {
    console.error(`[${TOOL}] no project.godot in ${project}`);
    process.exit(1);
  }
  if (args.addPreset) {
    const r = addPreset(project);
    if (r.error) console.error(`[${TOOL}] ${r.error}`);
    else log(r.line);
    process.exit(r.error ? 1 : 0);
  }
  process.exit(report(TOOL, await buildRelease(args, { root, project, log })));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  withPipelineEvent(TOOL, main, { untilExit: true });
