import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { run } from "./jen-prefab-to-figma.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

// Smallest valid PNG (1x1 transparent) so copyFileSync + png-size IHDR read work.
const PNG_1x1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

const GUID = "abcdef0123456789abcdef0123456789"; // hex so buildSpriteIndex indexes it

const PREFAB = `%YAML 1.1
%TAG !u! tag:unity3d.com,2011:
--- !u!1 &1000
GameObject:
  m_Component:
  - component: {fileID: 1001}
  - component: {fileID: 1002}
  m_Name: Btn_Demo
  m_IsActive: 1
--- !u!224 &1001
RectTransform:
  m_GameObject: {fileID: 1000}
  m_Children:
  - {fileID: 2001}
  m_Father: {fileID: 0}
  m_AnchorMin: {x: 0.5, y: 0.5}
  m_AnchorMax: {x: 0.5, y: 0.5}
  m_AnchoredPosition: {x: 0, y: 0}
  m_SizeDelta: {x: 200, y: 80}
  m_Pivot: {x: 0.5, y: 0.5}
--- !u!114 &1002
MonoBehaviour:
  m_GameObject: {fileID: 1000}
  m_Script: {fileID: 11500000, guid: fe87c0e1cc204ed48ad3b37840f39efc, type: 3}
  m_Color: {r: 1, g: 1, b: 1, a: 1}
  m_Sprite: {fileID: 21300000, guid: ${GUID}, type: 3}
  m_Type: 1
--- !u!1 &2000
GameObject:
  m_Component:
  - component: {fileID: 2001}
  - component: {fileID: 2002}
  m_Name: Label
  m_IsActive: 1
--- !u!224 &2001
RectTransform:
  m_GameObject: {fileID: 2000}
  m_Children: []
  m_Father: {fileID: 1001}
  m_AnchorMin: {x: 0, y: 0}
  m_AnchorMax: {x: 1, y: 1}
  m_AnchoredPosition: {x: 0, y: 0}
  m_SizeDelta: {x: 0, y: 0}
  m_Pivot: {x: 0.5, y: 0.5}
--- !u!114 &2002
MonoBehaviour:
  m_GameObject: {fileID: 2000}
  m_Script: {fileID: 11500000, guid: f4688fdb7df04437aeb418b961361dc5, type: 3}
  m_text: PLAY
  m_fontColor: {r: 1, g: 1, b: 1, a: 1}
  m_fontSize: 32
  m_HorizontalAlignment: 2
`;

test("run: prefab dir -> spec + plan + layered use_figma build script (no LLM, no flat PNG)", () => {
  const work = makeTempDir("p2f-");
  try {
    const buttons = join(work, "Buttons");
    mkdirSync(buttons, { recursive: true });
    writeFileSync(join(buttons, "Btn_Demo.prefab"), PREFAB);
    // A source sprite + its .meta (guid is what buildSpriteIndex indexes).
    writeFileSync(join(buttons, "bg.png"), PNG_1x1);
    writeFileSync(
      join(buttons, "bg.png.meta"),
      `fileFormatVersion: 2\nguid: ${GUID}\nspritePixelsToUnits: 100\nspriteBorder: {x: 10, y: 10, z: 10, w: 10}\n`,
    );

    const out = join(work, "out");
    const res = run({ _: [buttons], "no-composite": true, "emit-figma": true, out, pack: buttons });

    // Parsed one component, wrote spec + plan.
    assert.equal(res.components.length, 1);
    assert.equal(res.components[0].name, "Btn_Demo");
    assert.deepEqual(res.components[0].size, [200, 80]);
    assert.ok(existsSync(res.specPath));
    assert.ok(existsSync(res.planPath));
    assert.ok(res.buildFiles.length >= 1);

    // The emitted script builds REAL, layered, editable Figma nodes — NOT a flat image.
    const buildJs = readFileSync(res.buildFiles[0], "utf8");
    assert.match(buildJs, /use_figma/); // forward-verbatim header
    assert.match(buildJs, /createComponent/); // one component per prefab
    assert.match(buildJs, /createRectangle/); // an empty "bg" rect (filled later by upload_assets)
    assert.match(buildJs, /createText/); // LIVE, editable text layer
    assert.match(buildJs, /PLAY/); // the label's characters
    assert.doesNotMatch(buildJs, /IMAGE.*scaleMode/); // no baked screenshot fill in the passthrough

    // The plan carries one bg image layer per component + the text as live data.
    const plan = JSON.parse(readFileSync(res.planPath, "utf8"));
    assert.equal(plan.frames[0].bg, "Btn_Demo.png");
    assert.equal(plan.frames[0].texts[0].t, "PLAY");

    // The upload manifest lists the background for the (out-of-LLM) byte step.
    const manifest = JSON.parse(
      readFileSync(join(res.figmaBuildDir, "upload-manifest.json"), "utf8"),
    );
    assert.equal(manifest.entries[0].bg, "Btn_Demo.png");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
