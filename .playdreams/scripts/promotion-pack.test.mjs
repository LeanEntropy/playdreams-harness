// .playdreams/scripts/promotion-pack.test.mjs
// Unit tests for the PURE / file-only parts of promotion-pack.mjs — no Playwright,
// no browser, no build. The Playwright-dependent runtime evidence (state samples,
// captures) is exercised only by a real manual run (see the design notes), never here.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  bestEffortGitCommit,
  buildAssetsSection,
  buildPackJson,
  copyBriefOrStub,
  copyStyleCardIfPresent,
  copyTestsReference,
  copyTuningVerbatim,
  defaultOutDir,
  listPackContents,
  prepareOutDir,
  resolveFramework,
  resolvePrototypeDir,
  scanSharedAssetReferences,
  stampApproved,
  writeAcceptanceCriteriaStub,
  writeMechanicsSpecStub,
  writePackJsonAtomic,
  writeReadme,
} from "./promotion-pack.mjs";
import { indexPath } from "./prototype-registry.mjs";

function makeRoot() {
  return makeTempDir("promotion-pack-");
}

// A minimal synthetic prototype: package.json (phaser dep), index.html, src/config/tuning.ts,
// tests/smoke.spec.ts. `withAssetRef` adds a source file referencing a shared asset.
function seedPrototype(
  root,
  id,
  { withAssetRef = false, withBrief = false, withStyleCard = false } = {},
) {
  const dir = join(root, "prototypes", id);
  mkdirSync(join(dir, "src", "config"), { recursive: true });
  mkdirSync(join(dir, "src", "render"), { recursive: true });
  mkdirSync(join(dir, "tests"), { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: id, dependencies: { phaser: "^4.2.0" } }, null, 2),
  );
  writeFileSync(join(dir, "index.html"), "<!doctype html><html><body></body></html>\n");
  writeFileSync(
    join(dir, "src", "config", "tuning.ts"),
    "export const TUNING = { player: { radius: 26 } } as const;\n",
  );
  writeFileSync(
    join(dir, "tests", "smoke.spec.ts"),
    "import { test } from '@playwright/test';\ntest('boots', () => {});\n",
  );
  if (withAssetRef) {
    writeFileSync(
      join(dir, "src", "render", "textures.ts"),
      'const url = new URL("../../../../shared/assets/placeholder-shapes/circle-16.png", import.meta.url).href;\n',
    );
  }
  if (withBrief) writeFileSync(join(dir, "brief.md"), "Hook: orbit and collect.\n");
  if (withStyleCard)
    writeFileSync(join(dir, "style-card.json"), JSON.stringify({ schemaVersion: 1 }, null, 2));
  return dir;
}

function seedRegistryEntry(root, id, framework = "phaser") {
  mkdirSync(join(root, "prototypes"), { recursive: true });
  const index = {
    schemaVersion: 1,
    active: id,
    prototypes: {
      [id]: {
        id,
        name: id,
        framework,
        dir: `prototypes/${id}`,
        createdAt: "2026-07-03T00:00:00.000Z",
        status: "active",
        keywords: [],
        milestones: [],
        promotedTo: null,
      },
    },
  };
  writeFileSync(indexPath(root), `${JSON.stringify(index, null, 2)}\n`);
}

function seedSharedAssetPack(root, { withManifestEntry = true } = {}) {
  const packDir = join(root, "shared", "assets", "placeholder-shapes");
  mkdirSync(packDir, { recursive: true });
  writeFileSync(join(packDir, "circle-16.png"), "not-a-real-png-but-fine-for-copy-tests");
  if (withManifestEntry) {
    writeFileSync(
      join(packDir, "manifest.json"),
      JSON.stringify(
        {
          schemaVersion: 1,
          pack: "placeholder-shapes",
          assets: [
            {
              file: "circle-16.png",
              kind: "sprite",
              source: "generated",
              license: "CC0",
              origin: "generate.mjs",
              createdAt: "2026-07-03T00:00:00.000Z",
            },
          ],
        },
        null,
        2,
      ),
    );
  }
}

// ---- resolvePrototypeDir / resolveFramework ----

test("resolvePrototypeDir: --dir override wins; else resolves via the registry; errors when neither works", () => {
  const root = makeRoot();
  try {
    seedPrototype(root, "demo");
    seedRegistryEntry(root, "demo");

    assert.equal(resolvePrototypeDir({ root, id: "demo" }), join(root, "prototypes", "demo"));
    assert.equal(
      resolvePrototypeDir({ root, dirOverride: join(root, "elsewhere") }),
      join(root, "elsewhere"),
    );
    assert.throws(
      () => resolvePrototypeDir({ root, id: "no-such-id" }),
      /no such prototype in the registry/,
    );
    assert.throws(() => resolvePrototypeDir({ root }), /need --id or --dir/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("resolveFramework: prefers the registry entry, falls back to package.json deps, errors when neither resolves", () => {
  const root = makeRoot();
  try {
    const dir = seedPrototype(root, "demo");
    seedRegistryEntry(root, "demo", "phaser");
    assert.equal(resolveFramework({ root, id: "demo", prototypeDir: dir }), "phaser");

    // no registry entry (id undefined / not found) -> falls back to package.json deps
    assert.equal(resolveFramework({ root, id: undefined, prototypeDir: dir }), "phaser");

    const threeDir = join(root, "prototypes", "three-one");
    mkdirSync(threeDir, { recursive: true });
    writeFileSync(
      join(threeDir, "package.json"),
      JSON.stringify({ dependencies: { three: "^0.170.0" } }),
    );
    assert.equal(resolveFramework({ root, id: undefined, prototypeDir: threeDir }), "three");

    const emptyDir = join(root, "prototypes", "empty");
    mkdirSync(emptyDir, { recursive: true });
    writeFileSync(join(emptyDir, "package.json"), JSON.stringify({}));
    assert.throws(
      () => resolveFramework({ root, id: undefined, prototypeDir: emptyDir }),
      /cannot determine framework/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---- prepareOutDir (refuse-without-force) ----

test("prepareOutDir: refuses an existing pack without --force, --force clears and recreates", () => {
  const root = makeRoot();
  try {
    const dir = seedPrototype(root, "demo");
    const outDir = defaultOutDir(dir);
    prepareOutDir(outDir);
    writeFileSync(join(outDir, "stale.txt"), "old\n");
    assert.ok(existsSync(outDir));

    assert.throws(() => prepareOutDir(outDir), /already exists/);
    assert.ok(existsSync(join(outDir, "stale.txt"))); // refusal leaves it untouched

    prepareOutDir(outDir, { force: true });
    assert.equal(existsSync(join(outDir, "stale.txt")), false); // force clears stale content
    assert.ok(existsSync(outDir));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("prepareOutDir: an APPROVED pack refuses regeneration even with --force", () => {
  const root = makeRoot();
  try {
    const dir = seedPrototype(root, "demo");
    const outDir = defaultOutDir(dir);
    prepareOutDir(outDir);
    writeFileSync(
      join(outDir, "pack.json"),
      JSON.stringify({ schemaVersion: 1, approved: true, approvedAt: "2026-07-04T00:00:00Z" }),
    );

    assert.throws(
      () => prepareOutDir(outDir, { force: true }),
      /APPROVED.*refusing to regenerate/s,
    );
    assert.ok(existsSync(join(outDir, "pack.json"))); // untouched

    // unapproved pack.json still regenerates under force
    writeFileSync(join(outDir, "pack.json"), JSON.stringify({ schemaVersion: 1, approved: false }));
    prepareOutDir(outDir, { force: true });
    assert.equal(existsSync(join(outDir, "pack.json")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("prepareOutDir: --force over AUTHORED (non-stub) specs warns; stubs stay silent", () => {
  const root = makeRoot();
  try {
    const dir = seedPrototype(root, "demo");
    const outDir = defaultOutDir(dir);

    prepareOutDir(outDir);
    writeFileSync(
      join(outDir, "mechanics-spec.md"),
      "# Mechanics\nreal authored content, no marker\n",
    );
    writeFileSync(
      join(outDir, "acceptance-criteria.md"),
      "<!-- AUTHORED BY A DISPATCH — do not consume ... -->\nstub\n",
    );
    const warnings = [];
    prepareOutDir(outDir, { force: true, warn: (m) => warnings.push(m) });
    assert.equal(warnings.length, 1); // only the authored one warns
    assert.match(warnings[0], /AUTHORED mechanics-spec\.md/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---- brief / style-card copy-vs-stub ----

test("copyBriefOrStub: copies brief.md when present, writes a one-line stub when absent", () => {
  const root = makeRoot();
  try {
    const withBrief = seedPrototype(root, "with-brief", { withBrief: true });
    const outA = join(root, "out-a");
    mkdirSync(outA, { recursive: true });
    const rA = copyBriefOrStub(withBrief, outA);
    assert.equal(rA.present, true);
    assert.match(readFileSync(join(outA, "brief.md"), "utf8"), /orbit and collect/);

    const noBrief = seedPrototype(root, "no-brief");
    const outB = join(root, "out-b");
    mkdirSync(outB, { recursive: true });
    const rB = copyBriefOrStub(noBrief, outB);
    assert.equal(rB.present, false);
    assert.match(readFileSync(join(outB, "brief.md"), "utf8"), /no brief was written/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("copyStyleCardIfPresent: copies when present, present:false + no file when absent", () => {
  const root = makeRoot();
  try {
    const withCard = seedPrototype(root, "with-card", { withStyleCard: true });
    const outA = join(root, "out-a");
    mkdirSync(outA, { recursive: true });
    assert.deepEqual(copyStyleCardIfPresent(withCard, outA), { present: true });
    assert.ok(existsSync(join(outA, "style-card.json")));

    const noCard = seedPrototype(root, "no-card");
    const outB = join(root, "out-b");
    mkdirSync(outB, { recursive: true });
    assert.deepEqual(copyStyleCardIfPresent(noCard, outB), { present: false });
    assert.equal(existsSync(join(outB, "style-card.json")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---- tuning.ts / tests-reference ----

test("copyTuningVerbatim: byte-identical copy, throws clearly when missing", () => {
  const root = makeRoot();
  try {
    const dir = seedPrototype(root, "demo");
    const outDir = join(root, "out");
    mkdirSync(outDir, { recursive: true });
    copyTuningVerbatim(dir, outDir);
    assert.equal(
      readFileSync(join(outDir, "tuning.ts"), "utf8"),
      readFileSync(join(dir, "src", "config", "tuning.ts"), "utf8"),
    );

    const noTuning = join(root, "prototypes", "no-tuning");
    mkdirSync(noTuning, { recursive: true });
    assert.throws(() => copyTuningVerbatim(noTuning, outDir), /tuning\.ts not found/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("copyTestsReference: copies smoke.spec.ts under tests-reference/, throws when missing", () => {
  const root = makeRoot();
  try {
    const dir = seedPrototype(root, "demo");
    const outDir = join(root, "out");
    mkdirSync(outDir, { recursive: true });
    copyTestsReference(dir, outDir);
    assert.ok(existsSync(join(outDir, "tests-reference", "smoke.spec.ts")));

    const noTests = join(root, "prototypes", "no-tests");
    mkdirSync(noTests, { recursive: true });
    assert.throws(() => copyTestsReference(noTests, outDir), /smoke\.spec\.ts not found/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---- shared-asset reference scanning + copy ----

test("scanSharedAssetReferences: finds shared/assets/<pack>/<file> refs, dedupes, sorted", () => {
  const root = makeRoot();
  try {
    const dir = seedPrototype(root, "with-ref", { withAssetRef: true });
    const refs = scanSharedAssetReferences(dir);
    assert.deepEqual(refs, [{ pack: "placeholder-shapes", file: "circle-16.png" }]);

    const noRefDir = seedPrototype(root, "no-ref");
    assert.deepEqual(scanSharedAssetReferences(noRefDir), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("buildAssetsSection: no references -> README noting procedural-only assets", () => {
  const root = makeRoot();
  try {
    const dir = seedPrototype(root, "no-ref");
    const outDir = join(root, "out");
    mkdirSync(outDir, { recursive: true });
    const result = buildAssetsSection({ root, prototypeDir: dir, outDir });
    assert.deepEqual(result.referenced, []);
    assert.match(readFileSync(join(outDir, "assets", "README.md"), "utf8"), /procedural/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("buildAssetsSection: copies the referenced file + writes an aggregated provenance.json from the pack manifest", () => {
  const root = makeRoot();
  try {
    const dir = seedPrototype(root, "with-ref", { withAssetRef: true });
    seedSharedAssetPack(root);
    const outDir = join(root, "out");
    mkdirSync(outDir, { recursive: true });

    const result = buildAssetsSection({ root, prototypeDir: dir, outDir });
    assert.deepEqual(result.referenced, [{ pack: "placeholder-shapes", file: "circle-16.png" }]);
    assert.ok(existsSync(join(outDir, "assets", "placeholder-shapes", "circle-16.png")));

    const provenance = JSON.parse(readFileSync(join(outDir, "assets", "provenance.json"), "utf8"));
    assert.equal(provenance.schemaVersion, 1);
    assert.equal(provenance.assets.length, 1);
    assert.equal(provenance.assets[0].pack, "placeholder-shapes");
    assert.equal(provenance.assets[0].file, "circle-16.png");
    assert.equal(provenance.assets[0].license, "CC0");
    assert.equal(provenance.assets[0].source, "generated");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("buildAssetsSection: errors when a referenced asset has no manifest entry (missing manifest.json AND missing entry)", () => {
  const root = makeRoot();
  try {
    const dir = seedPrototype(root, "with-ref", { withAssetRef: true });
    const outDir = join(root, "out");
    mkdirSync(outDir, { recursive: true });

    // no manifest.json at all
    assert.throws(
      () => buildAssetsSection({ root, prototypeDir: dir, outDir }),
      /has no manifest\.json/,
    );

    // manifest.json exists but lacks the referenced file's entry
    seedSharedAssetPack(root, { withManifestEntry: false });
    writeFileSync(
      join(root, "shared", "assets", "placeholder-shapes", "manifest.json"),
      JSON.stringify({ schemaVersion: 1, pack: "placeholder-shapes", assets: [] }, null, 2),
    );
    assert.throws(
      () => buildAssetsSection({ root, prototypeDir: dir, outDir: join(root, "out2") }),
      /has no entry in/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---- stub docs ----

test("writeMechanicsSpecStub / writeAcceptanceCriteriaStub / writeReadme: write the expected marker + section outline", () => {
  const root = makeRoot();
  try {
    const outDir = join(root, "out");
    mkdirSync(outDir, { recursive: true });
    writeMechanicsSpecStub(outDir);
    writeAcceptanceCriteriaStub(outDir);
    writeReadme(outDir);

    const mechanics = readFileSync(join(outDir, "mechanics-spec.md"), "utf8");
    assert.match(mechanics, /AUTHORED BY A DISPATCH — do not consume the pack/);
    assert.match(mechanics, /## Input map/);
    assert.match(mechanics, /## Entity taxonomy/);

    const acceptance = readFileSync(join(outDir, "acceptance-criteria.md"), "utf8");
    assert.match(acceptance, /AUTHORED BY A DISPATCH — do not consume the pack/);
    assert.match(acceptance, /## Win condition/);

    const readme = readFileSync(join(outDir, "README.md"), "utf8");
    assert.match(readme, /stays `false`/);
    assert.match(readme, /\/promote/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---- contents listing ----

test("listPackContents: complete, sorted, forward-slashed, excludes pack.json itself", () => {
  const root = makeRoot();
  try {
    const outDir = join(root, "out");
    mkdirSync(join(outDir, "captures"), { recursive: true });
    mkdirSync(join(outDir, "assets", "placeholder-shapes"), { recursive: true });
    writeFileSync(join(outDir, "brief.md"), "x");
    writeFileSync(join(outDir, "tuning.ts"), "x");
    writeFileSync(join(outDir, "captures", "desktop.png"), "x");
    writeFileSync(join(outDir, "assets", "placeholder-shapes", "circle-16.png"), "x");
    writeFileSync(join(outDir, "pack.json"), "{}"); // must be excluded from its own contents list

    const contents = listPackContents(outDir);
    assert.deepEqual(contents, [
      "assets/placeholder-shapes/circle-16.png",
      "brief.md",
      "captures/desktop.png",
      "tuning.ts",
    ]);
    assert.ok(!contents.includes("pack.json"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---- pack.json shape + atomicity ----

test("buildPackJson: exact shape (schemaVersion 1, approved:false, approvedAt:null, generator, source)", () => {
  const pack = buildPackJson({
    prototypeId: "demo",
    framework: "phaser",
    targetEngine: "godot",
    createdAt: "2026-07-03T00:00:00.000Z",
    contents: ["tuning.ts"],
    workspaceRoot: "/abs/workspace",
    gitCommit: "deadbeef",
  });
  assert.deepEqual(pack, {
    schemaVersion: 1,
    prototypeId: "demo",
    framework: "phaser",
    targetEngine: "godot",
    createdAt: "2026-07-03T00:00:00.000Z",
    approved: false,
    approvedAt: null,
    generator: "promotion-pack.mjs",
    contents: ["tuning.ts"],
    source: { workspaceRoot: "/abs/workspace", gitCommit: "deadbeef" },
  });
});

test("writePackJsonAtomic: never leaves a .tmp file behind, always parses", () => {
  const root = makeRoot();
  try {
    for (let i = 0; i < 3; i++) {
      writePackJsonAtomic(
        root,
        buildPackJson({
          prototypeId: `p${i}`,
          framework: "phaser",
          targetEngine: "godot",
          createdAt: "t",
          contents: [],
          workspaceRoot: root,
          gitCommit: null,
        }),
      );
      assert.equal(existsSync(join(root, "pack.json.tmp")), false);
      const parsed = JSON.parse(readFileSync(join(root, "pack.json"), "utf8"));
      assert.equal(parsed.prototypeId, `p${i}`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("bestEffortGitCommit: null when the directory is not a git repository", () => {
  const root = makeRoot();
  try {
    assert.equal(bestEffortGitCommit(root), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---- stamp-approved ----

test("stampApproved: sets approved:true + approvedAt on an existing pack.json, atomic; throws when pack.json is missing", () => {
  const root = makeRoot();
  try {
    const outDir = join(root, "out");
    mkdirSync(outDir, { recursive: true });
    writePackJsonAtomic(
      outDir,
      buildPackJson({
        prototypeId: "demo",
        framework: "phaser",
        targetEngine: "godot",
        createdAt: "t0",
        contents: [],
        workspaceRoot: root,
        gitCommit: null,
      }),
    );

    const stamped = stampApproved(outDir, () => "2026-07-04T00:00:00.000Z");
    assert.equal(stamped.approved, true);
    assert.equal(stamped.approvedAt, "2026-07-04T00:00:00.000Z");
    assert.equal(existsSync(join(outDir, "pack.json.tmp")), false);

    const reread = JSON.parse(readFileSync(join(outDir, "pack.json"), "utf8"));
    assert.equal(reread.approved, true);

    const emptyDir = join(root, "no-pack-here");
    mkdirSync(emptyDir, { recursive: true });
    assert.throws(() => stampApproved(emptyDir), /no pack\.json at/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
