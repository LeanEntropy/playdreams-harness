import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  EngineVersionError,
  isKnownEngine,
  noVersionLine,
  storedVersionFor,
  withEngineVersion,
} from "./engine-version.mjs";
import {
  commitEngineGate,
  detectInstalledVersion,
  detectProjectVersion,
  resolveEngineSelection,
  resolveWriteVersion,
  syncConfigVersion,
  versionForGate,
} from "./engine-version-detect.mjs";
import { engineFreeEnv, makeTempDir } from "./test-tmp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "..", "engine-version.mjs");
const noPath = () => null;
const exec48 = () => "4.8.stable.official.6b1d9928d";
const noExec = () => assert.fail("no binary: godot --version must not run");
const failExec = () => {
  throw new Error("not a Godot binary");
};
// No Unity Hub of this machine's: every Hub root is an empty temp dir, the platform is fixed.
function noHub() {
  const d = makeTempDir("evd-hub-");
  return { env: { ProgramFiles: d, APPDATA: d }, platform: "win32", home: d };
}

function put(root, rel, text) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
}
function fakeBin(root) {
  const bin = join(root, "bin", "Godot_v4.8-stable_win64_console.exe");
  put(root, "bin/Godot_v4.8-stable_win64_console.exe", "");
  return bin;
}
const PROJECT_46 =
  'config_version=5\n[application]\nconfig/features=PackedStringArray("4.6", "GL Compatibility")\n';

const GODOT_LINE =
  "[engine-version] no Godot version detected (no GODOT_BIN, no godot on PATH): install the latest Godot release and set GODOT_BIN in .env, or pass the version you will use. The version stays unset; nothing was guessed.";
const UNITY_LINE =
  "[engine-version] no Unity version detected (no ProjectSettings/ProjectVersion.txt, no Unity editor at UNITY_EDITOR or in Unity Hub): open the project in the Unity editor you will use, or install the latest Unity release through Unity Hub, or pass the version you will use. The version stays unset; nothing was guessed.";
const WEB_LINE =
  "[engine-version] no Phaser version detected (no phaser installed in the game's node_modules): run npm install phaser@latest in the game folder, or pass the version you will use. The version stays unset; nothing was guessed.";

test("1. godot: a GODOT_BIN that exists is asked for its version", () => {
  const root = makeTempDir("evd-");
  const env = { GODOT_BIN: fakeBin(root) };
  const r = detectInstalledVersion({ root, engine: "godot", env, onPath: noPath, execFn: exec48 });
  assert.deepEqual(r, { version: "4.8", source: "godot-binary", line: "" });
});

test("2. godot: no binary, project.godot config/features names 4.6", () => {
  const root = makeTempDir("evd-");
  const gameRoot = join(root, "game");
  put(gameRoot, "project.godot", PROJECT_46);
  const r = detectInstalledVersion({
    root,
    engine: "godot",
    gameRoot,
    env: {},
    onPath: noPath,
    execFn: noExec,
  });
  assert.deepEqual(r, { version: "4.6", source: "project.godot", line: "" });
});

test("3. godot: nothing installed and nothing declared → null and the neutral line", () => {
  const root = makeTempDir("evd-");
  const r = detectInstalledVersion({
    root,
    engine: "godot",
    env: {},
    onPath: noPath,
    execFn: noExec,
  });
  assert.deepEqual(r, { version: null, source: null, line: noVersionLine("godot") });
  assert.equal(r.line, GODOT_LINE);
});

test("4. godot: an existing game's version wins over the binary; the empty starter's does not", () => {
  const root = makeTempDir("evd-");
  put(root, "project.godot", PROJECT_46);
  const env = { GODOT_BIN: fakeBin(root) };
  const at = { root, gameRoot: root, engine: "godot", env, onPath: noPath, execFn: exec48 };
  const r = detectInstalledVersion(at);
  assert.deepEqual([r.version, r.source], ["4.6", "project.godot"]);
  put(root, "project.godot", `${PROJECT_46}run/main_scene=""\n`);
  const s = detectInstalledVersion(at);
  assert.deepEqual([s.version, s.source], ["4.8", "godot-binary"]);
});

test("5. unity: ProjectVersion.txt m_EditorVersion", () => {
  const root = makeTempDir("evd-");
  put(root, "ProjectSettings/ProjectVersion.txt", "m_EditorVersion: 6000.7.1f1\n");
  const r = detectInstalledVersion({ root, engine: "unity", ...noHub(), onPath: noPath });
  assert.deepEqual(r, { version: "6", source: "unity-project", line: "" });
});

test("6. unity: a UNITY_EDITOR path whose editor is not there is no evidence", () => {
  const root = makeTempDir("evd-");
  const hub = noHub();
  const env = { ...hub.env, UNITY_EDITOR: join(root, "Hub/Editor/6000.3.21f1/Editor/Unity.exe") };
  const r = detectInstalledVersion({ root, engine: "unity", ...hub, env, onPath: noPath });
  assert.deepEqual(r, { version: null, source: null, line: UNITY_LINE });
});

test("6b. unity: a UNITY_EDITOR that exists names the editor version", () => {
  const root = makeTempDir("evd-");
  put(root, "Hub/Editor/6000.3.21f1/Editor/Unity.exe", "");
  const hub = noHub();
  const env = { ...hub.env, UNITY_EDITOR: join(root, "Hub/Editor/6000.3.21f1/Editor/Unity.exe") };
  const r = detectInstalledVersion({ root, engine: "unity", ...hub, env, onPath: noPath });
  assert.deepEqual(r, { version: "6", source: "unity-editor", line: "" });
});

test("6c. unity: no UNITY_EDITOR, a Unity Hub install is found (unityCandidates)", () => {
  const root = makeTempDir("evd-");
  // On the real fs, so in the host's own layout: win32 paths do not resolve on a POSIX disk.
  const win = process.platform === "win32";
  const hub = win ? noHub() : { ...noHub(), platform: "linux" };
  const base = win ? hub.env.ProgramFiles : hub.home;
  put(base, `Unity/Hub/Editor/6000.7.1f1/Editor/${win ? "Unity.exe" : "Unity"}`, "");
  put(base, "Unity/Hub/Editor/6000.9.0f1/Editor/README.txt", ""); // no editor: skipped
  const r = detectInstalledVersion({ root, engine: "unity", ...hub, onPath: noPath });
  assert.deepEqual(r, { version: "6", source: "unity-hub", line: "" });
});

// R6 (Sol re-check 2026-12-20): existence alone is not an editor — a DIRECTORY named Unity.exe
// (at UNITY_EDITOR or under a versioned Hub folder) is no evidence.
test("6d. unity: a UNITY_EDITOR that is a directory named Unity.exe is no evidence", () => {
  const root = makeTempDir("evd-");
  mkdirSync(join(root, "Hub/Editor/6000.3.21f1/Editor/Unity.exe"), { recursive: true });
  const hub = noHub();
  const env = { ...hub.env, UNITY_EDITOR: join(root, "Hub/Editor/6000.3.21f1/Editor/Unity.exe") };
  const r = detectInstalledVersion({ root, engine: "unity", ...hub, env, onPath: noPath });
  assert.deepEqual(r, { version: null, source: null, line: UNITY_LINE });
});

test("6e. unity: a Hub version folder whose Editor/Unity.exe is a directory is skipped", () => {
  const root = makeTempDir("evd-");
  const hub = noHub();
  mkdirSync(join(hub.env.ProgramFiles, "Unity/Hub/Editor/6000.7.1f1/Editor/Unity.exe"), {
    recursive: true,
  });
  const r = detectInstalledVersion({ root, engine: "unity", ...hub, onPath: noPath });
  assert.deepEqual(r, { version: null, source: null, line: UNITY_LINE });
});

test("7. web: the installed phaser package", () => {
  const root = makeTempDir("evd-");
  put(root, "node_modules/phaser/package.json", JSON.stringify({ version: "4.2.1" }));
  const r = detectInstalledVersion({ root, engine: "web", env: {} });
  assert.deepEqual(r, { version: "phaser-4", source: "phaser-installed", line: "" });
});

test("8. web: phaser declared in package.json but not installed is no evidence", () => {
  const root = makeTempDir("evd-");
  put(root, "package.json", JSON.stringify({ dependencies: { phaser: ">=4" } }));
  const r = detectInstalledVersion({ root, engine: "web", env: {} });
  assert.deepEqual(r, { version: null, source: null, line: WEB_LINE });
});

test("9. web: a three.js-only game has no version shape → null and the web line", () => {
  const root = makeTempDir("evd-");
  put(root, "package.json", JSON.stringify({ dependencies: { three: "^0.180.0" } }));
  const r = detectInstalledVersion({ root, engine: "web", env: {} });
  assert.equal(r.version, null);
  assert.equal(r.line, noVersionLine("web"));
  assert.equal(r.line, WEB_LINE);
});

test("9b. godot: a binary whose --version fails gives no version, even with a versioned name", () => {
  const root = makeTempDir("evd-");
  const env = { GODOT_BIN: fakeBin(root) };
  const r = detectInstalledVersion({
    root,
    engine: "godot",
    env,
    onPath: noPath,
    execFn: failExec,
  });
  assert.deepEqual(r, { version: null, source: null, line: GODOT_LINE });
});

test("9c. godot: a missing GODOT_BIN does not mask a working godot on PATH", () => {
  const root = makeTempDir("evd-");
  const bin = fakeBin(root);
  const onPath = (cmd) => (cmd === "godot" ? bin : null);
  const env = { GODOT_BIN: join(root, "gone", "godot.exe") };
  const r = detectInstalledVersion({ root, engine: "godot", env, onPath, execFn: exec48 });
  assert.deepEqual(r, { version: "4.8", source: "godot-binary", line: "" });
});

test("9d. godot: a relative GODOT_BIN is resolved against the target root, not the cwd", () => {
  const root = makeTempDir("evd-");
  fakeBin(root);
  const env = { GODOT_BIN: "bin/Godot_v4.8-stable_win64_console.exe" };
  const seen = [];
  const execFn = (bin) => {
    seen.push(bin);
    return exec48();
  };
  const r = detectInstalledVersion({ root, engine: "godot", env, onPath: noPath, execFn });
  assert.equal(r.version, "4.8");
  assert.deepEqual(seen, [join(root, "bin", "Godot_v4.8-stable_win64_console.exe")]);
});

test("9e. detectProjectVersion reads only the project's own markers", () => {
  const root = makeTempDir("evd-");
  put(root, "project.godot", PROJECT_46);
  assert.deepEqual(detectProjectVersion({ engine: "godot", gameRoot: root }), {
    version: "4.6",
    source: "project.godot",
  });
  assert.equal(detectProjectVersion({ engine: "web", gameRoot: root }), null);
});

test("10. resolveWriteVersion: explicit > stored > detected; below-floor stored throws", () => {
  const root = makeTempDir("evd-");
  const env = { GODOT_BIN: fakeBin(root) };
  const base = { root, engine: "godot", env, onPath: noPath, execFn: exec48 };
  const stored46 = { engine: "godot", engineVersions: { godot: "4.6" } };
  assert.equal(resolveWriteVersion({ ...base, cfg: stored46, explicit: "4.7" }).version, "4.7");
  assert.deepEqual(resolveWriteVersion({ ...base, cfg: stored46 }), {
    version: "4.6",
    source: "stored",
    line: "",
  });
  assert.equal(
    resolveWriteVersion({ ...base, cfg: {} }).version,
    "4.8",
    "detected when nothing stored",
  );
  assert.throws(
    () =>
      resolveWriteVersion({ ...base, cfg: { engine: "godot", engineVersions: { godot: "4.5" } } }),
    EngineVersionError,
  );
  const empty = makeTempDir("evd-");
  assert.deepEqual(
    resolveWriteVersion({
      root: empty,
      engine: "godot",
      cfg: {},
      env: {},
      onPath: noPath,
      execFn: noExec,
    }),
    { version: null, source: null, line: noVersionLine("godot") },
  );
});

test("10b. resolveEngineSelection refuses a DETECTED below-floor version, an invalid explicit one and an unknown engine", () => {
  const root = makeTempDir("evd-");
  const env = { GODOT_BIN: fakeBin(root) };
  const exec45 = () => "4.5.1.stable.official.abc";
  const base = { root, engine: "godot", cfg: {}, env, onPath: noPath };
  assert.throws(
    () => resolveEngineSelection({ ...base, execFn: exec45 }),
    /"4\.5".*below the godot minimum 4\.6/,
  );
  assert.throws(
    () => resolveEngineSelection({ ...base, explicit: "4.x", execFn: noExec }),
    EngineVersionError,
  );
  assert.throws(
    () => resolveEngineSelection({ ...base, engine: "unreal", execFn: noExec }),
    /unknown engine "unreal"/,
  );
  // A newer-than-tested detected version is accepted (labelled elsewhere), never refused.
  const exec50 = () => "5.0.stable.official.abc";
  assert.equal(resolveEngineSelection({ ...base, execFn: exec50 }).version, "5.0");
});

test("10c. syncConfigVersion records the resolved version under its engine, leaves the engine alone", () => {
  const root = makeTempDir("evd-");
  const cfgPath = join(root, ".playdreams", "config.json");
  put(
    root,
    ".playdreams/config.json",
    JSON.stringify({ engine: "web", engineVersions: { godot: "4.7" } }),
  );
  assert.equal(
    syncConfigVersion({ root, engine: "godot", version: "4.7" }),
    false,
    "already recorded",
  );
  assert.equal(
    syncConfigVersion({ root, engine: "godot", version: null }),
    false,
    "null never writes",
  );
  assert.equal(syncConfigVersion({ root, engine: "godot", version: "4.8" }), true);
  assert.deepEqual(JSON.parse(readFileSync(cfgPath, "utf8")), {
    engine: "web",
    engineVersions: { godot: "4.8" },
  });
});

test("11. noVersionLine: the three exact lines, '' for an unknown engine", () => {
  assert.equal(noVersionLine("godot"), GODOT_LINE);
  assert.equal(noVersionLine("unity"), UNITY_LINE);
  assert.equal(noVersionLine("web"), WEB_LINE);
  assert.equal(noVersionLine("unreal"), "");
});

test("12. withEngineVersion(null): folds or drops the legacy key, never adds the engine's entry", () => {
  assert.deepEqual(withEngineVersion({ engine: "web", engineVersion: "4.7" }, "web", null), {
    engine: "web",
    engineVersions: {},
  });
  assert.deepEqual(withEngineVersion({ engine: "godot", engineVersion: "4.6" }, "web", null), {
    engine: "godot",
    engineVersions: { godot: "4.6" },
  });
  assert.deepEqual(withEngineVersion({ engine: "godot" }, "godot", "4.8"), {
    engine: "godot",
    engineVersions: { godot: "4.8" },
  });
  assert.throws(() => withEngineVersion({}, "unreal", null), EngineVersionError);
});

test("13. storedVersionFor: null when nothing stored, the engine's own entry otherwise", () => {
  assert.equal(storedVersionFor({}, "godot"), null);
  assert.equal(storedVersionFor({ engineVersions: { godot: "4.6" } }, "godot"), "4.6");
  assert.equal(storedVersionFor({ engine: "godot", engineVersion: "4.7" }, "godot"), "4.7");
  assert.equal(storedVersionFor({ engine: "web", engineVersion: "4.7" }, "web"), null);
});

test("isKnownEngine: godot, unity and web only", () => {
  for (const e of ["godot", "unity", "web"]) assert.equal(isKnownEngine(e), true, e);
  for (const e of ["unreal", "", null, undefined, "toString"])
    assert.equal(isKnownEngine(e), false, String(e));
});

test("versionForGate: flag > the stored config version > detection at the game root", () => {
  const root = makeTempDir("evd-");
  const hub = noHub();
  assert.equal(
    versionForGate({ root, engine: "godot", flagVersion: "4.7", env: {} }).version,
    "4.7",
  );
  assert.match(
    versionForGate({ root, engine: "godot", flagVersion: "4.5", env: {} }).error,
    /below the godot minimum/,
  );
  put(root, "package.json", JSON.stringify({ devDependencies: { phaser: "~4.0.0" } }));
  assert.equal(
    versionForGate({ root, engine: "web", env: {} }).version,
    null,
    "declared is not installed",
  );
  put(root, "node_modules/phaser/package.json", JSON.stringify({ version: "4.0.0" }));
  const r = versionForGate({ root, engine: "web", env: {} });
  assert.deepEqual([r.version, r.line], ["phaser-4", ""]);
  put(
    root,
    ".playdreams/config.json",
    JSON.stringify({ engine: "unity", engineVersions: { unity: "7" } }),
  );
  const u = versionForGate({ root, engine: "unity", ...hub, onPath: noPath });
  assert.deepEqual([u.version, u.source], ["7", "stored"]);
});

test("CLI --engine: prints the neutral line (exit 0) and refuses an unknown engine (exit 2)", () => {
  const root = makeTempDir("evd-cli-");
  const env = engineFreeEnv(makeTempDir("evd-path-"));
  const run = (...args) =>
    spawnSync(process.execPath, [CLI, ...args], {
      cwd: root,
      env,
      encoding: "utf8",
      windowsHide: true,
    });
  const web = run("--engine", "web");
  assert.equal(web.status, 0, web.stderr);
  assert.equal(web.stdout.trim(), WEB_LINE);
  put(root, "package.json", JSON.stringify({ dependencies: { phaser: "^4.2.1" } }));
  assert.equal(run("--engine", "web").stdout.trim(), WEB_LINE, "a declaration is not an install");
  put(root, "node_modules/phaser/package.json", JSON.stringify({ version: "4.2.1" }));
  const found = run("--engine", "web");
  assert.equal(found.stdout.trim(), "[engine-version] web: phaser-4 (from phaser-installed)");
  const godot = run("--engine", "godot");
  assert.equal(
    godot.stdout.trim(),
    GODOT_LINE,
    "PATH and GODOT_BIN isolated: no Godot of this machine",
  );
  // Windows re-injects ProgramFiles into every child, so a spawned CLI cannot hide this machine's
  // Unity Hub: the Hub cases are the injected in-process tests above (6, 6b, 6c).
  put(root, "ProjectSettings/ProjectVersion.txt", "m_EditorVersion: 6000.7.1f1\n");
  assert.equal(
    run("--engine", "unity").stdout.trim(),
    "[engine-version] unity: 6 (from unity-project)",
  );
  const bad = run("--engine", "unreal");
  assert.equal(bad.status, 2);
  assert.match(
    bad.stderr + bad.stdout,
    /\[engine-version\] unknown engine "unreal" — known: godot, unity, web/,
  );
});

// R4 (Sol re-check 2026-12-20): the engine gate stages config BEFORE the ledger is written, so a
// config that cannot take the version never leaves a resolved ledger disagreeing with it.
const CFG = ".playdreams/config.json";
const gateRoot = (cfgText) => {
  const root = makeTempDir("evd-gate-");
  if (cfgText !== undefined) put(root, CFG, cfgText);
  return root;
};
const tracker = () => {
  const calls = [];
  return {
    calls,
    commit: () => {
      calls.push("commit");
      return { engine: { resolvedAt: "t" } };
    },
  };
};

test("R4a. commitEngineGate: no config.json and a version → refused, ledger never committed", () => {
  const root = gateRoot();
  const t = tracker();
  const r = commitEngineGate({ root, engine: "godot", version: "4.8", commit: t.commit });
  assert.match(r.error, /config\.json/);
  assert.equal(r.next, null);
  assert.deepEqual(t.calls, []);
});

test("R4b. commitEngineGate: an unreadable config.json → refused, config and ledger untouched", () => {
  const root = gateRoot("{ not json");
  const t = tracker();
  const r = commitEngineGate({ root, engine: "godot", version: "4.8", commit: t.commit });
  assert.match(r.error, /config\.json/);
  assert.deepEqual(t.calls, []);
  assert.equal(readFileSync(join(root, CFG), "utf8"), "{ not json");
});

test("R4c. commitEngineGate: a config write that fails → refused, ledger never committed", () => {
  const root = gateRoot('{"engine":"godot","engineVersions":{}}');
  const t = tracker();
  const fsLike = {
    readFileSync: (...a) => readFileSync(...a),
    existsSync: () => true,
    writeFileSync: () => {
      throw Object.assign(new Error("EACCES: read-only"), { code: "EACCES" });
    },
  };
  const r = commitEngineGate({ root, engine: "godot", version: "4.8", commit: t.commit, fsLike });
  assert.match(r.error, /config\.json/);
  assert.match(r.error, /EACCES/);
  assert.deepEqual(t.calls, []);
});

test("R4d. commitEngineGate: a ledger save that fails restores config to what it was", () => {
  const before = '{"engine":"godot","engineVersions":{"godot":"4.7"}}\n';
  const root = gateRoot(before);
  const cfgNow = () => JSON.parse(readFileSync(join(root, CFG), "utf8"));
  assert.throws(
    () =>
      commitEngineGate({
        root,
        engine: "godot",
        version: "4.8",
        commit: () => {
          assert.equal(cfgNow().engineVersions.godot, "4.8", "config is staged first");
          throw new Error("ledger write failed");
        },
      }),
    /ledger write failed/,
  );
  assert.equal(readFileSync(join(root, CFG), "utf8"), before);
});

test("R4e. commitEngineGate: both records agree; a null version commits without config", () => {
  const root = gateRoot('{"engine":"godot","engineVersions":{"godot":"4.7"}}');
  const t = tracker();
  const r = commitEngineGate({ root, engine: "godot", version: "4.8", commit: t.commit });
  assert.equal(r.error, "");
  assert.deepEqual(r.next, { engine: { resolvedAt: "t" } });
  assert.deepEqual(JSON.parse(readFileSync(join(root, CFG), "utf8")).engineVersions, {
    godot: "4.8",
  });
  const none = tracker();
  const n = commitEngineGate({
    root: gateRoot(),
    engine: "godot",
    version: null,
    commit: none.commit,
  });
  assert.equal(n.error, "");
  assert.deepEqual(none.calls, ["commit"]);
});
