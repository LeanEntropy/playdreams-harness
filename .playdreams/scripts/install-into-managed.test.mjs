// @policy-exempt: installer unit tests, slow; the full suite runs them
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  copyDecision,
  differsOnlyInFormatting,
  hashContent,
  inManagedHashScope,
  install,
  SEED_HASHES_PATH,
  SEED_IF_ABSENT,
  STOCK_HASHES_PATH,
} from "./install-into.mjs";
import { REPO_ROOT } from "./install-into-testkit.mjs";
import { readBaseRecord, writeBaseRecord } from "./lib/install-base.mjs";
import {
  get,
  put,
  STUDIO,
  startStudio,
  studioProject,
  studioSource,
  text,
} from "./lib/studio-protect-testkit.mjs";

// Hermetic: the developer's own auto-memory settings must never reach these assertions.
process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";
// --- managed harness code is classified before being overwritten (Item 2) ---
//
// Until this landed, install() copied ~1331 files wholesale and exactly 15 got customization
// detection. Everything else — .playdreams/scripts/, hooks/, skills/, engines/, engine-maps/,
// and the non-seed .claude/commands/ — was overwritten silently on every update. That is the
// mechanism behind the reported incident (a consumer's emit-godot.mjs + ui-resolve.mjs edits).

const MOD = ".playdreams/scripts/emit-godot.mjs";
const MAP = ".playdreams/engine-maps/godot.json";

test("inManagedHashScope covers the protected surfaces and nothing else", () => {
  for (const p of [
    ".playdreams/scripts/emit-godot.mjs",
    ".playdreams/hooks/session-banner.mjs",
    ".playdreams/skills/validate/SKILL.md",
    ".playdreams/contexts/x.md",
    ".playdreams/personas/jen/ART_ETHOS.md",
    ".playdreams/engines/godot/agent-extensions/coding-standards.md",
    ".playdreams/engine-maps/godot.json",
    ".claude/commands/upgrade-engine.md",
    ".playdreams/mcp-base.json",
    ".playdreams/economy-kb/genre-map.json",
    ".playdreams/economy-presets/x.json",
    ".playdreams/store-specs/play.json",
    ".playdreams/ui-schemas/x.json",
    ".playdreams/genre-ids.json",
  ])
    assert.ok(inManagedHashScope(p), `${p} should be protected`);

  for (const p of [
    ".claude/settings.json", // a seed
    "docs/GDD.md", // project content, never shipped
    ".playdreams/mcp-servers/x/index.js", // vendored npm tree — fork it, don't preserve it
    ".playdreams/mcp-base.json.bak", // MANAGED_HASH_FILES is exact-match, not a prefix
    "_bmad/gds/workflows/x.md", // vendored, never-edit
    ".playdreams/code-templates/shared/ScreenManager.gd",
  ])
    assert.ok(!inManagedHashScope(p), `${p} must NOT be treated as managed`);

  assert.ok(inManagedHashScope(MOD.replaceAll("/", "\\")), "windows separators normalize");
});

test("SEED_IF_ABSENT wins over the managed scope — one file, one disposition", () => {
  // Some .claude/commands/*.md sit in SEED_IF_ABSENT *and* under a scope prefix. Without this
  // precedence they would be classified twice with conflicting dispositions.
  for (const p of [".claude/commands/reconcile.md", ".claude/commands/new-game.md"]) {
    assert.ok(SEED_IF_ABSENT.has(p), `${p} is a seed`);
    assert.ok(!inManagedHashScope(p), `${p} must be owned by the seed branch alone`);
    assert.equal(copyDecision(p, { targetExists: true }), "skip", "and it still preserves");
  }
});

test("copyDecision preserves modified managed code and still refreshes stale stock", () => {
  const d = (o) => copyDecision(MOD, { targetExists: true, managedScope: true, ...o });
  assert.equal(d({ managedDisposition: "customized" }), "skip", "a local edit is preserved");
  assert.equal(d({ managedDisposition: "unknown" }), "skip", "fail closed: unprovable => preserve");
  assert.equal(d({ managedDisposition: "current" }), "skip", "already current, nothing to write");
  // The property that keeps this a classifier and not a freeze.
  assert.equal(d({ managedDisposition: "stale-stock" }), "copy", "untouched old stock refreshes");
  assert.equal(
    d({ managedDisposition: "customized", force: true }),
    "copy",
    "--adopt-all overrides everything",
  );
  // A genuinely new file this release has no history and MUST install.
  assert.equal(
    copyDecision(MOD, { targetExists: false, managedScope: true, managedDisposition: null }),
    "copy",
  );
});

test("an unclassified managed path still copies (the pre-Item-2 fall-through)", () => {
  // Documents the pair: no managedScope/managedDisposition => copy, as always;
  // classified-as-modified => skip. Both halves matter.
  assert.equal(copyDecision(".playdreams/scripts/mcp-build.mjs", { targetExists: true }), "copy");
  assert.equal(
    copyDecision(".playdreams/scripts/mcp-build.mjs", {
      targetExists: true,
      managedScope: true,
      managedDisposition: "customized",
    }),
    "skip",
  );
});

test("differsOnlyInFormatting separates a reformat from a real edit (report wording only)", () => {
  const src = "export function f(a, b) {\n  return a + b;\n}\n";
  // What the normalization actually covers: indentation, trailing whitespace, blank lines.
  // It does NOT equate intra-line respacing ("f( a,b )"), which reports as semantic — the
  // conservative direction, and fine, since the decision never depends on this.
  const reindented = "export function f(a, b) {\n\n\t\t\treturn a + b;   \n}\n";
  assert.ok(differsOnlyInFormatting(reindented, src, MOD), "a reindent reads as formatting");
  assert.ok(
    !differsOnlyInFormatting("export function f(a, b) {\n  return a - b;\n}\n", src, MOD),
    "a changed operator is semantic",
  );
  // .md indentation IS semantic (fenced code blocks, nested lists) — never call it formatting.
  assert.ok(!differsOnlyInFormatting("# t\n\n    code\n", "# t\n\n  code\n", "a/b.md"));
});

// A mock source tree with one managed module (hashed), one managed data file (hashed), and
// one managed module the manifest does NOT know about — the fail-closed case.
const UNKNOWN = ".playdreams/scripts/paths.mjs";
const MOD_V1 = "export const x = 1;\n"; // an OLD shipped version
const MOD_V2 = "export const x = 1;\nexport const y = 2;\n"; // the CURRENT shipped version
function managedFs(extra = {}) {
  const files = {
    ".playdreams/template-manifest.json": JSON.stringify({
      managed: { files: [MOD, MAP, UNKNOWN], directories: [] },
    }),
    [SEED_HASHES_PATH]: JSON.stringify({}),
    [STOCK_HASHES_PATH]: JSON.stringify({
      [MOD]: [hashContent(MOD_V1), hashContent(MOD_V2)],
      [MAP]: [hashContent('{"fonts":{}}')],
      // UNKNOWN deliberately has NO key
    }),
    [MOD]: MOD_V2, // source = current stock
    [MAP]: '{"fonts":{}}',
    [UNKNOWN]: "export const p = 2;",
    ...extra,
  };
  const norm = (p) => p.replaceAll("\\", "/").replace(/^\.\//, "");
  return {
    _f: files,
    readFileSync: (p) => {
      const k = norm(p);
      if (k in files) return files[k];
      throw new Error("ENOENT " + k);
    },
    existsSync: (p) => norm(p) in files,
    mkdirSync: () => {},
    writeFileSync: (p, c) => {
      files[norm(p)] = c;
    },
    readdirSync: () => [],
  };
}

test("install preserves and sidecars a customized managed module", () => {
  const mine = MOD_V2 + "export const mine = 3;\n";
  const fsLike = managedFs({ [`target/${MOD}`]: mine });
  const report = install({ fsLike, sourceRoot: ".", targetRoot: "target" });
  assert.deepEqual(report.customizedManaged, [MOD]);
  assert.equal(fsLike._f[`target/${MOD}`], mine, "the edit survives");
  assert.equal(fsLike._f[`target/${MOD}.harness-new`], MOD_V2, "incoming saved alongside");
  assert.ok(!report.copied.includes(MOD), "and it was NOT overwritten");
});

test("install refreshes untouched stale stock — the fix is not a freeze", () => {
  const fsLike = managedFs({ [`target/${MOD}`]: MOD_V1 }); // an OLD shipped version, unedited
  const report = install({ fsLike, sourceRoot: ".", targetRoot: "target" });
  assert.ok(report.copied.includes(MOD), "stale stock updates to current");
  assert.equal(fsLike._f[`target/${MOD}`], MOD_V2);
  assert.ok(!(`target/${MOD}.harness-new` in fsLike._f), "no sidecar for an unedited file");
  assert.deepEqual(report.customizedManaged, []);
});

test("install fails CLOSED on a managed path the hash manifest does not know", () => {
  const fsLike = managedFs({ [`target/${UNKNOWN}`]: "export const p = 1;" });
  const report = install({ fsLike, sourceRoot: ".", targetRoot: "target" });
  assert.deepEqual(report.unknownManaged, [UNKNOWN], "unprovable => preserved, not overwritten");
  assert.equal(fsLike._f[`target/${UNKNOWN}`], "export const p = 1;");
  assert.equal(fsLike._f[`target/${UNKNOWN}.harness-new`], "export const p = 2;");
});

test("fail-closed carve-out: an ABSENT managed target is always copied", () => {
  // Without this, a genuinely new file with no history could never install and the harness
  // would freeze. Target absent is not evidence of customization.
  const fsLike = managedFs();
  const report = install({ fsLike, sourceRoot: ".", targetRoot: "target" });
  assert.ok(report.copied.includes(UNKNOWN), "no entry + no target => copy");
  assert.deepEqual(report.unknownManaged, []);
});

test("a source with no stock-hashes.json copies as before (pre-feature tree)", () => {
  // An old source predates the feature; that is not evidence every file is customized.
  const fsLike = managedFs({ [`target/${MOD}`]: "hand edited" });
  delete fsLike._f[STOCK_HASHES_PATH];
  const report = install({ fsLike, sourceRoot: ".", targetRoot: "target" });
  assert.ok(report.copied.includes(MOD), "manifest absent => managed classification off");
  assert.deepEqual(report.customizedManaged, []);
  assert.deepEqual(report.unknownManaged, []);
});

test("the formatting-only split is reported but never changes the decision", () => {
  // Same code, reindented — what a formatter run over .playdreams/ produces.
  const reformatted = "export const x = 1;\n\n\t\texport const y = 2;\n";
  const fsLike = managedFs({ [`target/${MOD}`]: reformatted });
  const report = install({ fsLike, sourceRoot: ".", targetRoot: "target" });
  assert.deepEqual(report.customizedManaged, [MOD], "still customized, still preserved");
  assert.deepEqual(report.formattingOnly, [MOD], "and labelled a reformat, not a real edit");
  assert.equal(fsLike._f[`target/${MOD}`], reformatted, "decision unchanged: preserved");
});

test("stock-hashes.json is listed in the manifest — without it the feature silently no-ops", () => {
  // The load is a try/catch that fails open to "copy as before", so a missing manifest entry
  // would ship a harness whose protection is simply absent, with no error anywhere.
  const manifest = JSON.parse(
    readFileSync(join(REPO_ROOT, ".playdreams", "template-manifest.json"), "utf8"),
  );
  assert.ok(
    manifest.managed.files.includes(STOCK_HASHES_PATH),
    `${STOCK_HASHES_PATH} must be in managed.files or it never reaches a project`,
  );
});

// --- the character studio still starts after an update that met an edit ---

const PLUGIN_JSON = `${STUDIO}/plugin.json`;
const PLUGIN_MJS = `${STUDIO}/plugin.mjs`;
// A release that adds an MCP action and a route. The host refuses an action the manifest lacks.
const NEXT_RELEASE = {
  "plugin.json": (t) => {
    const m = JSON.parse(t);
    m.version = "0.170.0";
    m.actions.push("char_extension_preview");
    m.routes.push("GET extensions");
    return `${JSON.stringify(m, null, 2)}\n`;
  },
  "plugin.mjs": (t) =>
    `// next release\n${t}
actions.push({ ...definition, name: "char_extension_preview" });\n`,
  "client/main.js": (t) => `${t}\n// next release\n`,
};
const EDITS = {
  // The version line changes on both sides, so no clean merge exists.
  [PLUGIN_JSON]: (t) => t.replace(/"version": *"[^"]*"/, '"version": "0.0.0-mine"'),
  [PLUGIN_MJS]: (t) => `// my own first line\n${t}`,
};

for (const [file, edit] of Object.entries(EDITS))
  test(`the studio starts after an edited ${file.split("/").pop()} meets a release with a new action and route`, () => {
    const v1 = studioSource();
    const v2 = studioSource({ edits: NEXT_RELEASE, version: "1.1.0", previous: [v1] });
    const target = studioProject();
    install({ sourceRoot: v1, targetRoot: target });
    put(target, file, edit(text(target, file)));
    const mine = get(target, file);
    const main = get(target, `${STUDIO}/client/main.js`);
    assert.notDeepEqual(mine, get(v1, file), "the fixture really edits the file");
    const report = install({ sourceRoot: v2, targetRoot: target });
    const started = startStudio(target);
    assert.ok(started.ok, started.out);
    assert.deepEqual(get(target, file), mine, "the edit survives");
    assert.deepEqual(get(target, `${file}.harness-new`), get(v2, file));
    // The rest of the plugin's code waits with it, each new version beside the old one.
    assert.deepEqual(get(target, `${STUDIO}/client/main.js`), main);
    const held = report.heldWithDependency.map((h) => h.file);
    const other = file === PLUGIN_JSON ? PLUGIN_MJS : PLUGIN_JSON;
    assert.deepEqual(held.sort(), [`${STUDIO}/client/main.js`, other].sort());
  });

test("an edited studio file merges in place when the common version is known", () => {
  const v1 = studioSource();
  const v2 = studioSource({ edits: NEXT_RELEASE, version: "1.1.0", previous: [v1] });
  const target = studioProject();
  install({ sourceRoot: v1, targetRoot: target });
  const main = `${STUDIO}/client/main.js`;
  // The base text as a project's own git history would give it.
  const base = text(v1, main);
  writeBaseRecord(target, {
    version: "1.0.0",
    files: { ...readBaseRecord(target).files, [main]: hashContent(base) },
    blobs: new Map([[hashContent(base), base]]),
  });
  put(target, main, `// mine\n${base}`);
  const report = install({ sourceRoot: v2, targetRoot: target });
  assert.deepEqual(report.mergedClean, [main]);
  assert.equal(text(target, main), `// mine\n${text(v2, main)}`, "both changes are in the file");
  assert.deepEqual(get(target, PLUGIN_MJS), get(v2, PLUGIN_MJS), "and the rest updates");
  const started = startStudio(target);
  assert.ok(started.ok, started.out);
});
