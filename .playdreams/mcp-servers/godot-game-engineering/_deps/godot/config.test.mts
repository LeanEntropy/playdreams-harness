// Tests for the Godot server's build discovery: no default version, the installed builds decide.
// TypeScript, run by Node's own type stripping (Node 22.18+):
//   node --test .playdreams/mcp-servers/godot-game-engineering/_deps/godot/config.test.mts
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import {
  getExportTemplatesPath,
  godotBuildFromVersionOutput,
  godotExecutableBuild,
  parseGodotBuildName,
  pickExportTemplates,
  pickGodotBuild,
  projectGodotMinor,
} from "./config.ts";

test("parseGodotBuildName reads a 4.8 console binary name", () => {
  assert.deepEqual(parseGodotBuildName("Godot_v4.8-stable_win64_console.exe"), {
    full: "4.8.stable",
    majorMinor: "4.8",
    nums: [4, 8, 0],
    console: true,
  });
});

test("parseGodotBuildName reads a 4.7.2 Windows binary name", () => {
  assert.deepEqual(parseGodotBuildName("Godot_v4.7.2-stable_win64.exe"), {
    full: "4.7.2.stable",
    majorMinor: "4.7",
    nums: [4, 7, 2],
    console: false,
  });
});

test("parseGodotBuildName reads a Linux binary name", () => {
  assert.deepEqual(parseGodotBuildName("Godot_v4.6.2-stable_linux.x86_64"), {
    full: "4.6.2.stable",
    majorMinor: "4.6",
    nums: [4, 6, 2],
    console: false,
  });
});

test("parseGodotBuildName reads a templates dir name", () => {
  assert.deepEqual(parseGodotBuildName("4.7.2.stable"), {
    full: "4.7.2.stable",
    majorMinor: "4.7",
    nums: [4, 7, 2],
    console: false,
  });
});

test("parseGodotBuildName refuses an unversioned or pre-release name", () => {
  assert.equal(parseGodotBuildName("godot.exe"), null);
  assert.equal(parseGodotBuildName("4.7-beta1"), null);
});

const NAMES = [
  "Godot_v4.6.2-stable_win64.exe",
  "Godot_v4.8-stable_win64_console.exe",
  "Godot_v4.7.2-stable_win64.exe",
];

test("pickGodotBuild prefers the project's minor", () => {
  assert.equal(pickGodotBuild(NAMES, "4.7"), "Godot_v4.7.2-stable_win64.exe");
});

test("pickGodotBuild takes the newest with no preference", () => {
  assert.equal(pickGodotBuild(NAMES, null), "Godot_v4.8-stable_win64_console.exe");
});

test("pickGodotBuild takes the newest when the preferred minor is not installed", () => {
  assert.equal(pickGodotBuild(NAMES, "4.9"), "Godot_v4.8-stable_win64_console.exe");
});

test("pickGodotBuild on nothing is null", () => {
  assert.equal(pickGodotBuild([], null), null);
  assert.equal(pickGodotBuild(["godot.exe"], null), null);
});

test("pickGodotBuild at equal version prefers the non-console build", () => {
  assert.equal(
    pickGodotBuild(["Godot_v4.8-stable_win64_console.exe", "Godot_v4.8-stable_win64.exe"], null),
    "Godot_v4.8-stable_win64.exe",
  );
});

test("projectGodotMinor reads config/features; no project.godot is null", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "godot-minor-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(projectGodotMinor(dir), null);
  fs.writeFileSync(
    path.join(dir, "project.godot"),
    'config_version=5\n\n[application]\n\nconfig/name="x"\nconfig/features=PackedStringArray("Forward Plus", "4.8")\n',
  );
  assert.equal(projectGodotMinor(dir), "4.8");
});

// N2 (Sol re-check 2026-12-20): templates must match the executable's FULL version when it is known
// (a 4.7.1 binary never gets 4.7.2 templates); the minor fallback is only for an unknown version.
function templatesFixture(t: test.TestContext, exeName: string, templateDirs: string[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "godot-tpl-"));
  const keys = ["GODOT_BIN", "GODOT_EDITOR_PATH", "APPDATA", "HOME"] as const;
  const saved = { cwd: process.cwd(), env: keys.map((k) => [k, process.env[k]] as const) };
  t.after(() => {
    process.chdir(saved.cwd);
    for (const [k, v] of saved.env) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const exe = path.join(dir, exeName);
  fs.writeFileSync(exe, "");
  for (const name of templateDirs) {
    fs.mkdirSync(path.join(dir, "export_templates", name), { recursive: true });
    fs.writeFileSync(path.join(dir, "export_templates", name, "web_release.zip"), "");
  }
  process.env.GODOT_BIN = exe;
  delete process.env.GODOT_EDITOR_PATH;
  // No user templates of this machine's: the user templates root is inside the fixture.
  process.env.APPDATA = dir;
  process.env.HOME = dir;
  process.chdir(dir);
  return dir;
}

test("getExportTemplatesPath: a 4.7.1 binary takes the 4.7.1 templates, not the newer 4.7.2", (t) => {
  const dir = templatesFixture(t, "Godot_v4.7.1-stable_win64.exe", ["4.7.1.stable", "4.7.2.stable"]);
  assert.equal(getExportTemplatesPath(), path.join(dir, "export_templates", "4.7.1.stable"));
});

test("getExportTemplatesPath: a 4.7.1 binary with only 4.7.2 templates finds none", (t) => {
  templatesFixture(t, "Godot_v4.7.1-stable_win64.exe", ["4.7.2.stable"]);
  assert.equal(getExportTemplatesPath(), null);
});

test("godotBuildFromVersionOutput reads a stable --version line; a pre-release is null", () => {
  assert.equal(godotBuildFromVersionOutput("4.7.1.stable.official.6b1d9928d\n")?.full, "4.7.1.stable");
  assert.equal(godotBuildFromVersionOutput("4.8.stable.official.abc")?.full, "4.8.stable");
  assert.equal(godotBuildFromVersionOutput("4.8.rc2.official.abc"), null);
  assert.equal(godotBuildFromVersionOutput(""), null);
});

test("godotExecutableBuild: an unversioned name is probed; a failing probe is unknown", () => {
  assert.equal(godotExecutableBuild("/usr/bin/godot", () => "4.7.1.stable.official.x")?.full, "4.7.1.stable");
  const boom = () => {
    throw new Error("not runnable");
  };
  assert.equal(godotExecutableBuild("/usr/bin/godot", boom), null);
  const never = () => assert.fail("a versioned file name needs no probe");
  assert.equal(godotExecutableBuild("Godot_v4.8-stable_linux.x86_64", never)?.full, "4.8.stable");
});

test("pickExportTemplates: exact release when known, the project's minor only when unknown", () => {
  const names = ["4.7.1.stable", "4.7.2.stable", "4.8.stable"];
  const b471 = parseGodotBuildName("4.7.1.stable");
  assert.equal(pickExportTemplates(names, b471, "4.8"), "4.7.1.stable");
  assert.equal(pickExportTemplates(["4.7.2.stable"], b471, "4.7"), null);
  assert.equal(pickExportTemplates(names, null, "4.7"), "4.7.2.stable");
  assert.equal(pickExportTemplates(names, null, null), "4.8.stable");
});
