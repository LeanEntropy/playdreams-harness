// Is the Android build template in the project (android/build) the one of the Godot that builds?
// Godot writes the version it installed to android/.build_version and refuses to export with another.
// Only warns: the export runs as before.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { runGodotVersion } from "../engine-version.mjs";
import { parsePresets, stripQuotes } from "../lint-export-presets.mjs";

const VERSION = /^(\d+\.\d+(?:\.\d+)?\.(?:stable|beta\d*|rc\d*|dev\d*))(\.mono)?(?=\.|$)/;
const WANTED_TOOLS = "35.0.0"; // what Gradle takes when a module names none (Android plugin 8.13)

/** "4.8.stable.mono" from `godot --version` or from .build_version; null when it is neither. */
export function fullVersion(raw) {
  const m = VERSION.exec(String(raw ?? "").trim());
  return m ? m[1] + (m[2] ?? "") : null;
}

function read(file) {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

/** The named preset, when it builds with Gradle; `own`: from a folder or template of the project's own. */
function gradlePreset(project, name) {
  const { presets } = parsePresets(read(path.join(project, "export_presets.cfg")));
  const preset = [...presets.values()].find((p) => stripQuotes(p.name ?? "") === name);
  if (preset?.["gradle_build/use_gradle_build"] !== "true") return null;
  const value = (key) => stripQuotes(preset[`gradle_build/${key}`] ?? "").replace(/\/+$/, "");
  const dir = value("gradle_build_directory");
  return { own: value("android_source_template") !== "" || !["", "res://android"].includes(dir) };
}

/** `running`: the version of the Godot that builds. → missing | same | other | unknown */
export function templateState(project, running) {
  const android = path.join(project, "android");
  if (!existsSync(path.join(android, "build", "build.gradle"))) return { state: "missing" };
  const installed = fullVersion(read(path.join(android, ".build_version")));
  if (!installed || !running) return { state: "unknown", installed };
  return { state: installed === running ? "same" : "other", installed };
}

/**
 * What to say before an Android export: { warnings, notes }. `godot`: the program that exports; its own
 * answer counts, never its file name. `sdk`: the Android SDK folder.
 */
export function templateAdvice({ project, preset, godot, sdk, versionOf = runGodotVersion }) {
  const out = { warnings: [], notes: [] };
  const gradle = gradlePreset(project, preset);
  if (!gradle) return out;
  if (gradle.own) {
    out.notes.push(
      "this preset uses its own Android build folder or template: its Godot version was not checked",
    );
    return out;
  }
  const running = fullVersion(versionOf(godot));
  const { state, installed } = templateState(project, running);
  if (state === "other")
    out.warnings.push(
      `the Android build template in android/build is from Godot ${installed}, this build uses Godot ${running}, ` +
        "and Godot refuses to export with another version's template. Save your own changes in android/build, " +
        "then move that folder out of the project (Godot does not clear it), and in the Godot editor choose " +
        "Project > Install Android Build Template…",
    );
  if (state === "unknown")
    out.notes.push("the Godot version of the Android build template could not be checked");
  const lib = read(path.join(project, "android", "build", "dataLib", "build.gradle"));
  if (lib && !/buildToolsVersion/.test(lib) && sdk && !existsSync(toolsDir(sdk)))
    out.warnings.push(
      `Gradle will ask for Android Build Tools ${WANTED_TOOLS}, which are not installed. If the build stops there: ` +
        `sdkmanager "build-tools;${WANTED_TOOLS}"`,
    );
  return out;
}

const toolsDir = (sdk) => path.join(sdk, "build-tools", WANTED_TOOLS);
