import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { activeEngineMap } from "./ui-resolve.mjs";
import { detectUnityUiSystem, recordUnityUiSystem } from "./unity-ui-detect.mjs";

const CANVAS_PREFAB =
  "%YAML 1.1\n--- !u!1 &1\nGameObject:\n--- !u!223 &2\nCanvas:\n  m_RenderMode: 0\n";
const PLAIN_PREFAB = "%YAML 1.1\n--- !u!1 &1\nGameObject:\n--- !u!4 &2\nTransform:\n";

function project(files, config = { engine: "unity" }) {
  const root = makeTempDir("unity-ui-detect-");
  const all = { ".playdreams/config.json": `${JSON.stringify(config, null, 2)}\n`, ...files };
  for (const [rel, body] of Object.entries(all)) {
    const p = join(root, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, body);
  }
  return root;
}
const cfgOf = (root) => JSON.parse(readFileSync(join(root, ".playdreams/config.json"), "utf8"));

test("resolver: an unset Unity project resolves to UI Toolkit", () => {
  assert.equal(activeEngineMap("unity").uiSystem, "uitoolkit");
  assert.equal(activeEngineMap("unity", { unityUiSystem: "ugui" }).uiSystem, "ugui");
});

test("detect: Canvas prefab/scene → ugui; uxml/uss → uitoolkit; plain prefabs are no evidence", () => {
  const ugui = project({ "Assets/UI/Hud.prefab": CANVAS_PREFAB, "Assets/P.prefab": PLAIN_PREFAB });
  assert.equal(detectUnityUiSystem(ugui).system, "ugui");
  const uitk = project({ "Assets/UI/Hud.uxml": "<ui:UXML/>", "Assets/UI/Hud.uss": "" });
  assert.equal(detectUnityUiSystem(uitk).system, "uitoolkit");
  assert.equal(detectUnityUiSystem(project({ "Assets/P.prefab": PLAIN_PREFAB })).system, null);
});

test("detect: skips Library/Temp/obj and TMP samples; both systems → majority with a note, tie → unset", () => {
  const skipped = project({
    "Library/x.prefab": CANVAS_PREFAB,
    "Assets/TextMesh Pro/Examples/Scene.unity": CANVAS_PREFAB,
  });
  assert.equal(detectUnityUiSystem(skipped).system, null);
  const both = project({
    "Assets/A.prefab": CANVAS_PREFAB,
    "Assets/B.unity": CANVAS_PREFAB,
    "Assets/C.uxml": "",
  });
  const r = detectUnityUiSystem(both);
  assert.equal(r.system, "ugui");
  assert.match(r.note, /both UI systems present/);
  const tie = detectUnityUiSystem(
    project({ "Assets/A.prefab": CANVAS_PREFAB, "Assets/C.uxml": "" }),
  );
  assert.equal(tie.system, null);
  assert.match(tie.note, /tie/);
});

test("record: writes the detected system into config.json, honouring gameDir", () => {
  const root = project(
    { "Game/Assets/Menu.unity": CANVAS_PREFAB },
    { engine: "unity", gameDir: "Game" },
  );
  assert.deepEqual(recordUnityUiSystem({ targetRoot: root }), {
    status: "recorded",
    system: "ugui",
    note: null,
  });
  assert.equal(cfgOf(root).unityUiSystem, "ugui");
  assert.equal(cfgOf(root).gameDir, "Game");
});

test("record: never overwrites an explicit setting; no evidence and dry-run leave config untouched", () => {
  const explicit = project(
    { "Assets/Menu.unity": CANVAS_PREFAB },
    { engine: "unity", unityUiSystem: "uitoolkit" },
  );
  assert.equal(recordUnityUiSystem({ targetRoot: explicit }).status, "kept");
  assert.equal(cfgOf(explicit).unityUiSystem, "uitoolkit");

  const empty = project({ "Assets/P.prefab": PLAIN_PREFAB });
  assert.equal(recordUnityUiSystem({ targetRoot: empty }).status, "unset");
  assert.equal("unityUiSystem" in cfgOf(empty), false);

  const dry = project({ "Assets/Hud.uxml": "" });
  assert.equal(recordUnityUiSystem({ targetRoot: dry, dryRun: true }).status, "recorded");
  assert.equal("unityUiSystem" in cfgOf(dry), false);
});
