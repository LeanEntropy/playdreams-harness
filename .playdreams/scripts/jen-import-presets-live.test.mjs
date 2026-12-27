// LIVE Godot proof that the sidecars import. Opt-in like the other live proofs: PD_GODOT_LIVE=1 and
// GODOT_BIN naming a Godot 4.6+ binary; unasked it SKIPS, asked without an engine it FAILS.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { writeImport } from "./jen-import-presets.mjs";
import { runGodotImport } from "./lib/godot-import.mjs";
import { liveGodot } from "./lib/godot-live-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";

const { bin: BIN, skip } = liveGodot();

function wav() {
  const n = 2205;
  const b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(22050, 24);
  b.writeUInt32LE(44100, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(i / 10) * 9000), 44 + i * 2);
  return b;
}

test("Godot imports the sidecars, a repaired one included, and honours the presets", {
  skip,
}, async () => {
  const dir = makeTempDir("pd-import-live-");
  const put = (rel, data) => {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), data);
    return path.join(dir, rel);
  };
  put("project.godot", 'config_version=5\n[application]\nconfig/name="t"\n');
  const png = encodePng({ width: 64, height: 64, data: Buffer.alloc(64 * 64 * 4, 200) });
  writeImport(put("art/projectiles/arrow.png", png));
  writeImport(put("art/pbr/rock_albedo.png", png));
  writeImport(put("music/theme.wav", wav()));
  put("art/old.png", png);
  put(
    "art/old.png.import",
    '[remap]\n\nimporter="texture"\ntype="CompressedTexture2D"\npath="art/old.png"\n\n[params]\n\ncompress/mode=0\n',
  );
  put(
    "t.gd",
    `extends SceneTree
func _init():
	for f in ["art/projectiles/arrow.png", "art/pbr/rock_albedo.png", "art/old.png"]:
		print(f, " mip=", load("res://" + f).get_image().has_mipmaps())
	print("loop=", load("res://music/theme.wav").loop_mode)
	quit()
`,
  );
  const r = await runGodotImport({ godotBin: BIN, projectDir: dir, timeoutMs: 180000 });
  assert.equal(r.ok, true, r.reason);
  const out = spawnSync(BIN, ["--headless", "--path", dir, "-s", "t.gd"], {
    encoding: "utf8",
    timeout: 120000,
    windowsHide: true,
  }).stdout;
  assert.match(out, /arrow\.png mip=false/);
  assert.match(out, /rock_albedo\.png mip=true/);
  assert.match(out, /old\.png mip=false/);
  assert.match(out, /loop=1/); // AudioStreamWAV.LOOP_FORWARD
  assert.match(readFileSync(path.join(dir, "art/old.png.import"), "utf8"), /^uid=/m);
});
