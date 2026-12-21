// Helper seeds (capture_flow.gd & co.) exist only for the HARNESS screenshot.gd, which preloads
// them by a relative path. A project that keeps its own screenshot.gd was still handed all three
// in its game dir: unused clutter, and harness files inside a self-contained game folder.
import assert from "node:assert/strict";
import { test } from "node:test";
import { hashContent, install } from "./install-into.mjs";
import { helperInUse } from "./lib/helper-seeds.mjs";

const SHOT = "autoloads/screenshot.gd";
const HELPERS = [
  "autoloads/capture_flow.gd",
  "autoloads/capture_rects.gd",
  "autoloads/feature_markers.gd",
];
const STOCK_SHOT =
  'extends Node\nconst CaptureFlow := preload("capture_flow.gd")\nconst CaptureRects := preload("capture_rects.gd")\nconst FeatureMarkers := preload("feature_markers.gd")\n';
const PG = "target/Game/project.godot";

function memFs(extra = {}) {
  const files = {
    ".playdreams/template-manifest.json": JSON.stringify({
      managed: { files: [SHOT, ...HELPERS], directories: [] },
    }),
    [SHOT]: STOCK_SHOT,
    ...Object.fromEntries(HELPERS.map((h) => [h, "extends RefCounted\n"])),
    ...extra,
  };
  const norm = (p) => p.replaceAll("\\", "/").replace(/^\.\//, "");
  return {
    _f: files,
    readFileSync: (p) => {
      const k = norm(p);
      if (k in files) return files[k];
      throw new Error(`ENOENT ${k}`);
    },
    existsSync: (p) => norm(p) in files,
    mkdirSync: () => {},
    writeFileSync: (p, c) => {
      files[norm(p)] = c;
    },
    readdirSync: () => [],
  };
}
const run = (fsLike) =>
  install({ fsLike, sourceRoot: ".", targetRoot: "target", gameDir: "Game", engine: "godot" });
const base = (p) => p.split("/").pop();

test("helperInUse: absent anchor installs the harness copy; present anchor must reference it", () => {
  const helper = "autoloads/capture_flow.gd";
  assert.equal(helperInUse({ helperRel: helper, anchorText: null }), true);
  assert.equal(helperInUse({ helperRel: helper, anchorText: null, anchorDeclined: true }), false);
  assert.equal(helperInUse({ helperRel: helper, anchorText: STOCK_SHOT }), true);
  assert.equal(helperInUse({ helperRel: helper, anchorText: "extends Node\n" }), false);
});

test("install: the harness screenshot.gd gets its helpers beside it", () => {
  const fsLike = memFs({ [PG]: "[application]\n" });
  const report = run(fsLike);
  assert.ok(`target/Game/${SHOT}` in fsLike._f);
  for (const h of HELPERS) assert.ok(`target/Game/${h}` in fsLike._f, `${h} installed`);
  assert.deepEqual(report.unusedHelpers, []);
});

test("install: a project's OWN screenshot.gd (same name, moved) gets no helpers in the game dir", () => {
  // The incident shape: Screenshot registered at autoload/screenshot.gd, the game's own script.
  const pg = '[autoload]\n\nScreenshot="*res://autoload/screenshot.gd"\n';
  const own = "extends Node\n# the game's own capture, no harness helpers\n";
  const fsLike = memFs({ [PG]: pg, "target/Game/autoload/screenshot.gd": own });
  const report = run(fsLike);
  assert.equal(fsLike._f["target/Game/autoload/screenshot.gd"], own, "the game's script is kept");
  for (const h of HELPERS) {
    assert.ok(!(`target/Game/autoload/${base(h)}` in fsLike._f), `${base(h)} not in the game dir`);
    assert.ok(!(`target/Game/${h}` in fsLike._f), `${base(h)} not at the manifest path either`);
  }
  assert.deepEqual(report.unusedHelpers.map(base), HELPERS.map(base));
});

test("install: a project's own Screenshot under ANOTHER file name gets no helpers", () => {
  const pg = '[autoload]\n\nScreenshot="*res://tools/shot.gd"\n';
  const fsLike = memFs({ [PG]: pg, "target/Game/tools/shot.gd": "# own capture\n" });
  const report = run(fsLike);
  for (const h of HELPERS) {
    assert.ok(!(`target/Game/tools/${base(h)}` in fsLike._f));
    assert.ok(!(`target/Game/${h}` in fsLike._f));
  }
  assert.equal(report.unusedHelpers.length, HELPERS.length);
});

test("install: a project screenshot.gd that DOES reference a helper still gets that helper", () => {
  const pg = '[autoload]\n\nScreenshot="*res://autoload/screenshot.gd"\n';
  const own = 'extends Node\nconst CaptureFlow := preload("capture_flow.gd")\n';
  const fsLike = memFs({ [PG]: pg, "target/Game/autoload/screenshot.gd": own });
  const report = run(fsLike);
  assert.ok("target/Game/autoload/capture_flow.gd" in fsLike._f, "the referenced one ships");
  assert.ok(!("target/Game/autoload/capture_rects.gd" in fsLike._f), "the others do not");
  assert.deepEqual(report.unusedHelpers.map(base), ["capture_rects.gd", "feature_markers.gd"]);
});

test("install: an OLD stock screenshot.gd (pre-helpers) is refreshed AND gets its helpers", () => {
  const old = "extends Node\n# an older stock copy, before the helpers existed\n";
  const fsLike = memFs({
    [PG]: "[application]\n",
    ".playdreams/seed-hashes.json": JSON.stringify({ [SHOT]: [hashContent(old)] }),
    [`target/Game/${SHOT}`]: old,
  });
  const report = run(fsLike);
  assert.equal(fsLike._f[`target/Game/${SHOT}`], STOCK_SHOT, "stale stock is refreshed");
  for (const h of HELPERS) assert.ok(`target/Game/${h}` in fsLike._f, `${h} installed`);
  assert.deepEqual(report.unusedHelpers, []);
});
