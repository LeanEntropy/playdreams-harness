import assert from "node:assert/strict";
import fs, { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  detectEngine,
  findNestedEngineProjects,
  isSupportedEngine,
  locateGame,
} from "./engine-detect.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

// Minimal in-memory fs: { "<path>": "<content>" }. Dirs inferred from path prefixes.
function fakeFs(files) {
  const norm = (p) =>
    String(p)
      .replace(/[\\/]+/g, "/")
      .replace(/\/+$/, "");
  const map = new Map(Object.entries(files).map(([k, v]) => [norm(k), v]));
  return {
    existsSync: (p) => {
      const n = norm(p);
      if (map.has(n)) return true;
      for (const k of map.keys()) if (k.startsWith(n + "/")) return true;
      return false;
    },
    readFileSync: (p) => {
      const n = norm(p);
      if (map.has(n)) return map.get(n);
      throw new Error("ENOENT " + n);
    },
    readdirSync: (p) => {
      const n = norm(p);
      const names = new Set();
      for (const k of map.keys())
        if (k.startsWith(n + "/")) names.add(k.slice(n.length + 1).split("/")[0]);
      return [...names];
    },
  };
}

test("detects Godot 4.x from project.godot (config_version=5 + features)", () => {
  const fs = fakeFs({
    "/game/project.godot":
      'config_version=5\n\n[application]\nconfig/features=PackedStringArray("4.6", "Forward Plus")',
  });
  const r = detectEngine(fs, "/game");
  assert.equal(r.engine, "godot");
  assert.equal(r.version, "4.6");
  assert.equal(r.confidence, "high");
  assert.ok(r.markers.includes("project.godot"));
});

test("detects Godot 3.x from config_version=4 when no features version", () => {
  const fs = fakeFs({ "/g/project.godot": "config_version=4\n" });
  assert.equal(detectEngine(fs, "/g").version, "3.x");
});

test("detects Unity 6 from ProjectVersion.txt + Assets/", () => {
  const fs = fakeFs({
    "/u/ProjectSettings/ProjectVersion.txt":
      "m_EditorVersion: 6000.0.23f1\nm_EditorVersionWithRevision: 6000.0.23f1 (abc)",
    "/u/Assets/Game.cs": "",
  });
  const r = detectEngine(fs, "/u");
  assert.equal(r.engine, "unity");
  assert.equal(r.version, "6");
  assert.ok(r.markers.includes("Assets/"));
});

// Forward engine versions plan, Task 4: every Unity editor version normalises (no 6000-only match).
const unityAt = (ev) =>
  detectEngine(
    fakeFs({
      "/u/ProjectSettings/ProjectVersion.txt": `m_EditorVersion: ${ev}`,
      "/u/Assets/a.cs": "",
    }),
    "/u",
  );

test("detects Unity 7 (7000.*) with its editor version and minor", () => {
  const r = unityAt("7000.0.1f1");
  assert.equal(r.version, "7");
  assert.equal(r.editorVersion, "7000.0.1f1");
  assert.equal(r.minor, "7.0");
});

test("detects a Unity 6 minor (6000.7.*) as version 6, minor 6.7", () => {
  const r = unityAt("6000.7.1f1");
  assert.equal(r.version, "6");
  assert.equal(r.minor, "6.7");
});

test("detects a year-versioned Unity (2022.*) as legacy-2022", () => {
  assert.equal(unityAt("2022.3.10f1").version, "legacy-2022");
});

test("detects Unreal from a *.uproject file", () => {
  const fs = fakeFs({ "/ue/MyGame.uproject": "{}", "/ue/Source/x.cpp": "" });
  const r = detectEngine(fs, "/ue");
  assert.equal(r.engine, "unreal");
  assert.ok(r.markers.some((m) => m.endsWith(".uproject")));
});

test("unknown when no engine markers", () => {
  const fs = fakeFs({ "/x/README.md": "hello", "/x/src/index.js": "" });
  assert.equal(detectEngine(fs, "/x").engine, "unknown");
});

test("isSupportedEngine: godot/unity yes; unreal/unknown no", () => {
  assert.equal(isSupportedEngine("godot"), true);
  assert.equal(isSupportedEngine("unity"), true);
  assert.equal(isSupportedEngine("unreal"), false);
  assert.equal(isSupportedEngine("unknown"), false);
});

// ── nested game projects (an existing repo whose game sits in a subdir) ──────────

const GODOT = 'config_version=5\nconfig/features=PackedStringArray("4.7")';
const UNITY_VER = "m_EditorVersion: 6000.0.1f1";
const PHASER = JSON.stringify({ dependencies: { phaser: "^4.0.0" } });

test("locateGame: a root marker wins — repo-root", () => {
  const fs = fakeFs({ "/r/project.godot": GODOT, "/r/sub/project.godot": GODOT });
  const loc = locateGame(fs, "/r");
  assert.equal(loc.mode, "repo-root");
  assert.equal(loc.gameDir, ".");
  assert.equal(loc.detection.engine, "godot");
});

test("locateGame: one Godot project one level down — subdir", () => {
  const fs = fakeFs({ "/r/README.md": "", "/r/game/project.godot": GODOT });
  const loc = locateGame(fs, "/r");
  assert.equal(loc.mode, "subdir");
  assert.equal(loc.gameDir, "game");
  assert.equal(loc.detection.engine, "godot");
});

test("locateGame: Unity and web projects two levels down are found", () => {
  const unity = fakeFs({
    "/r/client/unity/ProjectSettings/ProjectVersion.txt": UNITY_VER,
    "/r/client/unity/Assets/a.cs": "",
  });
  assert.deepEqual(
    [locateGame(unity, "/r").mode, locateGame(unity, "/r").gameDir],
    ["subdir", "client/unity"],
  );
  const web = fakeFs({ "/r/apps/game/package.json": PHASER });
  assert.equal(locateGame(web, "/r").gameDir, "apps/game");
  assert.equal(locateGame(web, "/r").detection.engine, "web");
});

test("locateGame: several candidates — ambiguous, never a guess", () => {
  const fs = fakeFs({ "/r/a/project.godot": GODOT, "/r/b/project.godot": GODOT });
  const loc = locateGame(fs, "/r");
  assert.equal(loc.mode, "ambiguous");
  assert.equal(loc.gameDir, undefined);
  assert.deepEqual(
    loc.candidates.map((c) => c.dir),
    ["a", "b"],
  );
});

test("locateGame: an engine filter narrows the candidates", () => {
  const fs = fakeFs({ "/r/g/project.godot": GODOT, "/r/w/package.json": PHASER });
  assert.equal(locateGame(fs, "/r").mode, "ambiguous");
  assert.equal(locateGame(fs, "/r", { engine: "web" }).gameDir, "w");
});

test("locateGame: nothing anywhere — none", () => {
  assert.equal(locateGame(fakeFs({ "/r/README.md": "" }), "/r").mode, "none");
});

test("findNestedEngineProjects: skips dependency, VCS, dot, harness and worktree dirs, and depth > 2", () => {
  const fs = fakeFs({
    "/r/node_modules/x/package.json": PHASER,
    "/r/.git/x/project.godot": GODOT,
    "/r/.worktrees/w/project.godot": GODOT,
    "/r/.claude/worktrees/w/project.godot": GODOT,
    "/r/_bmad/x/project.godot": GODOT,
    "/r/harness-dev/x/project.godot": GODOT,
    "/r/worktrees/w/project.godot": GODOT,
    "/r/a/b/c/project.godot": GODOT,
  });
  assert.deepEqual(findNestedEngineProjects(fs, "/r"), []);
});

test("findNestedEngineProjects: does not descend into a found project", () => {
  const fs = fakeFs({ "/r/g/project.godot": GODOT, "/r/g/demo/project.godot": GODOT });
  assert.deepEqual(
    findNestedEngineProjects(fs, "/r").map((c) => c.dir),
    ["g"],
  );
});

// ── a JS release tree beside the game (release/<id>, js-release-builds.mjs) ──

function releaseTree(root, sourceRel, id) {
  const put = (rel, body) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), body);
  };
  const game = JSON.stringify({ dependencies: { phaser: "^4" } });
  put(`${sourceRel}/package.json`, game);
  put(`release/${id}/release.json`, "{}");
  // The copy a running (or interrupted) build holds is a complete game project.
  put(`release/${id}/builds/.tmp-1-ab/game/package.json`, game);
  put(`release/${id}/builds/web-1/site/index.html`, "<!doctype html>");
  put(
    `release/${id}/mobile/package.json`,
    JSON.stringify({ dependencies: { "@capacitor/core": "9.2.0" } }),
  );
  put(`release/${id}/mobile/www/index.html`, "<!doctype html>");
}

for (const [layout, source] of [
  ["a single game in its own folder", "Game"],
  ["a prototypes workspace", "prototypes/my-game"],
])
  test(`release/ does not change the detected engine or game folder: ${layout}`, () => {
    const root = makeTempDir("detect-release-");
    releaseTree(root, source, "my-game");
    assert.equal(detectEngine(fs, root).engine, "unknown", "the root itself is not a game");
    assert.deepEqual(
      findNestedEngineProjects(fs, root).map((p) => p.dir),
      [source],
    );
    const found = locateGame(fs, root);
    assert.deepEqual(
      [found.mode, found.gameDir, found.detection.engine],
      ["subdir", source, "web"],
    );
  });
