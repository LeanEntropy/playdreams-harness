// Path autofill for the Keys page (Keys plan 3.6): the tool paths a project can use, found on this
// machine by CODE and offered for the owner to confirm. detectPaths reuses the harness's existing
// finders (Blender, ffmpeg, Android SDK / JDK / keystore, export templates, bundletool's cache,
// PATH lookups without a spawn) and adds the Godot and Unity Hub finders nothing had before.
// File checks only: no binary is run, nothing is fetched, nothing is written or cached, and the
// result goes to the page-key tab alone (never a tool, a log or .playdreams/var/). A key the owner
// already set for itself is never proposed back. Pure over injected { platform, env, fs, home }.
import { jdkCandidates, keystoreCandidates, sdkCandidates } from "../android-toolchain.mjs";
import { candidatePaths as blenderPaths, MIN_VERSION } from "../blender-bin.mjs";
import { defaultCachedJarPath } from "../bundletool.mjs";
import { candidatePaths as ffmpegPaths } from "../jen-frames-ffmpeg.mjs";
import { exportTemplatesDir, selfContainedTemplatesDir } from "../preflight.mjs";
import { context, existing, godotCandidates, unityCandidates } from "./env-path-detect-editors.mjs";

export { godotCandidates, unityCandidates };

/** The path keys detection answers for; every other path key the owner types (no finder, no guess). */
export const DETECTABLE = Object.freeze([
  "GODOT_BIN",
  "GODOT_EDITOR_PATH",
  "GODOT_EXPORT_TEMPLATES",
  "UNITY_EDITOR",
  "BLENDER_BIN",
  "FFMPEG_BIN",
  "ANDROID_SDK_ROOT",
  "ANDROID_HOME",
  "JAVA_HOME",
  "GODOT_ANDROID_KEYSTORE_DEBUG_PATH",
  "BUNDLETOOL_JAR",
  "PYTHON",
  "PYTHON_BIN",
  "GITLEAKS_BIN",
]);

const ffmpegSource = (p) =>
  /winget/i.test(p)
    ? "winget"
    : /chocolatey/i.test(p)
      ? "Chocolatey"
      : /scoop/i.test(p)
        ? "Scoop"
        : /homebrew/i.test(p)
          ? "Homebrew"
          : /^\/snap\//.test(p)
            ? "snap"
            : /^\/usr\//.test(p)
              ? "system install"
              : "manual install";
const blenderSource = (p) =>
  /Blender Foundation/i.test(p)
    ? "Blender Foundation install"
    : /steam/i.test(p)
      ? "Steam"
      : /^\/Applications\//.test(p)
        ? "/Applications"
        : "system install";

// One finder per key family; `c` is the context, `o` the caller's options.
function finders(c, o) {
  const bare = (name) => (c.platform === "win32" ? `${name}.exe` : name);
  const viaPath = (...cmds) =>
    cmds.map((cmd) => ({ path: c.onPath(cmd), source: "found in PATH" }));
  const withoutKey = (key) => {
    const { [key]: _drop, ...rest } = c.env;
    return rest;
  };
  const osSource = (keys) => keys.map((k) => ({ path: c.env[k], source: "OS environment" }));
  const godot = () => godotCandidates(o, o.pins?.godot ?? null);
  const sdk = () =>
    existing(c, [
      ...osSource(["ANDROID_SDK_ROOT", "ANDROID_HOME"]),
      ...sdkCandidates(c.env, c.home),
    ]);
  const python = () =>
    existing(c, viaPath(...(c.platform === "win32" ? ["python", "py"] : ["python3", "python"])));
  return {
    GODOT_BIN: godot,
    GODOT_EDITOR_PATH: godot,
    GODOT_EXPORT_TEMPLATES: () => {
      const bin = o.godotBin || null;
      const sc = selfContainedTemplatesDir(bin, c.exists);
      const env = withoutKey("GODOT_EXPORT_TEMPLATES");
      return existing(c, [
        { path: sc, source: "self-contained editor" },
        {
          path: exportTemplatesDir(
            { ...env, GODOT_BIN: "", GODOT_EDITOR_PATH: "" },
            c.platform,
            c.exists,
          ),
          source: "Godot default folder",
        },
      ]);
    },
    UNITY_EDITOR: () => unityCandidates(o, unityProjectVersion(c, o.gameRoot)),
    BLENDER_BIN: () =>
      existing(c, [
        ...viaPath(bare("blender")),
        ...blenderPaths(c.platform, withoutKey("BLENDER_BIN"), c.list)
          .filter((p) => /[\\/]/.test(p))
          .map((p) => ({ path: p, source: blenderSource(p) })),
      ]).map((f) => {
        const m = /Blender[ _-]?(\d+)\.(\d+)/i.exec(f.path);
        const ok = !m || Number(m[1]) * 100 + Number(m[2]) >= MIN_VERSION[0] * 100 + MIN_VERSION[1];
        return { ...f, ...(m ? { version: `${m[1]}.${m[2]}` } : {}), ok };
      }),
    FFMPEG_BIN: () =>
      existing(c, [
        ...viaPath(bare("ffmpeg")),
        ...ffmpegPaths(c.platform, withoutKey("FFMPEG_BIN"))
          .filter((p) => /[\\/]/.test(p))
          .map((p) => ({ path: p, source: ffmpegSource(p) })),
      ]),
    ANDROID_SDK_ROOT: sdk,
    ANDROID_HOME: sdk,
    JAVA_HOME: () =>
      existing(
        c,
        [...osSource(["JAVA_HOME"]), ...jdkCandidates(c.exists, c.list)].filter(
          (f) => f.path && c.exists(c.P.join(f.path, "bin")),
        ),
      ),
    GODOT_ANDROID_KEYSTORE_DEBUG_PATH: () => existing(c, keystoreCandidates(c.env, c.home)),
    // The cache only: resolveBundletool can download the jar, so it is never called here.
    BUNDLETOOL_JAR: () =>
      existing(c, [{ path: defaultCachedJarPath(o.root), source: "harness cache" }]),
    PYTHON: python,
    PYTHON_BIN: python,
    GITLEAKS_BIN: () => existing(c, viaPath("gitleaks")),
  };
}

// The project's Unity editor version (ProjectSettings/ProjectVersion.txt), or null.
function unityProjectVersion(c, gameRoot) {
  if (!gameRoot) return null;
  try {
    const t = String(
      c.fs.readFileSync(c.P.join(gameRoot, "ProjectSettings", "ProjectVersion.txt"), "utf8"),
    );
    return /^m_EditorVersion:\s*(\S+)/m.exec(t)?.[1] ?? null;
  } catch {
    return null;
  }
}

/**
 * detectPaths(keys, { platform, env, fs, home, root, gameRoot, pins: { godot }, godotBin }) ->
 * { [key]: [{ path, source, version?, ok, matches? }] } for every DETECTABLE key named, in
 * priority order. `env` is the OS environment (a source for the SDK and JDK, never for the key
 * itself); `root` is the harness root (bundletool's cache); `godotBin` is the caller's RESOLVED
 * Godot editor path (self-contained export templates sit beside it). Never runs, fetches or
 * writes anything.
 */
export function detectPaths(keys = DETECTABLE, o = {}) {
  const c = context(o);
  const all = finders(c, o);
  const out = {};
  for (const k of keys)
    if (DETECTABLE.includes(k))
      try {
        out[k] = all[k]();
      } catch {
        out[k] = [];
      }
  return out;
}
