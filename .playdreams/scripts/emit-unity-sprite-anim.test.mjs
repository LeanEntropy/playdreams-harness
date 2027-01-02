import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  emitBuilderCs,
  emitOneShotCs,
  emitUnitySpriteAnim,
  pascalCase,
  writeFiles,
} from "./emit-unity-sprite-anim.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const CONTRACT = {
  version: 1,
  name: "boss_death",
  sheet: "boss_death.png",
  frameCount: 48,
  columns: 7,
  rows: 7,
  cellWidth: 260,
  cellHeight: 180,
  sheetWidth: 1820,
  sheetHeight: 1260,
  fps: 15,
  loop: false,
  pivot: { x: 0.5, y: 0.5 },
};

test("pascalCase makes a safe C# identifier", () => {
  assert.equal(pascalCase("boss_death"), "BossDeath");
  assert.equal(pascalCase("hunger-gibber loop"), "HungerGibberLoop");
  assert.equal(pascalCase("3d_dash"), "Clip3dDash", "a leading digit is not a valid identifier");
  assert.throws(() => pascalCase("___"), /no usable name/);
});

test("the builder wires the AnimationClip to SpriteRenderer.m_Sprite at the contract fps", () => {
  const cs = emitBuilderCs(CONTRACT);
  assert.match(cs, /class BuildSpriteAnimBossDeath/);
  assert.match(cs, /const float Fps = 15\.0f;/);
  assert.match(cs, /const bool Loop = false;/);
  assert.match(cs, /propertyName = "m_Sprite"/);
  assert.match(cs, /typeof\(SpriteRenderer\)/);
  assert.match(cs, /settings\.loopTime = Loop;/);
  assert.match(cs, /MenuItem\("PlayDreams\/Sprite Anim\/Build BossDeath"\)/);
});

test("the builder flips the row index — the sheet is top-left, Unity texture space is bottom-left", () => {
  const cs = emitBuilderCs(CONTRACT);
  assert.match(cs, /int y = \(Rows - 1 - row\) \* CellH;/);
  assert.match(cs, /new Rect\(col \* CellW, y, CellW, CellH\)/);
});

test("the builder uses the Unity 6 sprite data provider, not the deprecated spritesheet array", () => {
  const cs = emitBuilderCs(CONTRACT);
  assert.match(cs, /SpriteDataProviderFactories/);
  assert.match(cs, /ISpriteNameFileIdDataProvider/);
  assert.doesNotMatch(cs, /SpriteMetaData/, "the pre-2022 API would silently lose sprite names");
});

test("the builder is point-filtered and uncompressed so the matte's hard edge survives", () => {
  const cs = emitBuilderCs(CONTRACT);
  assert.match(cs, /filterMode = FilterMode\.Point;/);
  assert.match(cs, /mipmapEnabled = false;/);
  assert.match(cs, /alphaIsTransparency = true;/);
  assert.match(cs, /TextureImporterCompression\.Uncompressed/);
});

test("the emitter is deterministic — same contract in, byte-identical C# out", () => {
  assert.equal(emitBuilderCs(CONTRACT), emitBuilderCs({ ...CONTRACT }));
});

test("the runtime component covers ONLY the one-shot; looping is the Animator's job", () => {
  const cs = emitOneShotCs();
  assert.match(cs, /class SpriteOneShot/);
  assert.match(cs, /namespace PlayDreams/);
  assert.match(cs, /Destroy\(go, clipLength\)/);
  assert.match(cs, /offsetY/);
  assert.doesNotMatch(
    cs,
    /UnityEngine\.UI|Canvas/,
    "sprite animation is not UI — no UGUI is introduced",
  );
});

test("emitUnitySpriteAnim places both files under the Unity project and validates the contract", () => {
  const files = emitUnitySpriteAnim(CONTRACT, { unityDir: "/u" });
  const rels = files.map((f) => f.path.replaceAll("\\", "/"));
  assert.ok(rels.some((p) => p.endsWith("Assets/Editor/PlayDreams/BuildSpriteAnimBossDeath.cs")));
  assert.ok(rels.some((p) => p.endsWith("Assets/Scripts/PlayDreams/SpriteOneShot.cs")));
  assert.throws(() => emitUnitySpriteAnim({ name: "x" }), /contract missing frameCount/);
});

test("writeFiles never clobbers the hand-extendable runtime component", () => {
  const dir = makeTempDir("pd-unity-");
  writeFiles(emitUnitySpriteAnim(CONTRACT, { unityDir: dir }));
  const oneShot = join(dir, "Assets", "Scripts", "PlayDreams", "SpriteOneShot.cs");
  assert.ok(existsSync(oneShot));
  writeFileSync(oneShot, "// user edit");
  const written = writeFiles(emitUnitySpriteAnim(CONTRACT, { unityDir: dir }));
  assert.equal(readFileSync(oneShot, "utf8"), "// user edit");
  assert.equal(written.length, 1, "only the GENERATED builder is rewritten");
});
