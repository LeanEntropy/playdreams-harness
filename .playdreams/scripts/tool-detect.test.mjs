// The read-only tool inventory: only tools the project uses, each reading labelled resolved /
// declared / unknown; UPM Git and file: refs carry no version and no offer; every Android SDK
// component is its own reading; Godot comes from the engine-version cache only.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { androidComponents, CLI_CACHE, detectTools, ENGINE_CACHE } from "./tool-detect.mjs";

const put = (root, rel, data) => {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, typeof data === "string" ? data : JSON.stringify(data));
};
const project = (cfg, state) => {
  const root = makeTempDir("tool-detect-");
  put(root, ".playdreams/config.json", cfg);
  if (state) put(root, ".playdreams/var/state/scope-state.json", state);
  return root;
};
const mcpPkg = (root, pkg, version, bin, tree = ".playdreams/mcp-external") =>
  put(root, `${tree}/node_modules/${pkg}/package.json`, {
    name: pkg,
    version,
    bin,
  });
const byKey = (out) => Object.fromEntries(out.readings.map((x) => [x.key, x]));

test("godot: MCP servers resolved from the tree, Godot from the engine cache; unity/web tools not checked", () => {
  const root = project({ engine: "godot", gameDir: "." });
  mcpPkg(root, "@upstash/context7-mcp", "3.2.3", { "context7-mcp": "dist/index.js" });
  mcpPkg(root, "gopeak", "2.3.8");
  put(root, ENGINE_CACHE, { bin: "x", mtime: 1, version: { full: "4.6.2.stable" } });
  put(root, "Packages/manifest.json", { dependencies: { "com.ivanmurzak.unity.mcp": "0.77.0" } });
  const r = byKey(detectTools(root, { env: {} }));
  assert.equal(r.context7.version, "3.2.3");
  assert.equal(r.context7.label, "resolved");
  assert.ok(r.context7.identity.realpath.endsWith(join("dist", "index.js")));
  assert.equal(r.gopeak.label, "resolved");
  assert.equal(r.godot.version, "4.6.2.stable");
  assert.equal(r.godot.label, "resolved");
  assert.equal(
    r["figma-developer-mcp"],
    undefined,
    "not installed: no reading (preflight's concern)",
  );
  assert.equal(r["unity-plugin"], undefined, "a Godot project never checks Unity tools");
});

test("godot with no engine cache yet: no reading, never a spawn to fill it", () => {
  const root = project({ engine: "godot" });
  assert.equal(byKey(detectTools(root, { env: {} })).godot, undefined);
});

test("unity: plugin resolved from packages-lock; editor version declared and labelled; gopeak skipped", () => {
  const root = project({ engine: "unity", gameDir: "Game" });
  mcpPkg(root, "gopeak", "2.3.8");
  put(root, "Game/Packages/packages-lock.json", {
    dependencies: { "com.ivanmurzak.unity.mcp": { version: "0.77.0", source: "registry" } },
  });
  put(root, "Game/Packages/manifest.json", {
    dependencies: { "com.ivanmurzak.unity.mcp": "0.77.0" },
  });
  put(
    root,
    "Game/ProjectSettings/ProjectVersion.txt",
    "m_EditorVersion: 6000.0.41f1\nm_EditorVersionWithRevision: 6000.0.41f1 (abc)\n",
  );
  const r = byKey(detectTools(root, { env: {} }));
  assert.equal(r["unity-plugin"].version, "0.77.0");
  assert.equal(r["unity-plugin"].label, "resolved");
  assert.equal(r["unity-editor"].version, "6000.0.41f1");
  assert.equal(r["unity-editor"].label, "declared");
  assert.match(r["unity-editor"].note, /project editor version/);
  assert.equal(r.gopeak, undefined);
});

test("unity: a manifest entry alone is declared; Git and file: refs have no version and no offer", () => {
  const cases = [
    ["0.80.0", "declared", "0.80.0", false],
    [
      "https://github.com/IvanMurzak/Unity-MCP.git?path=/Unity-MCP-Plugin#1.7.0",
      "declared",
      null,
      true,
    ],
    ["file:../../Unity-MCP-Plugin", "declared", null, true],
  ];
  for (const [spec, label, version, noOffer] of cases) {
    const root = project({ engine: "unity", gameDir: "." });
    put(root, "Packages/manifest.json", { dependencies: { "com.ivanmurzak.unity.mcp": spec } });
    const p = byKey(detectTools(root, { env: {} }))["unity-plugin"];
    assert.equal(p.label, label, spec);
    assert.equal(p.version, version, spec);
    assert.equal(Boolean(p.noOffer), noOffer, spec);
  }
  const root = project({ engine: "unity", gameDir: "." });
  put(root, "Packages/packages-lock.json", {
    dependencies: {
      "com.ivanmurzak.unity.mcp": { version: "https://github.com/x/y.git#v1", source: "git" },
    },
  });
  const p = byKey(detectTools(root, { env: {} }))["unity-plugin"];
  assert.equal(p.version, null);
  assert.equal(p.noOffer, true);
});

test("web: resolved from node_modules, declared from the lock or the range, per prototype", () => {
  const root = project({
    engine: "web",
    gameDir: "prototypes",
    gameDirMode: "prototypes-workspace",
  });
  put(root, "prototypes/alpha/package.json", {
    dependencies: { phaser: "^4.2.0" },
    devDependencies: { vite: "^8.1.3", typescript: "^6.0.3" },
  });
  put(root, "prototypes/alpha/node_modules/phaser/package.json", {
    name: "phaser",
    version: "4.2.1",
  });
  put(root, "prototypes/alpha/package-lock.json", {
    packages: { "node_modules/vite": { version: "8.1.4" } },
  });
  put(root, "prototypes/beta/package.json", { dependencies: { three: "^0.185.1" } });
  const r = byKey(detectTools(root, { env: {} }));
  assert.deepEqual(
    [r["phaser@prototypes/alpha"].version, r["phaser@prototypes/alpha"].label],
    ["4.2.1", "resolved"],
  );
  assert.deepEqual(
    [r["vite@prototypes/alpha"].version, r["vite@prototypes/alpha"].label],
    ["8.1.4", "declared"],
  );
  assert.deepEqual(
    [r["typescript@prototypes/alpha"].version, r["typescript@prototypes/alpha"].label],
    ["6.0.3", "declared"],
  );
  assert.deepEqual(
    [r["three@prototypes/beta"].version, r["three@prototypes/beta"].label],
    ["0.185.1", "declared"],
  );
  assert.equal(
    r["playwright@prototypes/alpha"],
    undefined,
    "a dependency the game does not declare",
  );
});

test("android: each SDK component is its own reading; only when android is a declared target", () => {
  const sdk = makeTempDir("tool-detect-sdk-");
  put(sdk, "cmdline-tools/latest/source.properties", "Pkg.Revision=13.0\n");
  put(sdk, "platform-tools/source.properties", "Pkg.Revision=35.0.2\n");
  put(sdk, "build-tools/34.0.0/source.properties", "Pkg.Revision=34.0.0\n");
  put(sdk, "build-tools/35.0.0/source.properties", "Pkg.Revision=35.0.0\n");
  put(
    sdk,
    "platforms/android-34/source.properties",
    "Pkg.Revision=3\nAndroidVersion.ApiLevel=34\n",
  );
  put(sdk, "build-tools/broken/README", "no source.properties");
  const env = { ANDROID_SDK_ROOT: sdk };
  const root = project({ engine: "godot" }, { targets: ["android"] });
  const r = byKey(detectTools(root, { env }));
  assert.equal(r["android-cmdline-tools@cmdline-tools/latest"].version, "13.0");
  assert.equal(r["android-platform-tools@platform-tools"].version, "35.0.2");
  assert.equal(r["android-build-tools@build-tools/34.0.0"].version, "34.0.0");
  assert.equal(r["android-build-tools@build-tools/35.0.0"].version, "35.0.0");
  assert.equal(r["android-platform@platforms/android-34"].version, "34");
  assert.equal(Object.keys(r).filter((k) => k.startsWith("android-build-tools")).length, 2);
  const noTarget = byKey(detectTools(project({ engine: "godot" }, { targets: ["web"] }), { env }));
  assert.equal(
    Object.keys(noTarget).some((k) => k.startsWith("android-")),
    false,
  );
  assert.deepEqual(androidComponents(null, {}), []);
});

test("global CLIs come from the cli-versions cache; not found means no reading", () => {
  const root = project({ engine: "godot" }, { targets: ["web"] });
  put(root, CLI_CACHE, {
    tools: {
      codex: { found: true, version: "0.164.0" },
      blender: { found: false },
      jdk: { found: true, version: "17.0.11" },
      "unity-mcp-cli": { found: true, version: "0.72.1" },
    },
  });
  const r = byKey(detectTools(root, { env: {} }));
  assert.equal(r.codex.version, "0.164.0");
  assert.equal(r.blender, undefined);
  assert.equal(r.jdk, undefined, "JDK only matters for an android target");
  assert.equal(r["unity-mcp-cli"], undefined, "a Godot project does not use unity-mcp-cli");
});

test("an unknown engine checks only the engine-agnostic tools; config can turn the feature off", () => {
  const root = project({});
  mcpPkg(root, "gopeak", "2.3.8");
  mcpPkg(root, "figma-developer-mcp", "0.13.2");
  const out = detectTools(root, { env: {} });
  assert.deepEqual(
    out.readings.map((x) => x.id),
    ["figma-developer-mcp"],
  );
  assert.equal(out.context.enabled, true);
  const off = project({ toolCurrency: { enabled: false } });
  assert.equal(detectTools(off, { env: {} }).context.enabled, false);
});

test("npm-mcp tools read the ACTIVE mcp-external tree; the old mcp-servers copy is a labelled fallback", () => {
  const root = project({ engine: "godot", gameDir: "." });
  mcpPkg(root, "gopeak", "2.3.5", undefined, ".playdreams/mcp-servers");
  mcpPkg(root, "@upstash/context7-mcp", "3.2.3", undefined, ".playdreams/mcp-servers");
  mcpPkg(root, "@upstash/context7-mcp", "4.0.0", undefined, ".playdreams/mcp-external/trees/t1");
  put(root, ".playdreams/mcp-external/active.json", { schema: 1, tree: "trees/t1" });
  const r = byKey(detectTools(root, { env: {} }));
  assert.equal(r.context7.version, "4.0.0", "the active tree wins over the legacy copy");
  assert.match(r.context7.source, /mcp-external\/trees\/t1/);
  assert.equal(r.gopeak.version, "2.3.5");
  assert.match(r.gopeak.note, /old mcp-servers copy/);
});

test("an active.json that escapes mcp-external is refused (the seed tree is used)", () => {
  const root = project({ engine: "godot", gameDir: "." });
  mcpPkg(root, "gopeak", "2.3.8");
  mcpPkg(root, "gopeak", "9.9.9", undefined, "elsewhere");
  put(root, ".playdreams/mcp-external/active.json", { schema: 1, tree: "../../elsewhere" });
  assert.equal(byKey(detectTools(root, { env: {} })).gopeak.version, "2.3.8");
});

test("unity: unity-mcp-cli is project-local (resolver, no spawn); the global cache entry is not used", () => {
  const root = project({ engine: "unity", gameDir: "Game" });
  mcpPkg(root, "unity-mcp-cli", "0.72.1", { "unity-mcp-cli": "bin/unity-mcp-cli.js" });
  put(root, CLI_CACHE, { tools: { "unity-mcp-cli": { found: true, version: "1.7.0" } } });
  const out = detectTools(root, { env: {} }).readings.filter((x) => x.id === "unity-mcp-cli");
  assert.equal(out.length, 1);
  assert.equal(out[0].version, "0.72.1");
  assert.match(out[0].source, /mcp-external/);
});

test("a GLOBAL mcp-external tool (refresh-job cache) is read only when no local install exists", () => {
  const root = project({ engine: "godot", gameDir: "." });
  put(root, CLI_CACHE, {
    tools: {
      context7: { found: true, version: "4.5.0", from: "global" },
      gopeak: { found: true, version: null, from: "path" },
    },
  });
  let r = byKey(detectTools(root, { env: {} }));
  assert.deepEqual([r.context7.version, r.context7.from], ["4.5.0", "global"]);
  assert.match(r.context7.note, /global install/);
  assert.deepEqual([r.gopeak.version, r.gopeak.label, r.gopeak.from], [null, "unknown", "path"]);
  mcpPkg(root, "@upstash/context7-mcp", "4.4.4");
  r = detectTools(root, { env: {} }).readings.filter((x) => x.id === "context7");
  assert.equal(r.length, 1);
  assert.deepEqual([r[0].version, r[0].from], ["4.4.4", undefined], "the local install wins");
});
