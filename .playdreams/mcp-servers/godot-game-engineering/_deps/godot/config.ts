/**
 * Godot Configuration Module
 * Handles Godot engine settings, export templates, and build configuration.
 * Platform-aware for Windows (local dev) and Linux (production).
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import type { GodotConfig, ValidationResult } from "./types";

// No default Godot version (owner's rule, 2026-12-20): this server uses the builds that are
// installed. GODOT_BIN / GODOT_EDITOR_PATH win; else the newest Godot_v*-stable build in tools/godot/,
// preferring the minor the project declares in project.godot (config/features). Godot spells one
// release two ways and they are not interchangeable: the binary name has a HYPHEN before "stable"
// (Godot_v4.8-stable_win64.exe) and the export-templates dir a DOT (export_templates/4.8.stable/).
// parseGodotBuildName reads both into the dot spelling, the one Godot matches templates against.

const NO_EXECUTABLE_ERROR =
  "No Godot executable found (GODOT_BIN unset, no Godot_v*-stable build in tools/godot/). " +
  "Install the latest Godot release and set GODOT_BIN in .env, or put the build in tools/godot/.";
const NO_TEMPLATES_ERROR =
  "No Godot export templates found. Install the templates matching your Godot build " +
  "(Editor > Manage Export Templates); the folder name must equal the build exactly, for example " +
  "export_templates/<x.y.z>.stable/.";

// Build timeout in milliseconds (5 minutes)
const DEFAULT_BUILD_TIMEOUT = 5 * 60 * 1000;

/**
 * Platform detection
 */
export function isWindows(): boolean {
  return process.platform === "win32";
}

export function isLinux(): boolean {
  return process.platform === "linux";
}

export interface GodotBuild {
  full: string;
  majorMinor: string;
  nums: number[];
  console: boolean;
}

const BIN_RE = /^Godot_v(\d+)\.(\d+)(?:\.(\d+))?-stable(?:_.*)?$/;
const TEMPLATES_RE = /^(\d+)\.(\d+)(?:\.(\d+))?\.stable$/;

/**
 * Parse a Godot binary name (Godot_v4.8-stable_win64_console.exe) or an export-templates dir name
 * (4.7.2.stable) into its release. Unversioned and pre-release names are null.
 */
export function parseGodotBuildName(name: string): GodotBuild | null {
  const bin = BIN_RE.exec(name);
  const m = bin ?? TEMPLATES_RE.exec(name);
  if (!m) return null;
  const [major, minor, patch] = [m[1], m[2], m[3]];
  return {
    full: `${major}.${minor}${patch === undefined ? "" : `.${patch}`}.stable`,
    majorMinor: `${major}.${minor}`,
    nums: [Number(major), Number(minor), patch === undefined ? 0 : Number(patch)],
    console: bin !== null && /_console(\.exe)?$/i.test(name),
  };
}

function compareNums(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * Pick one build among names: those of the preferred minor when any, else all; the newest wins, and
 * at an equal version a non-console build beats a console one. Nothing parseable is null.
 */
export function pickGodotBuild(names: string[], preferMinor: string | null): string | null {
  const parsed = names
    .map((name) => ({ name, build: parseGodotBuildName(name) }))
    .filter((e): e is { name: string; build: GodotBuild } => e.build !== null);
  if (parsed.length === 0) return null;
  const preferred = parsed.filter((e) => e.build.majorMinor === preferMinor);
  const pool = preferred.length > 0 ? preferred : parsed;
  let best = pool[0];
  for (const e of pool.slice(1)) {
    const d = compareNums(e.build.nums, best.build.nums);
    if (d > 0 || (d === 0 && best.build.console && !e.build.console)) best = e;
  }
  return best.name;
}

/**
 * The release a `godot --version` line names ("4.7.1.stable.official.abc" → 4.7.1.stable), in the
 * templates-dir spelling. A pre-release or unparseable line is null.
 */
export function godotBuildFromVersionOutput(output: string): GodotBuild | null {
  const m = /^(\d+\.\d+(?:\.\d+)?\.stable)(?:\.|\s|$)/.exec(String(output ?? "").trim());
  return m ? parseGodotBuildName(m[1]) : null;
}

export type VersionRunner = (exe: string) => string;
// One probe per executable per process (the status report and a build each ask).
const probed = new Map<string, string>();
const runVersion: VersionRunner = (exe) => {
  if (!probed.has(exe))
    probed.set(
      exe,
      execFileSync(exe, ["--version"], {
        encoding: "utf8",
        timeout: 15000,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      }),
    );
  return probed.get(exe) as string;
};

/**
 * The executable's FULL release: its Godot_v*-stable file name, else what `<exe> --version` prints.
 * Unknown (an unversioned name that does not run or prints no stable version) is null.
 */
export function godotExecutableBuild(exe: string, run: VersionRunner = runVersion): GodotBuild | null {
  const named = parseGodotBuildName(path.basename(exe));
  if (named) return named;
  try {
    return godotBuildFromVersionOutput(run(exe));
  } catch {
    return null;
  }
}

/**
 * Pick the export-templates dir among names. When the executable's full release is known, only the
 * dir of exactly that release qualifies (Godot refuses any other); else the project's minor, newest.
 */
export function pickExportTemplates(
  names: string[],
  exeBuild: GodotBuild | null,
  projectMinor: string | null,
): string | null {
  if (exeBuild) return names.find((n) => parseGodotBuildName(n)?.full === exeBuild.full) ?? null;
  return pickGodotBuild(names, projectMinor);
}

/** The x.y token of config/features in rootDir/project.godot, or null. */
export function projectGodotMinor(rootDir: string): string | null {
  let text: string;
  try {
    text = readFileSync(path.join(rootDir, "project.godot"), "utf8");
  } catch {
    return null;
  }
  const features = /^\s*config\/features\s*=\s*PackedStringArray\(([^)]*)\)/m.exec(text);
  if (!features) return null;
  const token = /"(\d+\.\d+)"/.exec(features[1]);
  return token ? token[1] : null;
}

function listDir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/** A Godot_v*-stable entry of tools/godot/ that runs on this platform (no archives). */
function isRunnableBuildName(name: string): boolean {
  if (!/^Godot_v.*-stable/.test(name) || /\.(zip|tpz)$/i.test(name)) return false;
  return isWindows() ? /\.exe$/i.test(name) : !/\.exe$/i.test(name);
}

/**
 * Find the Godot executable: GODOT_BIN / GODOT_EDITOR_PATH when the file exists, else the best
 * Godot_v*-stable build in tools/godot/ (the project's minor first, newest wins), else
 * tools/godot/godot(.exe). Nothing found is null: no default version is assumed.
 */
export function findGodotExecutable(): string | null {
  const rootDir = process.cwd();

  for (const key of ["GODOT_BIN", "GODOT_EDITOR_PATH"]) {
    const configured = process.env[key];
    if (configured && existsSync(configured)) {
      console.error(`[GODOT] Found executable from ${key}: ${configured}`);
      return configured;
    }
  }

  const toolsDir = path.join(rootDir, "tools", "godot");
  const builds = listDir(toolsDir).filter(
    (name) => isRunnableBuildName(name) && isFile(path.join(toolsDir, name)),
  );
  const picked = pickGodotBuild(builds, projectGodotMinor(rootDir));
  if (picked) {
    const execPath = path.join(toolsDir, picked);
    console.error(`[GODOT] Found executable at: ${execPath}`);
    return execPath;
  }

  for (const name of isWindows() ? ["godot.exe", "godot"] : ["godot"]) {
    const execPath = path.join(toolsDir, name);
    if (existsSync(execPath)) {
      console.error(`[GODOT] Found executable at: ${execPath}`);
      return execPath;
    }
  }

  console.warn("[GODOT] No Godot executable found");
  return null;
}

/**
 * The user's Godot export templates root:
 * Windows: %APPDATA%/Godot/export_templates; Linux/macOS: ~/.local/share/godot/export_templates
 */
function getUserExportTemplatesRoot(): string {
  if (isWindows()) {
    return path.join(process.env.APPDATA || "", "Godot", "export_templates");
  }
  return path.join(process.env.HOME || "", ".local", "share", "godot", "export_templates");
}

/**
 * Get the export templates path: among <cwd>/export_templates/* and the user templates dir, the dirs
 * holding a web template zip; the one of the executable's EXACT release when that is known (file
 * name or `--version`), else the project's minor and newest; a project-local dir beats a user dir of
 * the same name. None is null.
 */
export function getExportTemplatesPath(): string | null {
  const rootDir = process.cwd();
  const byName = new Map<string, string>();
  for (const root of [path.join(rootDir, "export_templates"), getUserExportTemplatesRoot()]) {
    for (const name of listDir(root)) {
      const dir = path.join(root, name);
      if (!byName.has(name) && hasWebTemplateZip(dir)) byName.set(name, dir);
    }
  }
  const exe = findGodotExecutable();
  const exeBuild = exe ? godotExecutableBuild(exe) : null;
  const picked = pickExportTemplates([...byName.keys()], exeBuild, projectGodotMinor(rootDir));
  if (!picked) {
    console.error(
      exeBuild
        ? `[GODOT] No export templates for ${exeBuild.full} (the executable's exact release)`
        : "[GODOT] No export templates found",
    );
    return null;
  }
  const chosen = byName.get(picked) as string;
  console.error(`[GODOT] Using export templates: ${chosen}`);
  return chosen;
}

/** A templates dir is usable when it holds at least one web template zip (debug or release). */
function hasWebTemplateZip(dir: string): boolean {
  return (
    existsSync(dir) &&
    (existsSync(path.join(dir, "web_release.zip")) ||
      existsSync(path.join(dir, "web_debug.zip")))
  );
}

/**
 * Validate that Godot executable exists and is runnable
 */
export function validateGodotExecutable(execPath: string | null): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (execPath === null) {
    errors.push(NO_EXECUTABLE_ERROR);
  } else if (!existsSync(execPath)) {
    errors.push(`Godot executable not found at: ${execPath}`);
    errors.push(NO_EXECUTABLE_ERROR);
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

/**
 * Validate that export templates are installed
 */
export function validateExportTemplates(
  templatesPath: string | null,
): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (templatesPath === null || !existsSync(templatesPath)) {
    if (templatesPath !== null) errors.push(`Export templates directory not found: ${templatesPath}`);
    errors.push(NO_TEMPLATES_ERROR);
    return { valid: false, errors, warnings };
  }

  // Check for required web export template files
  const webDebug = path.join(templatesPath, "web_debug.zip");
  const webRelease = path.join(templatesPath, "web_release.zip");

  if (!existsSync(webRelease)) {
    if (existsSync(webDebug)) {
      warnings.push(
        "Only debug web template found. Release template recommended for production.",
      );
    } else {
      errors.push(`Web export templates not found in: ${templatesPath}`);
      errors.push("Required: web_debug.zip or web_release.zip");
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

/**
 * Generate export_presets.cfg content for web export
 */
export function generateExportPresetContent(outputPath = "index.html"): string {
  return `[preset.0]

name="Web"
platform="Web"
runnable=true
dedicated_server=false
custom_features=""
export_filter="all_resources"
include_filter=""
exclude_filter=""
export_path="${outputPath}"
encryption_include_filters=""
encryption_exclude_filters=""
encrypt_pck=false
encrypt_directory=false

[preset.0.options]

custom_template/debug=""
custom_template/release=""
variant/extensions_support=false
vram_texture_compression/for_desktop=true
vram_texture_compression/for_mobile=false
html/export_icon=true
html/custom_html_shell=""
html/head_include=""
html/canvas_resize_policy=2
html/focus_canvas_on_start=true
html/experimental_virtual_keyboard=false
progressive_web_app/enabled=false
progressive_web_app/offline_page=""
progressive_web_app/display=1
progressive_web_app/orientation=0
progressive_web_app/icon_144x144=""
progressive_web_app/icon_180x180=""
progressive_web_app/icon_512x512=""
progressive_web_app/background_color=Color(0, 0, 0, 1)
`;
}

/**
 * Get full Godot configuration object
 */
export function getGodotConfig(): GodotConfig {
  const executable = findGodotExecutable();
  const exportTemplatesPath = getExportTemplatesPath();

  return {
    executable,
    version: executable ? (godotExecutableBuild(executable)?.full ?? null) : null,
    exportTemplatesPath,
    buildTimeout: DEFAULT_BUILD_TIMEOUT,
    exportFormat: "Web",
    exportFilename: "index.html",
  };
}

/**
 * Validate full Godot setup
 */
export function validateGodotSetup(): ValidationResult {
  const config = getGodotConfig();
  const allErrors: string[] = [];
  const allWarnings: string[] = [];

  // Validate executable
  const execValidation = validateGodotExecutable(config.executable);
  allErrors.push(...execValidation.errors);
  allWarnings.push(...execValidation.warnings);

  // Validate export templates
  const templatesValidation = validateExportTemplates(
    config.exportTemplatesPath,
  );
  allErrors.push(...templatesValidation.errors);
  allWarnings.push(...templatesValidation.warnings);

  return {
    valid: allErrors.length === 0,
    errors: allErrors,
    warnings: allWarnings,
  };
}

/**
 * Report Godot configuration status (call once at startup)
 */
export function reportGodotStatus(): void {
  const config = getGodotConfig();
  const validation = validateGodotSetup();

  console.error("[GODOT] Configuration:");
  console.error(`  Platform: ${process.platform}`);
  console.error(`  Version: ${config.version ?? "not detected"}`);
  console.error(`  Executable: ${config.executable ?? "not found"}`);
  console.error(`  Export Templates: ${config.exportTemplatesPath ?? "not found"}`);
  console.error(`  Build Timeout: ${config.buildTimeout}ms`);

  if (validation.valid) {
    console.error("[GODOT] [V] Setup validated successfully");
  } else {
    console.error("[GODOT] [X] Setup validation failed:");
    for (const error of validation.errors) {
      console.error(`  [X] ${error}`);
    }
  }

  for (const warning of validation.warnings) {
    console.error(`  [!] ${warning}`);
  }
}

