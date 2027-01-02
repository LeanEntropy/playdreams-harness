import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { HARNESS_ROOT } from "../paths.mjs";
import { readConfig } from "./game-dir-config.mjs";
import {
  createIsolatedUserDir,
  isolatedUserEnv,
  isolationOptIn,
  savedUserFiles,
  userDataRoot,
  userRootVar,
  withIsolatedUser,
} from "./isolated-user-dir.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const PLATFORMS = { win32: "APPDATA", linux: "XDG_DATA_HOME", darwin: "HOME" };

test("isolationOptIn is OFF with nothing set (I099/I172)", () => {
  assert.equal(isolationOptIn([], {}), false);
  assert.equal(isolationOptIn([], {}, null), false);
  assert.equal(isolationOptIn([], {}, {}), false);
  assert.equal(isolationOptIn([], {}, { runners: {} }), false);
  assert.equal(isolationOptIn(["--record-tests", "res://x.gd"], {}), false);
  assert.equal(isolationOptIn([], { PLAYDREAMS_ISOLATE_USER: "0" }), false);
  assert.equal(isolationOptIn([], { PLAYDREAMS_ISOLATE_USER: "" }), false);
  assert.equal(isolationOptIn([], {}, { runners: { isolateUser: "yes" } }), false, "only true");
});

test("isolationOptIn turns on via the flag, the env var, or runners.isolateUser", () => {
  assert.equal(isolationOptIn(["--isolate-user"], {}), true);
  assert.equal(isolationOptIn(["--record-tests", "--isolate-user"], {}), true);
  assert.equal(isolationOptIn([], { PLAYDREAMS_ISOLATE_USER: "1" }), true);
  assert.equal(isolationOptIn([], { PLAYDREAMS_ISOLATE_USER: "true" }), true);
  assert.equal(isolationOptIn([], {}, { runners: { isolateUser: true } }), true);
});

test("the env diff per platform touches exactly ONE variable", () => {
  const base = {
    PATH: "/bin",
    APPDATA: "C:/old",
    XDG_DATA_HOME: "/old/data",
    XDG_CONFIG_HOME: "/old/config",
    HOME: "/home/u",
  };
  for (const [platform, variable] of Object.entries(PLATFORMS)) {
    assert.equal(userRootVar(platform), variable);
    const env = isolatedUserEnv(base, "/tmp/run1", platform);
    const changed = Object.keys(env).filter((k) => env[k] !== base[k]);
    assert.deepEqual(changed, [variable], `${platform} overrides only ${variable}`);
    assert.equal(env[variable], "/tmp/run1");
  }
  // Another POSIX (e.g. a BSD) resolves user:// through XDG like Linux.
  assert.equal(userRootVar("freebsd"), "XDG_DATA_HOME");
});

test("win32: every case variant of APPDATA is dropped so the child cannot see the real root", () => {
  const base = { PATH: "C:/bin", AppData: "C:/real", appdata: "C:/real2", APPDATA: "C:/real3" };
  const env = isolatedUserEnv(base, "C:/tmp/run1", "win32");
  const variants = Object.keys(env).filter((k) => k.toUpperCase() === "APPDATA");
  assert.deepEqual(variants, ["APPDATA"], "exactly one APPDATA key survives");
  assert.equal(env.APPDATA, "C:/tmp/run1");
  assert.equal(env.PATH, "C:/bin");
  const only = isolatedUserEnv({ AppData: "C:/real" }, "C:/tmp/run2", "win32");
  assert.deepEqual(only, { APPDATA: "C:/tmp/run2" });
  assert.equal(base.AppData, "C:/real", "the base env is not mutated");
});

test("POSIX env names are case-sensitive: a lower-case variant is left alone", () => {
  const env = isolatedUserEnv({ home: "/x", HOME: "/home/u" }, "/tmp/r", "darwin");
  assert.deepEqual(env, { home: "/x", HOME: "/tmp/r" });
});

test("createIsolatedUserDir records the variable and flags macOS as broad", () => {
  for (const [platform, variable] of Object.entries(PLATFORMS)) {
    const made = createIsolatedUserDir(platform);
    try {
      assert.ok(existsSync(made.dir));
      assert.equal(made.env[variable], made.dir);
      assert.deepEqual(made.info, {
        enabled: true,
        os: platform,
        variable,
        broad: platform === "darwin",
      });
    } finally {
      rmSync(made.dir, { recursive: true, force: true });
    }
  }
  const a = createIsolatedUserDir("win32");
  const b = createIsolatedUserDir("win32");
  assert.notEqual(a.dir, b.dir, "each run gets its own dir");
  rmSync(a.dir, { recursive: true, force: true });
  rmSync(b.dir, { recursive: true, force: true });
});

test("userDataRoot follows Godot's per-platform app_userdata layout", () => {
  assert.equal(userDataRoot("/r", "win32"), path.join("/r", "Godot", "app_userdata"));
  assert.equal(userDataRoot("/r", "linux"), path.join("/r", "godot", "app_userdata"));
  assert.equal(
    userDataRoot("/r", "darwin"),
    path.join("/r", "Library", "Application Support", "Godot", "app_userdata"),
  );
});

test("savedUserFiles counts game saves but not engine-owned logs/caches", () => {
  const dir = makeTempDir("iso-saved-");
  const proj = path.join(userDataRoot(dir, "linux"), "Proj");
  mkdirSync(path.join(proj, "logs"), { recursive: true });
  mkdirSync(path.join(proj, "shader_cache"), { recursive: true });
  writeFileSync(path.join(proj, "logs", "godot.log"), "x");
  writeFileSync(path.join(proj, "shader_cache", "a.bin"), "x");
  assert.deepEqual(savedUserFiles(dir, "linux"), []);
  writeFileSync(path.join(proj, "save.json"), "{}");
  assert.deepEqual(savedUserFiles(dir, "linux"), ["Proj/save.json"]);
  assert.deepEqual(savedUserFiles(path.join(dir, "missing"), "linux"), []);
});

// A fake Godot child that writes a save under the OVERRIDDEN root and reads it back in-run.
function savingChild(platform, readBack) {
  return (_bin, _args, opts) => {
    const root = opts.env[userRootVar(platform)];
    const saveDir = path.join(userDataRoot(root, platform), "Proj");
    mkdirSync(saveDir, { recursive: true });
    writeFileSync(path.join(saveDir, "save.json"), '{"level":3}');
    readBack.push(JSON.parse(readFileSync(path.join(saveDir, "save.json"), "utf8")).level);
    return { fake: true };
  };
}

test("game files written in an isolated run are observed, persistence stays unmeasured", async () => {
  for (const platform of Object.keys(PLATFORMS)) {
    const readBack = [];
    let made;
    const { spawnFn, finalize } = withIsolatedUser(
      () => {
        made = createIsolatedUserDir(platform);
        return made;
      },
      savingChild(platform, readBack),
    );
    spawnFn("godot", ["--headless"]);
    const r = await finalize(Promise.resolve({ ok: true }));
    assert.deepEqual(readBack, [3], "the child read its own save back");
    assert.equal(r.isolation.savePersistedWithinRun, null, "files written != save+readback");
    assert.equal(r.isolation.userFilesWritten, true);
    assert.deepEqual(r.isolation.savedFiles, ["Proj/save.json"]);
    assert.equal(r.isolation.os, platform);
    assert.equal(r.isolation.broad, platform === "darwin");
    assert.ok(!existsSync(made.dir), "finalize removes the private dir after probing it");
  }
});

test("withIsolatedUser wraps every spawn with the same isolated env", async () => {
  const envs = [];
  let made;
  const { spawnFn, finalize, dir } = withIsolatedUser(
    () => {
      made = createIsolatedUserDir("win32");
      return made;
    },
    (_bin, _args, opts) => envs.push(opts?.env),
  );
  spawnFn("godot", ["--import"]);
  spawnFn("godot", ["-s", "x.gd"]);
  assert.equal(dir, made.dir);
  assert.ok(envs.every((e) => e && e.APPDATA === made.dir));
  const r = await finalize(Promise.resolve({ ok: true }));
  assert.equal(r.isolation.savePersistedWithinRun, null, "no probe ran -> unmeasured");
  assert.equal(r.isolation.userFilesWritten, false, "nothing written -> false");
  assert.ok(!existsSync(made.dir));
});

test("withIsolatedUser is a pass-through when no factory is given", async () => {
  const seen = [];
  const { spawnFn, finalize, dir } = withIsolatedUser(null, (_b, _a, opts) => seen.push(opts));
  spawnFn("godot", ["--headless"]);
  assert.equal(dir, null);
  assert.deepEqual(seen, [undefined], "no third spawn arg when isolation is off");
  const r = await finalize(Promise.resolve({ ok: true }));
  assert.deepEqual(r, { ok: true }, "no isolation block when isolation is off");
});

test("the shipped config lets runners isolate user:// by default", () => {
  const config = readConfig(HARNESS_ROOT);
  assert.ok(config);
  assert.equal(isolationOptIn([], {}, config, { defaultOn: true }), true);
  assert.equal(config.runners?.isolateUser, undefined);
});

test("isolationOptIn defaultOn (bare GUT runs, A31): on unless explicitly turned off", () => {
  const on = { defaultOn: true };
  assert.equal(isolationOptIn([], {}, null, on), true);
  assert.equal(isolationOptIn(["--shared-user"], {}, null, on), false);
  assert.equal(isolationOptIn([], { PLAYDREAMS_ISOLATE_USER: "0" }, null, on), false);
  assert.equal(isolationOptIn([], { PLAYDREAMS_ISOLATE_USER: "false" }, null, on), false);
  assert.equal(isolationOptIn([], {}, { runners: { isolateUser: false } }, on), false);
  assert.equal(isolationOptIn(["--isolate-user"], {}, { runners: { isolateUser: false } }), true);
});
