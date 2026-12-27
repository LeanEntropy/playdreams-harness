// characters-engine.mjs: the Character Studio engine installers (plan 2026-12-20 Task 9). Every
// test works in its own temp repo; nothing here touches a real game folder.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkEngine,
  installEngine,
  main,
  oldGodotImporter,
  PACKAGE_NAME,
  packageGuid,
} from "./characters-engine.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { EXIT } from "./verdict.mjs";

const STOCK = new URL("../studio-plugins/characters/engines/", import.meta.url);
const GODOT_ADDON = "addons/playdreams_characters";
const UNITY_PKG = `Packages/${PACKAGE_NAME}`;

function walk(dir, base = dir, out = new Map()) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, base, out);
    else out.set(relative(base, p).replaceAll("\\", "/"), readFileSync(p).toString("base64"));
  }
  return out;
}
const stockFiles = (sub) => [...walk(fileURLToPath(new URL(sub, STOCK))).keys()];

/** A temp repo whose game lives in Game/ (a Godot project, or a Unity project when asked). */
function repo(engine = "godot", config = {}) {
  const root = makeTempDir("char-engine-");
  const game = join(root, "Game");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(
    join(root, ".playdreams", "config.json"),
    JSON.stringify({ engine, gameDir: "Game", gameDirMode: "subdir", ...config }),
  );
  mkdirSync(game, { recursive: true });
  if (engine === "godot") writeFileSync(join(game, "project.godot"), "config_version=5\n");
  else {
    mkdirSync(join(game, "Assets"), { recursive: true });
    mkdirSync(join(game, "ProjectSettings"), { recursive: true });
    writeFileSync(
      join(game, "ProjectSettings", "ProjectVersion.txt"),
      "m_EditorVersion: 6000.7.0f1\n",
    );
    mkdirSync(join(game, "Packages"), { recursive: true });
  }
  return { root, game };
}
const outsideGame = (root) => new Map([...walk(root)].filter(([rel]) => !rel.startsWith("Game/")));

test("a dry run lists every addon file and writes nothing", () => {
  const { root } = repo();
  const before = walk(root);
  const r = installEngine({ root, dryRun: true });
  assert.equal(r.status, "pass");
  assert.equal(r.engine, "godot");
  assert.deepEqual(
    r.files.map((f) => f.rel).sort(),
    stockFiles("godot/addons/playdreams_characters/").sort(),
  );
  assert(r.files.every((f) => f.action === "create"));
  assert.deepEqual(walk(root), before, "a dry run writes nothing");
});

test("check is absent before install, install copies the addon, and a second install is a no-op", () => {
  const { root, game } = repo();
  assert.equal(checkEngine({ root }).status, "absent");
  const first = installEngine({ root });
  assert.equal(first.status, "pass");
  const addon = walk(join(game, GODOT_ADDON));
  for (const rel of stockFiles("godot/addons/playdreams_characters/"))
    assert.equal(
      addon.get(rel),
      readFileSync(new URL(`godot/addons/playdreams_characters/${rel}`, STOCK)).toString("base64"),
    );
  assert.equal(checkEngine({ root }).status, "pass");
  const snapshot = walk(game);
  const second = installEngine({ root });
  assert.equal(second.status, "pass");
  assert(
    second.files.every((f) => f.action === "same"),
    JSON.stringify(second.files),
  );
  assert.deepEqual(walk(game), snapshot, "idempotent: the second install changes no byte");
});

test("an edited installed file is kept without --force and replaced with it", () => {
  const { root, game } = repo();
  installEngine({ root });
  const file = join(game, GODOT_ADDON, "character_import.gd");
  writeFileSync(file, "# my local edit\n");
  const kept = installEngine({ root });
  assert.equal(kept.files.find((f) => f.rel === "character_import.gd").action, "kept");
  assert.equal(readFileSync(file, "utf8"), "# my local edit\n");
  assert.equal(checkEngine({ root }).status, "fail", "check reports the drift");
  const forced = installEngine({ root, force: true });
  assert.equal(forced.files.find((f) => f.rel === "character_import.gd").action, "overwrite");
  assert.notEqual(readFileSync(file, "utf8"), "# my local edit\n");
  assert.equal(checkEngine({ root }).status, "pass");
});

test("a file the installer wrote earlier and the user did not edit is updated", () => {
  const { root, game } = repo();
  installEngine({ root });
  // Simulate an older install: rewrite the stamp so the recorded bytes match an old file on disk.
  const file = join(game, GODOT_ADDON, "eye_atlas.gd");
  writeFileSync(file, "# older stock\n");
  const stampPath = join(game, GODOT_ADDON, ".playdreams-install.json");
  const stamp = JSON.parse(readFileSync(stampPath, "utf8"));
  stamp.files["eye_atlas.gd"] = createHash("sha256").update("# older stock\n").digest("hex");
  writeFileSync(stampPath, JSON.stringify(stamp));
  const r = installEngine({ root });
  assert.equal(r.files.find((f) => f.rel === "eye_atlas.gd").action, "update");
  assert.notEqual(readFileSync(file, "utf8"), "# older stock\n");
});

test("a new Godot import script asks for a Reimport, and a game with an old one is recognised", async () => {
  const { root, game } = repo();
  const said = [];
  const io = { log: (l) => said.push(l), error: (l) => said.push(l) };
  const install = async (...more) => {
    said.length = 0;
    await main(["install", ...more], { root, io });
    return said.join("\n");
  };
  assert.equal(oldGodotImporter(root), false, "not installed");
  assert.doesNotMatch(await install(), /Reimport/, "a first install has nothing to import again");
  assert.equal(oldGodotImporter(root), false);

  const file = join(game, GODOT_ADDON, "character_import.gd");
  const stampPath = join(game, GODOT_ADDON, ".playdreams-install.json");
  writeFileSync(file, "# older stock\n");
  assert.equal(oldGodotImporter(root), true);
  assert.match(await install(), /edited character_import\.gd was kept.*ask Claude/);
  const stamp = JSON.parse(readFileSync(stampPath, "utf8"));
  stamp.files["character_import.gd"] = createHash("sha256").update("# older stock\n").digest("hex");
  writeFileSync(stampPath, JSON.stringify(stamp));
  assert.doesNotMatch(await install("--dry-run"), /click Reimport/);
  assert.match(await install(), /click Reimport, or ask Claude to do it/);
  assert.equal(oldGodotImporter(root), false);
  assert.doesNotMatch(await install(), /Reimport/);
  assert.equal(oldGodotImporter(join(root, "nowhere")), false, "never throws");
});

test("other line endings are no edit, in every Godot and Unity file; a real edit is kept", async () => {
  const crlf = (bytes) => Buffer.from(bytes.toString("utf8").replaceAll("\n", "\r\n"));
  for (const [engine, folder] of [
    ["godot", GODOT_ADDON],
    ["unity", UNITY_PKG],
  ]) {
    const { root, game } = repo(engine);
    installEngine({ root });
    const target = join(game, folder);
    const stampPath = join(target, ".playdreams-install.json");
    const files = installEngine({ root }).files.map((f) => f.rel);
    const actions = (...args) =>
      new Set(installEngine({ root, ...args[0] }).files.map((f) => f.action));
    // A checkout with core.autocrlf.
    for (const rel of files)
      writeFileSync(join(target, rel), crlf(readFileSync(join(target, rel))));
    assert.equal(checkEngine({ root }).status, "pass", engine);
    assert.deepEqual([...actions()], ["same"], engine);
    if (engine === "godot") assert.equal(oldGodotImporter(root), false);

    // An earlier version, unedited, with the stamp of its LF or its CRLF bytes and either on disk.
    const old = Buffer.from("# older stock\n# second line\n");
    for (const disk of [old, crlf(old)])
      for (const stamped of [old, crlf(old)]) {
        const stamp = JSON.parse(readFileSync(stampPath, "utf8"));
        for (const rel of files) {
          writeFileSync(join(target, rel), disk);
          stamp.files[rel] = createHash("sha256").update(stamped).digest("hex");
        }
        writeFileSync(stampPath, JSON.stringify(stamp));
        if (engine === "godot") assert.equal(oldGodotImporter(root), true);
        assert.deepEqual([...actions()], ["update"], engine);
        assert.equal(checkEngine({ root }).status, "pass");
        const now = readFileSync(join(target, files[0]));
        assert.equal(now.includes("\r\n"), disk !== old, "the game's line endings stay");
      }

    const edited = Buffer.concat([readFileSync(join(target, files[0])), Buffer.from("# mine\r\n")]);
    writeFileSync(join(target, files[0]), edited);
    assert.deepEqual([...actions()].sort(), ["kept", "same"], engine);
    assert.deepEqual(readFileSync(join(target, files[0])), edited);
  }
});

test("nothing is written outside the game dir", () => {
  const { root } = repo();
  const before = outsideGame(root);
  installEngine({ root });
  installEngine({ root, force: true });
  assert.deepEqual(outsideGame(root), before);
});

test("a game dir outside the repo, or a Unity project outside the game dir, is refused", () => {
  const { root } = repo("godot", { gameDir: "../escape" });
  const before = walk(join(root, ".."));
  const r = installEngine({ root });
  assert.equal(r.status, "fail");
  assert.match(r.reason, /outside/);
  assert.deepEqual(walk(join(root, "..")), before);
  const unity = repo("unity", { unityProjectDir: "Other" });
  mkdirSync(join(unity.root, "Other", "Assets"), { recursive: true });
  const u = installEngine({ root: unity.root });
  assert.equal(u.status, "fail");
  assert.match(u.reason, /outside/);
  assert.equal(existsSync(join(unity.root, "Other", "Packages")), false);
});

test("no engine project in the game dir is absent, and a web project is refused", () => {
  const empty = repo();
  const r = installEngine({ root: empty.root, engine: "unity" });
  assert.equal(r.status, "absent");
  const web = repo("web");
  assert.notEqual(installEngine({ root: web.root }).status, "pass");
  assert.equal(existsSync(join(web.game, "addons")), false);
});

test("Unity: the package installs as an embedded package, and its Editor metas carry path GUIDs", () => {
  const { root, game } = repo("unity");
  assert.equal(checkEngine({ root }).status, "absent");
  const r = installEngine({ root });
  assert.equal(r.status, "pass");
  assert.equal(r.engine, "unity");
  const pkg = JSON.parse(readFileSync(join(game, UNITY_PKG, "package.json"), "utf8"));
  assert.equal(pkg.name, PACKAGE_NAME);
  assert.equal(pkg.version, "1.0.0");
  assert.equal(pkg.unity, "6000.0");
  assert.equal(pkg.dependencies["com.unity.nuget.newtonsoft-json"], "3.2.2");
  assert.match(pkg.dependencies["com.unity.cloud.gltfast"], /^\d+\.\d+\.\d+$/);
  for (const rel of ["Editor/CharacterImporter.cs", "Editor/PlayDreams.Characters.Editor.asmdef"]) {
    const meta = readFileSync(join(game, UNITY_PKG, `${rel}.meta`), "utf8");
    const guid = packageGuid(rel);
    assert.match(guid, /^[a-f0-9]{32}$/);
    assert.equal(guid, packageGuid(rel), "stable across calls");
    assert.match(meta, new RegExp(`^guid: ${guid}$`, "m"));
  }
  assert.notEqual(packageGuid("Editor/CharacterImporter.cs"), packageGuid("Editor/x.cs"));
  assert.equal(checkEngine({ root }).status, "pass");
});

test("the CLI prints one verdict line and exits with the verdict code", async () => {
  const { root } = repo();
  const out = [];
  const io = { log: (s) => out.push(s), error: (s) => out.push(s) };
  assert.equal(await main(["check"], { root, io }), EXIT.absent);
  assert.equal(await main(["install", "--dry-run"], { root, io }), EXIT.pass);
  assert(
    out.some((s) => /character_import\.gd/.test(s)),
    "the dry run lists files",
  );
  assert.equal(await main(["install"], { root, io }), EXIT.pass);
  assert.equal(await main(["check"], { root, io }), EXIT.pass);
  assert.match(out.at(-1), /^\[characters-engine\] .* PASS:/);
  assert.equal(await main(["bogus"], { root, io }), EXIT.fail);
});
