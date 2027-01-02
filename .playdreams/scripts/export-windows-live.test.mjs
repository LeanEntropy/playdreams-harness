// LIVE Godot proof of the Windows builds, on a tiny project made here (never a game project). Opt-in and
// Windows only: PD_GODOT_LIVE=1 and GODOT_BIN. Unasked it SKIPS; asked without an engine it FAILS.
//
//   PD_GODOT_LIVE=1 GODOT_BIN=<godot.exe> node --test .playdreams/scripts/export-windows-live.test.mjs
//
// "official": Godot's own export templates. This is the proof that counts; it is SKIPPED, naming the
//   missing files, while the templates for this Godot version are not installed.
// "stand-in": the Godot editor program used as the template. A real export and a real start of the
//   harness side, but no proof about the official templates.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { addPreset, buildRelease } from "./export-windows.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import { liveGodot } from "./lib/godot-live-testkit.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { startCheck } from "./lib/windows-build.mjs";
import { windowsTemplate } from "./lib/windows-preset.mjs";
import { SCOPE_STATE } from "./paths.mjs";
import { declareNoExternalArt } from "./placeholder-attest.mjs";
import { emptyLedger, writeLedger } from "./placeholder-ledger.mjs";
import { detectCapabilities } from "./preflight.mjs";

const live = liveGodot();
const skip = live.skip || (process.platform !== "win32" && "Windows only");
const SMOKE = fileURLToPath(new URL("./export-smoke.mjs", import.meta.url));

function officialSkip() {
  if (skip) return skip;
  const caps = detectCapabilities({ env: { ...process.env, GODOT_BIN: live.bin } });
  const { exportTemplatesDir: templatesDir, godotVersion: version } = caps;
  const missing = ["debug", "release"]
    .map((mode) => windowsTemplate({ mode, templatesDir, version }))
    .find((t) => !t.ok);
  return missing ? `NOT PROVED: ${missing.reason}` : false;
}

const OK = 'extends Node2D\n\nfunc _ready() -> void:\n\tprint("tiny game ready")\n';
const BROKEN = `${OK}\tvar nothing = null\n\tnothing.boom()\n`;

function project(standIn) {
  const dir = makeTempDir("pd-windows-live-");
  const put = (rel, text) => {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), text);
  };
  put(
    "project.godot",
    'config_version=5\n\n[application]\nconfig/name="Tiny Game"\nconfig/version="1.2"\nrun/main_scene="res://main.tscn"\n\n[rendering]\nrenderer/rendering_method="gl_compatibility"\n',
  );
  put(
    "main.tscn",
    '[gd_scene load_steps=2 format=3]\n\n[ext_resource type="Script" path="res://main.gd" id="1"]\n\n[node name="Main" type="Node2D"]\nscript = ExtResource("1")\n',
  );
  put("main.gd", OK);
  put(SCOPE_STATE, JSON.stringify({ targets: ["windows"] }));
  const ledger = emptyLedger();
  declareNoExternalArt(ledger, { reason: "a test project with no art", by: "test" });
  writeLedger(dir, ledger);
  assert.match(addPreset(dir).line, /added the preset "Windows Desktop"/);
  const presets = path.join(dir, "export_presets.cfg");
  if (standIn) {
    // The windowed program, not the console one, as an official template is.
    const windowed = live.bin.replace(/_console(\.exe)$/i, "$1");
    const bin = JSON.stringify(existsSync(windowed) ? windowed : live.bin);
    const text = readFileSync(presets, "utf8");
    put(
      "export_presets.cfg",
      `${text}custom_template/debug=${bin}\ncustom_template/release=${bin}\n`,
    );
  }
  return { dir, put, presets };
}

function smoke(dir, extraEnv = {}) {
  const r = spawnSync(process.execPath, [SMOKE, dir], {
    cwd: dir,
    encoding: "utf8",
    env: spawnEnvForTests({
      ...process.env,
      GODOT_BIN: live.bin,
      HARNESS_TELEMETRY: "none",
      GIT_CEILING_DIRECTORIES: path.dirname(dir),
      ...extraEnv,
    }),
  });
  const json = r.stdout.slice(0, r.stdout.lastIndexOf("\n}") + 2); // the verdict line may follow
  assert.ok(json, r.stderr);
  return { code: r.status, row: JSON.parse(json).results[0], stderr: r.stderr };
}

async function release(dir) {
  const lines = [];
  const v = await buildRelease(
    { track: "production" },
    {
      root: dir,
      project: dir,
      env: { ...process.env, GODOT_BIN: live.bin },
      log: (m) => lines.push(m),
    },
  );
  const zip = lines.join("\n").match(/^(.+\.zip)$/m)?.[1];
  return { ...v, zip, log: lines.join("\n") };
}

for (const [kind, why] of [
  ["official", officialSkip()],
  ["stand-in", skip],
]) {
  const standIn = kind === "stand-in";

  test(`${kind}: debug check, release, and a start from the .zip unpacked by Windows itself`, {
    skip: why,
  }, async () => {
    const p = project(standIn);
    const debug = smoke(p.dir);
    assert.equal(debug.code, 0, debug.stderr);
    assert.equal(debug.row.label, "debug build, not for players");
    assert.match(readFileSync(debug.row.start.log, "utf8"), /tiny game ready/);

    const r = await release(p.dir);
    assert.equal(r.status, "pass", `${r.reason}\n${r.log}`);
    const elsewhere = makeTempDir("pd-windows-unzipped-");
    const tar = path.join(process.env.SystemRoot, "System32", "tar.exe");
    const un = spawnSync(tar, ["-xf", r.zip, "-C", elsewhere], { encoding: "utf8" });
    assert.equal(un.status, 0, un.stderr);
    const logFile = path.join(elsewhere, "start.log");
    const start = await startCheck({
      dir: elsewhere,
      exeName: "Tiny Game.exe",
      arch: "x86_64",
      logFile,
    });
    assert.equal(start.status, "pass", start.reason);
    assert.match(readFileSync(logFile, "utf8"), /tiny game ready/);
  });

  test(`${kind}: a script error at start fails the debug check; the release .zip is kept, with a warning`, {
    skip: why,
  }, async () => {
    const p = project(standIn);
    assert.equal(smoke(p.dir).code, 0);
    p.put("main.gd", BROKEN);
    const debug = smoke(p.dir);
    assert.equal(debug.code, 1);
    assert.match(debug.row.reason, /at start: SCRIPT ERROR/);
    p.put("main.gd", OK);
    assert.equal(smoke(p.dir).code, 0);
    p.put("main.gd", BROKEN);
    const r = await release(p.dir);
    assert.equal(r.status, "pass", r.reason);
    assert.match(r.log, /WARNING: .*at start: SCRIPT ERROR/);
    assert.equal(existsSync(r.zip), true);
  });

  test(`${kind}: a pack inside the program builds, starts and passes the same checks`, {
    skip: why || (standIn && "the editor program has no room for a pack; official templates do"),
  }, async () => {
    const p = project(standIn);
    const text = readFileSync(p.presets, "utf8").replace("embed_pck=false", "embed_pck=true");
    p.put("export_presets.cfg", text);
    const debug = smoke(p.dir);
    assert.equal(debug.code, 0, debug.stderr);
    assert.equal(existsSync(path.join(p.dir, ".export/windows/debug/dbg.pck")), false);
    const r = await release(p.dir);
    assert.equal(r.status, "pass", `${r.reason}\n${r.log}`);
  });
}

test("no templates: nothing is built, the missing file and version are named, an old build is no proof", {
  skip,
}, () => {
  const p = project(false);
  const old = path.join(p.dir, ".export/windows/debug/dbg.exe");
  p.put(".export/windows/debug/dbg.exe", "MZ");
  const r = smoke(p.dir, { GODOT_EXPORT_TEMPLATES: makeTempDir("pd-no-templates-") });
  assert.equal(r.code, 2, "not proved, never a pass");
  assert.match(r.row.reason, /windows_debug_x86_64\.exe for Godot \d+\.\d+/);
  rmSync(old);
});
