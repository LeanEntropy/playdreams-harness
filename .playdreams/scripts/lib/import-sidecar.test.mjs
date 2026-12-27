// The repair of the sidecars older versions broke: only ours, and never a user's settings.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { renderFor } from "../jen-import-presets.mjs";
import { runGodotImport } from "./godot-import.mjs";
import { brokenSidecar, repairSidecars } from "./import-sidecar.mjs";
import { makeTempDir } from "./test-tmp.mjs";

// Byte for byte what the old writer produced for art/projectiles/arrow.png.
const OLD_PARAMS = `
compress/mode=2
compress/high_quality=false
compress/lossy_quality=0.7
compress/hdr_compression=1
compress/normal_map=0
compress/channel_pack=0
mipmaps/generate=true
mipmaps/limit=-1
roughness/mode=0
roughness/src_normal=""
process/fix_alpha_border=false
process/premult_alpha=false
process/normal_map_invert_y=false
process/hdr_as_srgb=false
process/hdr_clamp_exposure=false
process/size_limit=2048
detect_3d/compress_to=1
svg/scale=1
editor/scale_with_editor_scale=false
editor/convert_colors_with_editor_theme=false
`;
const REL = "art/projectiles/arrow.png";
const old = (params = OLD_PARAMS, src = REL) =>
  `[remap]\n\nimporter="texture"\ntype="CompressedTexture2D"\npath="${src}"\n\n[params]\n${params}`;
const GODOTS = `[remap]\n\nimporter="texture"\ntype="CompressedTexture2D"\nuid="uid://b"\npath="res://.godot/imported/arrow.png-a0e4.ctex"\n\n[deps]\n\nsource_file="res://${REL}"\n\n[params]\n${OLD_PARAMS}`;

function project(text, rel = REL) {
  const dir = makeTempDir("pd-sidecar-");
  const file = path.join(dir, `${rel}.import`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(path.join(dir, "project.godot"), "config_version=5\n");
  writeFileSync(file, text);
  return { dir, read: () => readFileSync(file, "utf8") };
}

test("untouched old output gets its corrected preset (CRLF checkouts too)", () => {
  for (const text of [old(), old().replaceAll("\n", "\r\n"), old(OLD_PARAMS, `C:/g/${REL}`)]) {
    const p = project(text);
    assert.deepEqual(repairSidecars(p.dir, { render: renderFor }), [`${REL}.import`]);
    assert.equal(p.read(), renderFor(REL));
    assert.match(p.read(), /^compress\/mode=0$/m);
    assert.deepEqual(repairSidecars(p.dir, { render: renderFor }), []);
  }
});

test("params the user edited are kept: only the bad line goes", () => {
  const edited = OLD_PARAMS.replace("size_limit=2048", "size_limit=512");
  const p = project(old(edited));
  repairSidecars(p.dir, { render: renderFor });
  assert.equal(p.read(), old(edited).replace(/^path=.*\n/m, ""));
});

test("without the art tools the bad line still goes", () => {
  const p = project(old());
  repairSidecars(p.dir);
  assert.equal(p.read(), old().replace(/^path=.*\n/m, ""));
});

test("a sidecar that is not our old output is never touched", () => {
  const withUid = old().replace("path=", 'uid="uid://x"\npath=');
  for (const text of [GODOTS, withUid, old(OLD_PARAMS, "art/other.png"), "[remap]\n", ""]) {
    assert.equal(brokenSidecar(text, `${REL}.import`), null);
    const p = project(text);
    assert.deepEqual(repairSidecars(p.dir, { render: renderFor }), []);
    assert.equal(p.read(), text);
  }
});

test("the shared import pass repairs before it starts Godot", async () => {
  const p = project(old());
  let atSpawn = "";
  const r = await runGodotImport({
    godotBin: "godot",
    projectDir: p.dir,
    statusFn: () => ({ missing: [] }),
    spawnFn: () => {
      atSpawn = p.read();
      const c = new EventEmitter();
      c.stdout = new EventEmitter();
      c.stderr = new EventEmitter();
      setTimeout(() => c.emit("close", 0), 0);
      return c;
    },
  });
  assert.equal(r.ok, true);
  assert.equal(atSpawn, renderFor(REL));
});
