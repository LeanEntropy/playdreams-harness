// Keys page path autofill (Keys plan 3.6, stage 6): detectPaths proposes every path-kind key's
// candidates with their source, from fixture file systems for Windows, macOS and Linux. Godot ranks
// the pinned version first, Unity the editor matching ProjectVersion.txt; a broken Hub settings
// file is ignored; an empty machine proposes nothing; nothing is spawned and nothing fetched.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DETECT_SOURCES } from "../playdreams-mcp/env-settings-setup.mjs";
import { DETECTABLE, detectPaths as detect } from "./env-path-detect.mjs";

// Every label a fixture run emits must be one an audit row may carry (never a path).
const emitted = new Set();
const detectPaths = (keys, o) => {
  const r = detect(keys, o);
  for (const list of Object.values(r)) for (const c of list) emitted.add(c.source);
  return r;
};

const norm = (p) => String(p).replaceAll("\\", "/").replace(/\/+$/, "");

// A file system from a list of file paths (parents become directories); contents optional.
function fakeFs(files, contents = {}) {
  const fileSet = new Set(files.map(norm));
  const dirs = new Set();
  for (const f of fileSet) {
    const parts = f.split("/");
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join("/"));
  }
  const body = Object.fromEntries(Object.entries(contents).map(([k, v]) => [norm(k), v]));
  const kids = (d) => {
    const n = `${norm(d)}/`;
    const out = new Set();
    for (const p of [...fileSet, ...dirs])
      if (p.startsWith(n) && p.length > n.length) out.add(p.slice(n.length).split("/")[0]);
    return [...out];
  };
  return {
    existsSync: (p) => fileSet.has(norm(p)) || dirs.has(norm(p)),
    statSync(p) {
      const n = norm(p);
      if (!fileSet.has(n) && !dirs.has(n))
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      return { isFile: () => fileSet.has(n), isDirectory: () => dirs.has(n) };
    },
    readdirSync(p) {
      if (!dirs.has(norm(p))) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      return kids(p);
    },
    readFileSync(p) {
      const n = norm(p);
      if (!(n in body)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      return body[n];
    },
  };
}

const spawnCalls = [];
const spawn = (...a) => spawnCalls.push(a);
const pick = (r, key) => (r[key] ?? []).map((c) => [norm(c.path), c.source, c.version ?? null]);

test("Windows: every finder, labelled, Godot by the pinned version, Unity by the project", () => {
  const files = [
    "C:/tools/godot.exe",
    "C:/tools/python.exe",
    "C:/Users/u/AppData/Local/Microsoft/WinGet/Packages/GodotEngine.GodotEngine_abc/Godot_v4.6.2-stable_win64.exe",
    "C:/Users/u/AppData/Local/Microsoft/WinGet/Packages/GodotEngine.GodotEngine_abc/Godot_v4.6.2-stable_win64_console.exe",
    "C:/Program Files (x86)/Steam/steamapps/common/Godot Engine/Godot_v4.7.1-stable_win64.exe",
    "C:/Program Files/Unity/Hub/Editor/2022.3.1f1/Editor/Unity.exe",
    "C:/Program Files/Unity/Hub/Editor/6000.0.30f1/Editor/Unity.exe",
    "D:/Unity/6000.1.0f1/Editor/Unity.exe",
    "C:/Users/u/AppData/Roaming/UnityHub/secondaryInstallPath.json",
    "C:/game/ProjectSettings/ProjectVersion.txt",
    "C:/Program Files/Blender Foundation/Blender 4.2/blender.exe",
    "C:/Users/u/AppData/Local/Microsoft/WinGet/Links/ffmpeg.exe",
    "C:/Users/u/AppData/Local/Android/Sdk/platform-tools/adb.exe",
    "C:/Program Files/Android/Android Studio/jbr/bin/java.exe",
    "C:/Users/u/AppData/Roaming/Godot/keystores/debug.keystore",
    "C:/Users/u/AppData/Roaming/Godot/export_templates/4.7.stable/web_release.zip",
    "C:/repo/.playdreams/tools/bundletool.jar",
  ];
  const fs = fakeFs(files, {
    "C:/Users/u/AppData/Roaming/UnityHub/secondaryInstallPath.json": JSON.stringify("D:\\Unity"),
    "C:/game/ProjectSettings/ProjectVersion.txt": "m_EditorVersion: 2022.3.1f1\n",
  });
  const env = {
    PATH: "C:\\tools;relative",
    PATHEXT: ".EXE;.CMD",
    LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local",
    APPDATA: "C:\\Users\\u\\AppData\\Roaming",
    USERPROFILE: "C:\\Users\\u",
    ProgramFiles: "C:\\Program Files",
    "ProgramFiles(x86)": "C:\\Program Files (x86)",
  };
  const r = detectPaths(DETECTABLE, {
    platform: "win32",
    env,
    fs,
    home: "C:\\Users\\u",
    root: "C:\\repo",
    gameRoot: "C:\\game",
    pins: { godot: "4.7" },
    spawn,
  });
  assert.deepEqual(pick(r, "GODOT_BIN"), [
    [
      "C:/Program Files (x86)/Steam/steamapps/common/Godot Engine/Godot_v4.7.1-stable_win64.exe",
      "Steam",
      "4.7.1.stable",
    ],
    [
      "C:/Users/u/AppData/Local/Microsoft/WinGet/Packages/GodotEngine.GodotEngine_abc/Godot_v4.6.2-stable_win64.exe",
      "winget",
      "4.6.2.stable",
    ],
    ["C:/tools/godot.exe", "found in PATH", null],
  ]);
  assert.deepEqual(pick(r, "GODOT_EDITOR_PATH"), pick(r, "GODOT_BIN"));
  const unity = r.UNITY_EDITOR;
  assert.deepEqual(
    unity.map((c) => [norm(c.path), c.source, Boolean(c.matches)]),
    [
      ["C:/Program Files/Unity/Hub/Editor/2022.3.1f1/Editor/Unity.exe", "Unity Hub default", true],
      ["D:/Unity/6000.1.0f1/Editor/Unity.exe", "Unity Hub custom folder", false],
      [
        "C:/Program Files/Unity/Hub/Editor/6000.0.30f1/Editor/Unity.exe",
        "Unity Hub default",
        false,
      ],
    ],
  );
  assert.deepEqual(pick(r, "BLENDER_BIN"), [
    [
      "C:/Program Files/Blender Foundation/Blender 4.2/blender.exe",
      "Blender Foundation install",
      "4.2",
    ],
  ]);
  assert.equal(r.BLENDER_BIN[0].ok, true, "4.2 meets MIN_VERSION");
  assert.deepEqual(pick(r, "FFMPEG_BIN"), [
    ["C:/Users/u/AppData/Local/Microsoft/WinGet/Links/ffmpeg.exe", "winget", null],
  ]);
  assert.deepEqual(pick(r, "ANDROID_SDK_ROOT"), [
    ["C:/Users/u/AppData/Local/Android/Sdk", "Android Studio default", null],
  ]);
  assert.deepEqual(pick(r, "ANDROID_HOME"), pick(r, "ANDROID_SDK_ROOT"));
  assert.deepEqual(pick(r, "JAVA_HOME"), [
    ["C:/Program Files/Android/Android Studio/jbr", "Android Studio JBR", null],
  ]);
  assert.deepEqual(pick(r, "GODOT_ANDROID_KEYSTORE_DEBUG_PATH"), [
    ["C:/Users/u/AppData/Roaming/Godot/keystores/debug.keystore", "Godot default keystore", null],
  ]);
  assert.deepEqual(pick(r, "GODOT_EXPORT_TEMPLATES"), [
    ["C:/Users/u/AppData/Roaming/Godot/export_templates", "Godot default folder", null],
  ]);
  assert.deepEqual(pick(r, "BUNDLETOOL_JAR"), [
    ["C:/repo/.playdreams/tools/bundletool.jar", "harness cache", null],
  ]);
  assert.deepEqual(pick(r, "PYTHON"), [["C:/tools/python.exe", "found in PATH", null]]);
  assert.deepEqual(pick(r, "GITLEAKS_BIN"), []);
  assert.equal(spawnCalls.length, 0, "detection never runs a binary");
});

test("macOS: app bundles, Homebrew, Hub default; a broken Hub settings file is ignored", () => {
  const fs = fakeFs(
    [
      "/Applications/Godot.app/Contents/MacOS/Godot",
      "/Applications/Godot_v4.6-stable.app/Contents/MacOS/Godot",
      "/Applications/Unity/Hub/Editor/6000.0.30f1/Unity.app/Contents/MacOS/Unity",
      "/Users/u/Library/Application Support/UnityHub/secondaryInstallPath.json",
      "/Applications/Blender.app/Contents/MacOS/Blender",
      "/opt/homebrew/bin/ffmpeg",
      "/Users/u/Library/Android/sdk/platform-tools/adb",
    ],
    { "/Users/u/Library/Application Support/UnityHub/secondaryInstallPath.json": "{not json" },
  );
  const r = detectPaths(DETECTABLE, {
    platform: "darwin",
    env: { PATH: "/usr/bin", HOME: "/Users/u" },
    fs,
    home: "/Users/u",
    root: "/repo",
    spawn,
  });
  assert.deepEqual(pick(r, "GODOT_BIN"), [
    ["/Applications/Godot_v4.6-stable.app/Contents/MacOS/Godot", "/Applications", "4.6.stable"],
    ["/Applications/Godot.app/Contents/MacOS/Godot", "/Applications", null],
  ]);
  assert.deepEqual(pick(r, "UNITY_EDITOR"), [
    [
      "/Applications/Unity/Hub/Editor/6000.0.30f1/Unity.app/Contents/MacOS/Unity",
      "Unity Hub default",
      "6000.0.30f1",
    ],
  ]);
  assert.deepEqual(
    pick(r, "BLENDER_BIN").map((c) => c[1]),
    ["/Applications"],
  );
  assert.deepEqual(pick(r, "FFMPEG_BIN"), [["/opt/homebrew/bin/ffmpeg", "Homebrew", null]]);
  assert.deepEqual(
    pick(r, "ANDROID_SDK_ROOT").map((c) => c[0]),
    ["/Users/u/Library/Android/sdk"],
  );
});

test("Linux: Flatpak, snap and ~/.local/bin Godot; the Hub's home folder; system ffmpeg", () => {
  const fs = fakeFs([
    "/var/lib/flatpak/exports/bin/org.godotengine.Godot",
    "/snap/bin/godot-4",
    "/home/u/.local/bin/Godot_v4.7-stable_linux.x86_64",
    "/home/u/Unity/Hub/Editor/2022.3.1f1/Editor/Unity",
    "/usr/bin/ffmpeg",
  ]);
  const r = detectPaths(DETECTABLE, {
    platform: "linux",
    env: { PATH: "/usr/bin:/bin", HOME: "/home/u" },
    fs,
    home: "/home/u",
    root: "/repo",
    pins: { godot: "4.7" },
    spawn,
  });
  assert.deepEqual(pick(r, "GODOT_BIN"), [
    ["/home/u/.local/bin/Godot_v4.7-stable_linux.x86_64", "~/.local/bin", "4.7.stable"],
    ["/var/lib/flatpak/exports/bin/org.godotengine.Godot", "Flatpak", null],
    ["/snap/bin/godot-4", "snap", null],
  ]);
  assert.deepEqual(
    pick(r, "UNITY_EDITOR").map((c) => c[1]),
    ["Unity Hub default"],
  );
  assert.deepEqual(pick(r, "FFMPEG_BIN"), [["/usr/bin/ffmpeg", "found in PATH", null]]);
});

test("an empty machine proposes nothing; only known path keys are answered; no fetch, no spawn", async () => {
  const fetched = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (...a) => fetched.push(a);
  try {
    for (const platform of ["win32", "darwin", "linux"]) {
      const r = detectPaths([...DETECTABLE, "OPENAI_API_KEY", "IOS_PROFILE_PATH"], {
        platform,
        env: {},
        fs: fakeFs([]),
        home: "/h",
        root: "/repo",
        spawn,
      });
      assert.deepEqual(Object.keys(r).sort(), [...DETECTABLE].sort(), "no finder, no guess");
      for (const k of DETECTABLE) assert.deepEqual(r[k], [], `${platform} ${k}`);
    }
  } finally {
    globalThis.fetch = real;
  }
  assert.equal(fetched.length, 0, "bundletool's jar is looked up in the cache only");
  assert.equal(spawnCalls.length, 0);
});

test("a value set in the env for the key itself is never proposed back; the OS env is a source", () => {
  const fs = fakeFs(["/opt/blender/blender", "/sdk/platform-tools/adb"]);
  const env = { BLENDER_BIN: "/opt/blender/blender", ANDROID_HOME: "/sdk", HOME: "/home/u" };
  const r = detectPaths(["BLENDER_BIN", "ANDROID_SDK_ROOT"], {
    platform: "linux",
    env,
    fs,
    home: "/home/u",
    root: "/repo",
    spawn,
  });
  assert.deepEqual(r.BLENDER_BIN, []);
  assert.deepEqual(pick(r, "ANDROID_SDK_ROOT"), [["/sdk", "OS environment", null]]);
});

test("every emitted source label is on the audit allowlist", () => {
  assert.ok(emitted.size >= 15, "the fixtures exercise the finders");
  for (const l of emitted) assert.ok(DETECT_SOURCES.includes(l), l);
});

test("detection never touches a UNC path: no cwd sentinel, UNC PATH entries and env dirs skipped", () => {
  const touched = [];
  const base = fakeFs(["C:/tools/godot.exe", "C:/tools/python.exe"]);
  const spy = {};
  for (const m of ["existsSync", "statSync", "readdirSync", "readFileSync", "realpathSync"])
    spy[m] = (p, ...rest) => {
      touched.push(String(p));
      if (m === "realpathSync") return p;
      return base[m](p, ...rest);
    };
  const env = {
    PATH: "\\\\evil\\share;C:\\tools;//evil2/share",
    PATHEXT: ".EXE",
    LOCALAPPDATA: "\\\\evil\\local",
    APPDATA: "\\\\evil\\roam",
    USERPROFILE: "C:\\Users\\u",
    ProgramFiles: "C:\\Program Files",
  };
  const r = detectPaths(DETECTABLE, {
    platform: "win32",
    env,
    fs: spy,
    home: "C:\\Users\\u",
    root: "C:\\repo",
    spawn,
  });
  assert.deepEqual(pick(r, "GODOT_BIN"), [["C:/tools/godot.exe", "found in PATH", null]]);
  const unc = touched.filter((p) => /^(\\\\|\/\/)/.test(p));
  assert.deepEqual(unc, [], "no fs call on a UNC path (an SMB lookup can leak an NTLM hash)");
});
