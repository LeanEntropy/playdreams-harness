// agent-extensions/ is a prose surface projects legitimately extend (the dev-story wrapper is
// pasted into every implementer dispatch and gets local rules). It shipped as a manifest file
// but was NOT a hash scope, so an update fell through to "copy" and clobbered the local edit
// silently — the same class of loss the seed sidecars were built to prevent. The fix is the
// existing mechanism, not a second one: the directory joins MANAGED_HASH_SCOPES, so
// gen-stock-hashes.mjs enumerates it, install() classifies it, and resolve-sidecars.mjs walks it.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { shippedInScopePaths } from "./gen-stock-hashes.mjs";
import {
  hashContent,
  inManagedHashScope,
  install,
  MANAGED_HASH_SCOPES,
  SEED_HASHES_PATH,
  STOCK_HASHES_PATH,
} from "./install-into.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const EXT = ".playdreams/agent-extensions/_dev-story-harness-wrapper.md";
const EXT_V1 = "# wrapper\n\n- stock rule\n"; // an OLD shipped version
const EXT_V2 = "# wrapper\n\n- stock rule\n- newer stock rule\n"; // the CURRENT shipped version

function fakeFs(extra = {}) {
  const files = {
    ".playdreams/template-manifest.json": JSON.stringify({
      managed: { files: [EXT], directories: [] },
    }),
    [SEED_HASHES_PATH]: JSON.stringify({}),
    [STOCK_HASHES_PATH]: JSON.stringify({ [EXT]: [hashContent(EXT_V1), hashContent(EXT_V2)] }),
    [EXT]: EXT_V2, // source = current stock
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

test("agent-extensions/ is a managed hash scope (root only — engine extensions are already covered)", () => {
  assert.ok(MANAGED_HASH_SCOPES.includes(".playdreams/agent-extensions/"));
  assert.ok(inManagedHashScope(EXT));
  assert.ok(inManagedHashScope(".playdreams/agent-extensions/scripts-index.md"));
  assert.ok(inManagedHashScope(".playdreams/engines/godot/agent-extensions/coding-standards.md"));
});

test("a customized agent-extensions doc survives an update and gets a sidecar", () => {
  const mine = `${EXT_V1}- my project's rule\n`;
  const fsLike = fakeFs({ [`target/${EXT}`]: mine });
  const report = install({ fsLike, sourceRoot: ".", targetRoot: "target" });
  assert.deepEqual(report.customizedManaged, [EXT]);
  assert.equal(fsLike._f[`target/${EXT}`], mine, "the local rule survives");
  assert.equal(fsLike._f[`target/${EXT}.harness-new`], EXT_V2, "incoming saved alongside");
  assert.ok(!report.copied.includes(EXT), "and it was NOT overwritten");
});

test("an untouched stale-stock agent-extensions doc still refreshes (a scope is not a freeze)", () => {
  const fsLike = fakeFs({ [`target/${EXT}`]: EXT_V1 });
  const report = install({ fsLike, sourceRoot: ".", targetRoot: "target" });
  assert.ok(report.copied.includes(EXT), "stale stock updates to current");
  assert.equal(fsLike._f[`target/${EXT}`], EXT_V2);
  assert.ok(!(`target/${EXT}.harness-new` in fsLike._f), "no sidecar for an unedited file");
  assert.deepEqual(report.customizedManaged, []);
});

test("an already-overwritten install (on disk == some shipped version) needs no migration", () => {
  // A project whose customization was clobbered by a pre-fix update holds a stock version now;
  // it classifies as current/stale-stock, never customized — nothing to migrate, nothing to recover.
  const fsLike = fakeFs({ [`target/${EXT}`]: EXT_V2 });
  const report = install({ fsLike, sourceRoot: ".", targetRoot: "target" });
  assert.deepEqual(report.current, [EXT]);
  assert.deepEqual(report.customizedManaged, []);
  assert.deepEqual(report.unknownManaged, []);
});

test("gen-stock-hashes enumerates the file-listed agent-extensions surface through the scope", () => {
  // The manifest lists agent-extensions/ as individual FILES, not a directory; the enumerator
  // reads both lists, so the scope alone is enough for the generator to key every shipped doc.
  const manifest = {
    managed: {
      files: [EXT, ".playdreams/agent-extensions/_telemetry.md", "CLAUDE.md"],
      directories: [],
      excludeDirectories: [],
    },
  };
  const root = makeTempDir("install-scopes-");
  for (const rel of manifest.managed.files) {
    mkdirSync(join(root, dirname(rel)), { recursive: true });
    writeFileSync(join(root, rel), "x\n");
  }
  const paths = shippedInScopePaths({ root, manifest });
  assert.deepEqual(paths, [EXT, ".playdreams/agent-extensions/_telemetry.md"]);
});
