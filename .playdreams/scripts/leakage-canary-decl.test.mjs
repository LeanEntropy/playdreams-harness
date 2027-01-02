// leakage-canary-decl — the declaration-harvest half. These tests pin what `candidates` extracts and
// what `STOPLIST` drops, so the selection/fragment tests in leakage-canary.test.mjs stand on a known
// harvest. Engine growth (C#/Unity YAML) is tested here too.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { candidates, STOPLIST, walkSource } from "./leakage-canary-decl.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

test("Godot declared names and file stems are harvested; engine vocabulary is stop-listed", () => {
  const root = makeTempDir("terms-gd-");
  mkdirSync(join(root, "scripts"), { recursive: true });
  mkdirSync(join(root, "scenes"), { recursive: true });
  writeFileSync(
    join(root, "scripts/board_layout.gd"),
    "class_name BoardLayout\nextends Node\n\nsignal tile_cleared\nfunc _ready():\n\tpass\n",
  );
  writeFileSync(join(root, "scenes/main.tscn"), '[node name="AcmeTray" type="Node2D"]\n');
  const c = candidates(root);
  const keys = [...c.keys()];
  assert.ok(keys.includes("board layout"), "class_name and file stem");
  assert.equal(c.get("board layout").kinds.has("resource-class"), true);
  assert.ok(keys.includes("tile cleared"), "signal");
  assert.ok(keys.includes("acme tray"), "tscn node name");
  assert.ok(!keys.includes("ready"), "_ready is engine vocabulary, not a distinctive term");
  assert.ok(STOPLIST.has("node"));
  rmSync(root, { recursive: true, force: true });
});

test("C# and Unity YAML declarations are harvested; generic C# words are stop-listed", () => {
  const root = makeTempDir("terms-cs-");
  mkdirSync(join(root, "Assets/Prefabs"), { recursive: true });
  writeFileSync(
    join(root, "Assets/CanalLockBoard.cs"),
    "public class CanalLockBoard : MonoBehaviour {\n  [SerializeField] private int _lockSlots;\n  public void RouteBoatToDock(int i) {}\n}\n",
  );
  writeFileSync(
    join(root, "Assets/Prefabs/Road.prefab"),
    "MonoBehaviour:\n  m_Name: CanalSegment\n",
  );
  const c = candidates(root, { engine: "unity" });
  for (const k of ["canal lock board", "route boat to dock", "lock slots", "canal segment"])
    assert.ok(c.has(k), k);
  assert.equal(c.get("canal lock board").kinds.has("resource-class"), true);
  for (const w of ["void", "public", "monobehaviour", "gameobject", "serializefield", "awake"])
    assert.ok(STOPLIST.has(w), w);
  rmSync(root, { recursive: true, force: true });
});

test("walkSource skips VCS and engine build dirs but enumerates every file", () => {
  const root = makeTempDir("terms-walk-");
  mkdirSync(join(root, ".git"), { recursive: true });
  mkdirSync(join(root, ".godot"), { recursive: true });
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, ".git/HEAD"), "ref: x\n");
  writeFileSync(join(root, ".godot/cache"), "x\n");
  writeFileSync(join(root, "src/a.gd"), "extends Node\n");
  const files = walkSource(root).map((f) => f.replaceAll("\\", "/"));
  assert.ok(files.some((f) => f.endsWith("src/a.gd")));
  assert.ok(!files.some((f) => f.includes("/.git/")), "VCS skipped");
  assert.ok(!files.some((f) => f.includes("/.godot/")), "engine cache skipped");
  rmSync(root, { recursive: true, force: true });
});
