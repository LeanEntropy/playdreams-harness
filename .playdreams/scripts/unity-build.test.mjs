// unity-build.mjs from start to verdict, with a fake Unity that writes a recorded log
// (__fixtures__/unity/build/) and the files a test asks for. The game folder must stay as it is.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { resolveJdk } from "./android-toolchain.mjs";
import { ASIDE, confirmSecret } from "./lib/build-secrets.mjs";
import { elf64, KB4, KB16 } from "./lib/elf-testkit.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { productName } from "./lib/unity-build-profile.mjs";
import { storedZip } from "./lib/zip-testkit.mjs";
import { buildUnity, javaEnv, missingModule, parseArgs } from "./unity-build.mjs";
import { EXIT } from "./verdict.mjs";

const fixture = (f) =>
  readFileSync(new URL(`./__fixtures__/unity/build/${f}`, import.meta.url), "utf8");
const put = (root, files) => {
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), text);
  }
};
const APK = { "AndroidManifest.xml": "x", "lib/arm64-v8a/libunity.so": "x" };
const AAB = {
  "BundleConfig.pb": "x",
  "base/manifest/AndroidManifest.xml": "x",
  "base/lib/arm64-v8a/libunity.so": "x",
};

function world() {
  const dir = makeTempDir("ubuild-");
  const engines = "Editor/Data/PlaybackEngines";
  put(dir, {
    "Editor/Unity.exe": "",
    [`${engines}/AndroidPlayer/x`]: "",
    [`${engines}/windowsstandalonesupport/x`]: "",
    "game/ProjectSettings/ProjectVersion.txt": "m_EditorVersion: 6000.7.0f1\n",
    "game/ProjectSettings/ProjectSettings.asset":
      "PlayerSettings:\n  productName: My Game\n  androidUseCustomKeystore: 0\n",
    "game/Packages/manifest.json": "{}",
    "game/Assets/Phone.asset": fixture("android-profile.asset"),
    "game/Assets/Desktop.asset": fixture("windows-profile.asset"),
    "game/ignored.txt": "ignored",
  });
  return dir;
}
const tree = (d) =>
  readdirSync(d, { recursive: true, withFileTypes: true })
    .map((e) => {
      const f = join(e.parentPath, e.name);
      return `${f} ${e.isFile() ? readFileSync(f, "utf8") : ""}`;
    })
    .sort();

/** Unity: `write(file, copy)` makes the output; it also dirties the project it was given. */
const unity =
  (write, { log = "success.log", status = 0 } = {}) =>
  (_bin, args) => {
    const at = (flag) => args[args.indexOf(flag) + 1];
    put(at("-projectPath"), { "ProjectSettings/New.asset": "u", ".utmp/x": "u" });
    write(at("-build"), at("-projectPath"));
    writeFileSync(at("-logFile"), fixture(log));
    return { status };
  };
const windows = (exe) =>
  put(dirname(exe), {
    "My Game.exe": "MZ",
    "UnityPlayer.dll": "MZ",
    "My Game_Data/globalgamemanagers": "x",
  });
const zip = (entries) => (file) => writeFileSync(file, storedZip(entries));

async function build(target, launch, { dir = world(), deps = {}, ...o } = {}) {
  const before = tree(join(dir, "game"));
  const v = await buildUnity({
    project: join(dir, "game"),
    target,
    out: join(dir, "out"),
    copy: join(dir, "copy"),
    unity: join(dir, "Editor/Unity.exe"),
    timeoutMs: 1000,
    record: false,
    root: dir,
    ...o,
    deps: {
      launch,
      lock: { listProcesses: () => [] },
      start: async () => ({ status: "pass", reason: "started" }),
      manifest: async () => EXIT.pass,
      audit: () => EXIT.pass,
      ...deps,
    },
  });
  assert.deepEqual(tree(join(dir, "game")), before, "the game folder changed");
  return v;
}
const never = () => assert.fail("Unity was started");

test("windows: builds in the copy with the profile, and names the program after the game", async () => {
  let args;
  const v = await build("windows", (bin, a) => {
    args = a;
    return unity(windows)(bin, a);
  });
  assert.equal(v.status, "pass", v.reason);
  assert.match(v.file, /out[\\/]My Game\.exe$/);
  assert.equal(args[args.indexOf("-activeBuildProfile") + 1], "Assets/Desktop.asset");
  assert.match(args[args.indexOf("-projectPath") + 1], /copy$/);
});

test("windows: an incomplete folder fails before the start test; what that test finds is a warning", async () => {
  const start = never;
  const noData = (exe) => put(dirname(exe), { "My Game.exe": "MZ", "UnityPlayer.dll": "MZ" });
  const a = await build("windows", unity(noData), { deps: { start } });
  assert.equal(a.status, "fail");
  assert.match(a.reason, /missing: My Game_Data/);
  const none = await build(
    "windows",
    unity(() => {}),
    { deps: { start } },
  );
  assert.match(none.reason, /missing: My Game\.exe, UnityPlayer\.dll, My Game_Data/);
  const b = await build("windows", unity(windows), {
    deps: { start: async () => ({ status: "unverifiable", reason: "not checked here" }) },
  });
  assert.deepEqual([b.status, b.warnings], ["pass", ["not checked here"]]);
  const crash = async () => ({ status: "fail", reason: "the program ended with exit code 3" });
  const c = await build("windows", unity(windows), { deps: { start: crash } });
  assert.deepEqual([c.status, existsSync(c.file)], ["pass", true]);
  assert.match(c.warnings.join(), /exit code 3/);
});

test("android: the format is set in the copy's profile, whatever the project's setting", async () => {
  const seen = [];
  const look = (entries) => (file, copy) => {
    seen.push(
      /m_BuildAppBundle: \d/.exec(readFileSync(join(copy, "Assets/Phone.asset"), "utf8"))[0],
    );
    zip(entries)(file);
  };
  const dir = world();
  const aab = await build("android-aab", unity(look(AAB)), { dir });
  assert.equal(aab.status, "pass");
  assert.ok(aab.notes.some((n) => /debug key/.test(n)));
  assert.equal(
    (await build("android-apk", unity(look(APK)), { dir, out: join(dir, "out2") })).status,
    "pass",
  );
  assert.deepEqual(seen, ["m_BuildAppBundle: 1", "m_BuildAppBundle: 0"]);
});

test("NEGATIVE CONTROL: an APK named .aab fails, although Unity reports success", async () => {
  const v = await build("android-aab", unity(zip(APK)));
  assert.equal(v.status, "fail");
  assert.match(v.reason, /My Game\.aab is not an app bundle, it is an APK/);
  assert.equal((await build("android-apk", unity(zip(AAB)))).status, "fail");
  assert.equal(
    (
      await build(
        "android-aab",
        unity(() => {}),
      )
    ).status,
    "fail",
  );
  assert.equal(
    (
      await build(
        "android-aab",
        unity((f) => writeFileSync(f, "x")),
      )
    ).status,
    "fail",
  );
});

test("android-aab: a failed or undecided bundle check is a warning, and the app is kept", async () => {
  const run = (manifest, audit) =>
    build("android-aab", unity(zip(AAB)), {
      deps: { manifest: async () => manifest, audit: () => audit },
    });
  for (const [manifest, audit, want] of [
    [EXIT.pass, EXIT.fail, /manifest: pass, package: fail/],
    [EXIT.unverifiable, EXIT.pass, /manifest: unverifiable, package: pass/],
  ]) {
    const v = await run(manifest, audit);
    assert.deepEqual([v.status, existsSync(v.file)], ["pass", true]);
    assert.match(v.warnings.join(), want);
  }
  assert.deepEqual((await run(EXIT.pass, EXIT.pass)).warnings, []);
});

test("android: a library without 16 KB pages is a warning, and the app is kept", async () => {
  for (const [target, files, lib] of [
    ["android-aab", AAB, "base/lib/arm64-v8a/libunity.so"],
    ["android-apk", APK, "lib/arm64-v8a/libunity.so"],
  ]) {
    const old = await build(target, unity(zip({ ...files, [lib]: elf64(KB4) })));
    assert.deepEqual([old.status, existsSync(old.file)], ["pass", true]);
    assert.match(old.warnings.join(), /libunity\.so.*Unity 6000\.0\.38f1 or later/);
    const good = await build(target, unity(zip({ ...files, [lib]: elf64(KB16) })));
    assert.deepEqual([good.status, good.warnings], ["pass", []]);
    const unread = await build(target, unity(zip(files)));
    assert.deepEqual([unread.status, unread.warnings], ["pass", []]);
    assert.match(unread.notes.join(), /not checked for .*libunity\.so/);
  }
});

test("a game with every finding, and with Windows broken, still gets its Android app", async () => {
  const dir = world();
  rmSync(join(dir, "Editor/Data/PlaybackEngines/windowsstandalonesupport"), { recursive: true });
  put(join(dir, "game"), {
    "Assets/Desktop.asset": "broken",
    "Assets/PhoneDev.asset": fixture("android-profile.asset").replace(
      "m_Development: 0",
      "m_Development: 1",
    ),
    "Assets/Resources/key.txt": "password = changeme",
  });
  put(dir, { "docs/features/F-ONE.contract.json": "{ broken" });
  const deps = { manifest: async () => EXIT.fail, audit: () => EXIT.unverifiable };
  const v = await build("android-aab", unity(zip(AAB)), { dir, deps });
  assert.deepEqual([v.status, existsSync(v.file)], ["pass", true], v.reason);
  assert.match(v.notes.join(), /Assets\/Phone\.asset was taken/);
  assert.match(v.warnings.join(), /manifest: fail, package: unverifiable/);
  assert.match(
    (await build("windows", never, { dir, out: join(dir, "w") })).reason,
    /"Windows Build Support"|no Windows/,
  );
});

// Put together here, so that no scanner takes this test for a leak.
const KEY = `sk_${"live"}_${"aB3dE5gH7jK9mN1pQ4sT6vW8"}`;

test("a key in the game's files stops the build until the user allows it, for one build", async () => {
  const dir = world();
  put(join(dir, "game"), {
    "Assets/Editor/Tool.cs": KEY,
    "Assets/Notes/unused.txt": KEY,
    "Assets/Resources/shop.json": KEY,
  });
  const v = await build("windows", never, { dir });
  assert.equal(v.status, "fail");
  assert.match(
    v.reason,
    /inside this windows build[\s\S]* {2}- a Stripe secret key in Assets\/Resources\/shop\.json\n/,
  );
  assert.ok(!/Tool\.cs|unused\.txt/.test(v.reason) && !v.reason.includes(KEY));
  const found = { file: "Assets/Resources/shop.json", name: "a Stripe secret key", reason: "test" };
  confirmSecret(dir, { ...found, platform: "windows", step: "build" });
  assert.equal((await build("windows", unity(windows), { dir })).status, "pass");
  const again = await build("windows", never, { dir, out: join(dir, "out2") });
  assert.equal(again.status, "fail", "the yes was for one build");
});

test("a key that only the finished app holds sets the app aside", async () => {
  const dir = world();
  const leak = zip({ ...AAB, "base/assets/bin/Data/late.bin": KEY });
  const v = await build("android-aab", unity(leak), { dir });
  assert.equal(v.status, "fail");
  assert.match(
    v.reason,
    /a Stripe secret key in base\/assets\/bin\/Data\/late\.bin[\s\S]*set aside in/,
  );
  assert.equal(existsSync(join(dir, "out/My Game.aab")), false);
  assert.ok(existsSync(join(dir, "out", ASIDE, "My Game.aab")));
  assert.equal(
    (await build("windows", unity(windows), { dir, out: join(dir, "w") })).status,
    "pass",
  );
});

test("NEGATIVE CONTROL: Unity's failures are never a pass, even with files in place", async () => {
  for (const [log, status, want] of [
    ["compile-error.log", 1, /does not compile.*CS0103/],
    ["no-profile.log", 1, /activeBuildProfile/],
    // Unity exits 0 after these two failed builds.
    ["il2cpp-missing.log", 0, /install "Windows Build Support \(IL2CPP\)"/],
    ["keystore-password.log", 0, /No keystore passwords were found/],
    ["success.log", 1, /exit 1/],
  ]) {
    const v = await build("windows", unity(windows, { log, status }));
    assert.equal(v.status, "fail", log);
    assert.match(v.reason, want, log);
  }
  const slow = await build("windows", () => ({ status: null, error: { code: "ETIMEDOUT" } }));
  assert.deepEqual([slow.status, /timed out/.test(slow.reason)], ["unverifiable", true]);
});

test("refused before anything is written: old output, wrong places, missing parts", async () => {
  const dir = world();
  put(dir, { "old/My Game.exe": "MZ" });
  const refuse = async (o, want) => {
    const v = await build("windows", never, { dir, ...o });
    assert.equal(v.status, "unverifiable");
    assert.match(v.reason, want);
    assert.ok(!existsSync(join(dir, "copy")));
  };
  await refuse({ out: join(dir, "old") }, /not empty/);
  await refuse({ out: join(dir, "game/Builds") }, /--out must be outside the game folder/);
  await refuse({ copy: join(dir, "game/copy") }, /--copy must be outside/);
  await refuse({ out: join(dir, "copy/out") }, /separate folders/);
  await refuse({ unity: join(dir, "nothing/Unity.exe") }, /no Unity at/);
  await refuse({ project: join(dir, "Editor") }, /not a Unity project/);
  await refuse({ profile: "Assets/Phone.asset" }, /not for Windows/);
});

test("the project open in an editor is a note; a build copy in use blocks", async () => {
  const open = (p) => ({ listProcesses: () => [{ pid: 7, command: `Unity -projectPath "${p}"` }] });
  const dir = world();
  const v = await build("windows", unity(windows), {
    dir,
    deps: { lock: open(join(dir, "game")) },
  });
  assert.equal(v.status, "pass", v.reason);
  assert.ok(v.notes.some((n) => /only saved changes/.test(n)));
  const busy = await build("windows", never, {
    dir,
    out: join(dir, "out2"),
    deps: { lock: open(join(dir, "copy")) },
  });
  assert.deepEqual([busy.status, /pid 7/.test(busy.reason)], ["blocked", true]);
});

test("missingModule: names the module to install", () => {
  const dir = makeTempDir("ubuild-");
  put(dir, { "Editor/Unity.exe": "", "Editor/Data/PlaybackEngines/AndroidPlayer/x": "" });
  const u = join(dir, "Editor/Unity.exe");
  assert.equal(missingModule(u, "android-aab"), null);
  assert.match(missingModule(u, "windows"), /"Windows Build Support" is not installed/);
  put(dir, {
    "mac/Unity.app/Contents/MacOS/Unity": "",
    "mac/PlaybackEngines/AndroidPlayer/x": "",
  });
  assert.equal(missingModule(join(dir, "mac/Unity.app/Contents/MacOS/Unity"), "android-apk"), null);
});

test("javaEnv: Unity's own JDK when the module has one", () => {
  const dir = makeTempDir("ubuild-");
  const jdk = join(dir, "Editor/Data/PlaybackEngines/AndroidPlayer/OpenJDK");
  put(jdk, { "bin/java.exe": "" });
  const own = { JAVA_HOME: jdk };
  assert.equal(javaEnv(join(dir, "none/Unity.exe"), own), own);
  // A machine with its own JDK keeps using that one.
  const want = resolveJdk({}) ? undefined : jdk;
  assert.equal(javaEnv(join(dir, "Editor/Unity.exe"), {}).JAVA_HOME, want);
});

test("productName: a safe file name from any product name", () => {
  const name = (v) => productName(`  productName: ${v}\r\n`);
  assert.equal(name("B2 Game"), "B2 Game");
  assert.equal(name("'It''s: a game'"), "It's a game");
  assert.equal(name('"Caf\\xE9"'), "Café");
  assert.equal(name('"\\u05D0"'), "א");
  assert.equal(name("'..'"), "Game");
  assert.equal(productName(""), "Game");
});

test("parseArgs: a missing, unknown or empty argument is an error", () => {
  const base = ["--project", "p", "--target", "windows", "--out", "o"];
  const ok = parseArgs([...base, "--no-record"], { UNITY_EDITOR: "u" }).options;
  assert.deepEqual([ok.record, ok.unity, ok.profile], [false, "u", null]);
  assert.equal(parseArgs(base, { UNITY_EDITOR: "u" }).options.record, true);
  for (const [argv, want] of [
    [base.slice(2), /--project is required/],
    [[...base, "--targt", "x"], /unknown argument/],
    [[...base, "--profile"], /needs a value/],
    [["--project", "p", "--target", "ios", "--out", "o"], /--target is android-aab/],
    [[...base, "--timeout-ms", "x"], /milliseconds/],
  ])
    assert.match(parseArgs(argv, { UNITY_EDITOR: "u" }).error, want);
  assert.match(parseArgs(base, {}).error, /UNITY_EDITOR/);
});

test("CLI: exit 2 with a reason, without Unity", () => {
  const dir = makeTempDir("ubuild-");
  const cli = fileURLToPath(new URL("./unity-build.mjs", import.meta.url));
  const args = [
    "--project",
    dir,
    "--target",
    "windows",
    "--out",
    join(dir, "o"),
    "--unity",
    "none",
  ];
  const r = spawnSync(process.execPath, [cli, ...args, "--copy", `${dir}-c`], {
    encoding: "utf8",
    env: spawnEnvForTests(),
    windowsHide: true,
  });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /UNVERIFIABLE: windows, .* is not a Unity project/);
});
