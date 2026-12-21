// Dependent files are applied as a group: a new stock importer of a file the update keeps at the
// project's version (sidecar'd) is held back with it when the kept version lacks what it imports —
// the field case: a new gallery.js importing mountProjectAssets from a project-owned project-assets.js.
import assert from "node:assert/strict";
import { test } from "node:test";
import { hashContent, install, SEED_HASHES_PATH, STOCK_HASHES_PATH } from "../install-into.mjs";

process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";

const DIR = ".playdreams/scripts/sprite-studio-assets";
const GALLERY = `${DIR}/gallery.js`;
const ASSETS = `${DIR}/project-assets.js`;
const OTHER = `${DIR}/other.js`;
const GALLERY_V1 = "export function gallery() {}\n";
const GALLERY_V2 =
  'import { mountProjectAssets } from "./project-assets.js";\nexport function gallery() { mountProjectAssets(); }\n';
const ASSETS_V2 = "export async function mountProjectAssets() {}\n";
const MINE = 'import fs from "node:fs";\nexport function provider() { return fs; }\n';

function mockFs(extra = {}) {
  const files = {
    ".playdreams/template-manifest.json": JSON.stringify({
      managed: { files: [GALLERY, ASSETS, OTHER], directories: [] },
    }),
    [SEED_HASHES_PATH]: JSON.stringify({}),
    [STOCK_HASHES_PATH]: JSON.stringify({
      [GALLERY]: [hashContent(GALLERY_V1), hashContent(GALLERY_V2)],
      [OTHER]: [hashContent("export const o = 1;\n"), hashContent("export const o = 2;\n")],
      // ASSETS is new upstream: no history, so the project's own file there reads unknown.
    }),
    [GALLERY]: GALLERY_V2,
    [ASSETS]: ASSETS_V2,
    [OTHER]: "export const o = 2;\n",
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
    rmSync: (p) => {
      delete files[norm(p)];
    },
  };
}

test("a new importer is held back with the kept dependency it cannot use", () => {
  const fsLike = mockFs({
    [`target/${GALLERY}`]: GALLERY_V1,
    [`target/${ASSETS}`]: MINE,
    [`target/${OTHER}`]: "export const o = 1;\n",
  });
  const report = install({ fsLike, sourceRoot: ".", targetRoot: "target" });
  assert.deepEqual(report.unknownManaged, [ASSETS], "the clashing dependency is kept");
  assert.equal(fsLike._f[`target/${ASSETS}`], MINE);
  assert.equal(fsLike._f[`target/${GALLERY}`], GALLERY_V1, "the importer stays at its old version");
  assert.equal(fsLike._f[`target/${GALLERY}.harness-new`], GALLERY_V2, "its new one is a sidecar");
  assert.ok(!report.copied.includes(GALLERY) && !report.refreshed.includes(GALLERY));
  assert.deepEqual(report.heldWithDependency, [
    { file: GALLERY, dependsOn: [ASSETS], missing: [`mountProjectAssets (${ASSETS})`] },
  ]);
  assert.equal(fsLike._f[`target/${OTHER}`], "export const o = 2;\n", "unrelated files still land");
});

test("a held group resolved by hand (sidecars deleted) leaves no sidecar on the next update", () => {
  const fsLike = mockFs({
    [`target/${GALLERY}`]: GALLERY_V1,
    [`target/${ASSETS}`]: MINE,
    [`target/${OTHER}`]: "export const o = 1;\n",
  });
  install({ fsLike, sourceRoot: ".", targetRoot: "target" });
  const rec = JSON.parse(fsLike._f["target/.playdreams/install-base/manifest.json"]);
  assert.equal(rec.pending[GALLERY], hashContent(GALLERY_V2), "held row: upstream bytes pending");
  assert.equal(rec.pending[ASSETS], hashContent(ASSETS_V2));
  // The project merges by hand: takes the new gallery, gives its own assets file the export.
  fsLike._f[`target/${GALLERY}`] = GALLERY_V2;
  fsLike._f[`target/${ASSETS}`] = `${MINE}${ASSETS_V2}`;
  delete fsLike._f[`target/${GALLERY}.harness-new`];
  delete fsLike._f[`target/${ASSETS}.harness-new`];
  const report = install({ fsLike, sourceRoot: ".", targetRoot: "target" });
  assert.deepEqual(report.handResolved, [GALLERY, ASSETS]);
  assert.ok(!(`target/${GALLERY}.harness-new` in fsLike._f));
  assert.ok(
    !(`target/${ASSETS}.harness-new` in fsLike._f),
    "the hand-merged dependency is settled",
  );
  assert.ok(report.keptLocal.includes(ASSETS));
  assert.equal(fsLike._f[`target/${ASSETS}`], `${MINE}${ASSETS_V2}`);
});

test("a dry run says it WOULD record hand-resolved files, and records nothing", () => {
  const fsLike = mockFs({
    [`target/${GALLERY}`]: GALLERY_V1,
    [`target/${ASSETS}`]: MINE,
  });
  install({ fsLike, sourceRoot: ".", targetRoot: "target" });
  const before = fsLike._f["target/.playdreams/install-base/manifest.json"];
  delete fsLike._f[`target/${GALLERY}.harness-new`];
  const logged = [];
  const orig = console.log;
  console.log = (...a) => logged.push(a.join(" "));
  try {
    install({ fsLike, sourceRoot: ".", targetRoot: "target", dryRun: true });
  } finally {
    console.log = orig;
  }
  const text = logged.join("\n");
  assert.match(text, /\[update\] would record 1 hand-resolved file\(s\) \(sidecar gone\):/);
  assert.doesNotMatch(text, /\] recorded \d+ hand-resolved/);
  assert.equal(
    fsLike._f["target/.playdreams/install-base/manifest.json"],
    before,
    "no record write",
  );
});

test("an importer whose kept dependency still provides the import is written", () => {
  const fsLike = mockFs({
    [`target/${GALLERY}`]: GALLERY_V1,
    [`target/${ASSETS}`]: `${ASSETS_V2}export const mine = 1;\n`,
  });
  const report = install({ fsLike, sourceRoot: ".", targetRoot: "target" });
  assert.deepEqual(report.unknownManaged, [ASSETS]);
  assert.equal(fsLike._f[`target/${GALLERY}`], GALLERY_V2);
  assert.deepEqual(report.heldWithDependency, []);
});

test("a dry run reports the held group and writes nothing", () => {
  const fsLike = mockFs({ [`target/${GALLERY}`]: GALLERY_V1, [`target/${ASSETS}`]: MINE });
  const report = install({ fsLike, sourceRoot: ".", targetRoot: "target", dryRun: true });
  assert.equal(report.heldWithDependency.length, 1);
  assert.ok(!(`target/${GALLERY}.harness-new` in fsLike._f));
  assert.equal(fsLike._f[`target/${GALLERY}`], GALLERY_V1);
});
