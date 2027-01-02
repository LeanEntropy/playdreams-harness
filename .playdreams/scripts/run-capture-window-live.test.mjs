// @policy-exempt: starts a real Godot; copies the autoloads into a fixture, no repo-wide rule
// LIVE Godot proof that a capture keeps its window out of the owner's way and at the asked size.
// Opt-in like the other live proofs (lib/godot-live-testkit.mjs): PD_GODOT_LIVE=1 and GODOT_BIN.
import assert from "node:assert/strict";
import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { spawn } from "./lib/env-child.mjs";
import { liveGodot } from "./lib/godot-live-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { repoRoot } from "./paths.mjs";
import { decodePng } from "./png-codec.mjs";
import { runCapture } from "./run-capture.mjs";
import { runShot } from "./run-capture-shot.mjs";

const { bin: BIN, skip } = liveGodot();

// Prints the handle of each Godot main window seen VISIBLE and touching the desktop, until killed.
const WATCH = `
Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices;
public class W { delegate bool P(IntPtr h, IntPtr l);
[DllImport("user32.dll")] static extern bool EnumWindows(P p, IntPtr l);
[DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
[DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
[DllImport("user32.dll")] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
[DllImport("user32.dll")] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
public static bool Seen(string title) { bool hit = false; EnumWindows((h, l) => {
  var c = new StringBuilder(64); GetClassName(h, c, 64); if (c.ToString() != "Engine") return true;
  var t = new StringBuilder(256); GetWindowText(h, t, 256);
  if (t.ToString().StartsWith(title) && IsWindowVisible(h)) hit = true; return true; }, IntPtr.Zero); return hit; } }
"@
"ready"
while ($true) { if ([W]::Seen("TITLE")) { "visible" }; Start-Sleep -Milliseconds 10 }
`;

function fixture(name, mode = 0) {
  const dir = makeTempDir("capture-window-");
  const autoloads = path.join(repoRoot(import.meta.url), "autoloads");
  for (const f of readdirSync(autoloads).filter((n) => n.endsWith(".gd")))
    cpSync(path.join(autoloads, f), path.join(dir, "autoloads", f), { recursive: true });
  mkdirSync(path.join(dir, "screenshots", "shots"), { recursive: true });
  writeFileSync(
    path.join(dir, "project.godot"),
    `config_version=5\n\n[application]\nconfig/name="${name}"\nrun/main_scene="res://main.tscn"\n\n[autoload]\nScreenshot="*res://autoloads/screenshot.gd"\n\n[display]\nwindow/size/mode=${mode}\n\n[rendering]\nrenderer/rendering_method="gl_compatibility"\n`,
  );
  writeFileSync(
    path.join(dir, "main.gd"),
    "extends Node2D\n\n\nfunc _draw() -> void:\n\tdraw_rect(Rect2(0, 0, 9000, 9000), Color(0.8, 0.1, 0.1))\n\tdraw_rect(Rect2(40, 40, 100, 100), Color(0.1, 0.8, 0.1))\n",
  );
  writeFileSync(
    path.join(dir, "main.tscn"),
    '[gd_scene load_steps=2 format=3]\n\n[ext_resource type="Script" path="res://main.gd" id="1"]\n\n[node name="Main" type="Node2D"]\nscript = ExtResource("1")\n',
  );
  return dir;
}

const label = (dir, width, height) =>
  runCapture({
    godotBin: BIN,
    projectDir: dir,
    scene: "res://main.tscn",
    label: "shot",
    afterFrames: 20,
    width,
    height,
    timeoutMs: 60_000,
  });

function assertPicture(file, width, height) {
  const p = decodePng(readFileSync(file));
  assert.deepEqual([p.width, p.height], [width, height]);
  const at = (x, y) => [...p.data.subarray((y * p.width + x) * 4, (y * p.width + x) * 4 + 3)];
  assert.ok(at(60, 60)[1] > 150, `the green square is drawn: ${at(60, 60)}`);
  assert.ok(at(width - 5, height - 5)[0] > 150, "and the background reaches the far corner");
}

test("Windows: neither a normal nor a taller-than-screen capture shows its window", {
  skip: skip || (process.platform !== "win32" && "the window is only started hidden on Windows"),
}, async () => {
  const title = `T6Hidden${process.pid}`;
  const dir = fixture(title);
  const watch = spawn("powershell", ["-NoProfile", "-Command", "-"], { stdio: "pipe" });
  let seen = "";
  watch.stdout.on("data", (d) => {
    seen += d;
  });
  try {
    watch.stdin.end(`${WATCH.replace("TITLE", title)}\n`);
    for (let i = 0; i < 300 && !seen.includes("ready"); i++)
      await new Promise((r) => setTimeout(r, 100));
    assert.match(seen, /ready/, "the watcher started");
    for (const [w, h] of [
      [640, 400],
      [1290, 2796],
    ]) {
      const r = await label(dir, w, h);
      assert.equal(r.status, "ok", JSON.stringify(r));
      assertPicture(path.join(dir, r.pngPath), w, h);
      assert.doesNotMatch(seen, /visible/, `${w}x${h} stayed hidden`);
    }
  } finally {
    watch.kill();
  }
});

for (const [mode, name] of [
  [2, "maximised"],
  [3, "fullscreen"],
])
  test(`a project that starts ${name} is captured at the asked size, by label and by named shot`, {
    skip,
  }, async () => {
    const dir = fixture("T6Mode", mode);
    const r = await label(dir, 640, 400);
    assert.equal(r.status, "ok", JSON.stringify(r));
    assertPicture(path.join(dir, r.pngPath), 640, 400);
    const outPath = path.join(dir, "screenshots", "shots", "s.png");
    const shot = { id: "s", scene: "res://main.tscn", frames: 5, fps: 30, seed: 1 };
    const s = await runShot({
      godotBin: BIN,
      projectDir: dir,
      resolved: { ...shot, viewport: { width: 640, height: 400 } },
      outPath,
      runId: "r1",
      timeoutMs: 60_000,
    });
    assert.equal(s.status, "ok", JSON.stringify(s));
    assertPicture(outPath, 640, 400);
  });
