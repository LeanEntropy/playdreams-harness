// engine-switch refuses a dirty tree (the user's own changes) unless --force, ignoring the same
// volatile harness paths the updater ignores; a non-git project warns and goes on. Injected git,
// a missing publisher pin to stop right after the check: no install runs, so this stays fast. The one
// exception is the forward-version round trip at the end (a real install + two switches).
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { switchEngine } from "./engine-switch.mjs";
import { installFresh } from "./engine-track-fixture.mjs";
import { signDoc } from "./lib/compat-sign.mjs";
import { noVersionLine } from "./lib/engine-version.mjs";
import { smallSource } from "./lib/prepared-project-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { buildManifestDoc } from "./lib/update-release.mjs";

// Never the developer's Godot: a path that does not exist, so no version is detected.
process.env.GODOT_BIN = path.join(makeTempDir("no-godot-"), "no-godot.exe");
process.env.GODOT_EDITOR_PATH = "";
const CONFIG = `${JSON.stringify({ engine: "web", engineVersion: "phaser-4" })}\n`;

function project() {
  const root = makeTempDir("switch-clean-");
  fs.mkdirSync(path.join(root, ".playdreams"), { recursive: true });
  fs.writeFileSync(path.join(root, ".playdreams/template-manifest.json"), "{}\n");
  fs.writeFileSync(path.join(root, ".playdreams/config.json"), CONFIG);
  return root;
}
const run = (root, porcelain, extra = {}) =>
  switchEngine({
    root,
    engine: "godot",
    sourceFlag: path.join(root, "no-such-source"),
    gitRunner: (args) => {
      if (args[0] !== "status") throw new Error(`unexpected git ${args.join(" ")}`);
      if (porcelain instanceof Error) throw porcelain;
      return porcelain;
    },
    ...extra,
  });
const blocked = (r) => r.lines.some((l) => l.includes("BLOCKED"));
// Reaching release verification proves the dirty-tree check passed (no pin: signing is dormant).
const pastCheck = (r) => r.lines.some((l) => l.includes("Release signing is off"));

function remoteSwitch(trusted) {
  const root = project();
  const cacheDir = makeTempDir("switch-cache-");
  const put = (dir, rel, data) => {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data));
  };
  const publisher = generateKeyPairSync("ed25519");
  const repo = "https://github.com/example/harness.git";
  put(root, ".playdreams/update-source.json", { repo, distribution: "codex-dev" });
  put(root, ".playdreams/update-keys.json", {
    format: "pd-update-keys/1",
    keys: [
      {
        keyId: "publisher",
        alg: "ed25519",
        publicKey: publisher.publicKey.export({ format: "jwk" }).x,
      },
    ],
  });
  const imports = [];
  const installs = [];
  const commands = [];
  const gitRunner = (args) => {
    commands.push(args);
    if (args[0] === "ls-remote") return `${"a".repeat(40)}\trefs/tags/codex-v1.0.0`;
    if (args[0] === "clone" || args[0] === "checkout") {
      const template = ".playdreams/template-manifest.json";
      const scripts = ["install-into", "mcp-build"].map((s) => `.playdreams/scripts/${s}.mjs`);
      put(cacheDir, ".playdreams/update-source.json", { repo, distribution: "codex-dev" });
      put(cacheDir, template, { templateVersion: "1.0.0", managed: { files: scripts } });
      for (const file of scripts) put(cacheDir, file, "staged bytes");
      const doc = buildManifestDoc(cacheDir, {
        files: [template, ...scripts],
        version: "1.0.0",
        distribution: "codex-dev",
      });
      const signer = trusted ? publisher : generateKeyPairSync("ed25519");
      put(
        cacheDir,
        ".playdreams/release-manifest.json",
        signDoc(doc, {
          keyId: trusted ? "publisher" : "other",
          privateKey: signer.privateKey,
        }),
      );
    }
    return "";
  };
  const importFn = (url) => {
    const file = fileURLToPath(url);
    imports.push(file);
    return {
      install: ({ sourceRoot }) => {
        installs.push(sourceRoot);
        return {};
      },
      pruneObsoleteTemplates() {},
      buildMcpConfig() {},
    };
  };
  const start = () =>
    switchEngine({ root, cacheDir, gitRunner, importFn, engine: "godot", dryRun: true });
  return { start, imports, installs, commands, cacheDir };
}

test("engine switch refuses an untrusted signing key before any fetched import", async () => {
  const { start, imports, installs } = remoteSwitch(false);
  const result = await start();
  assert.deepEqual(imports, []);
  assert.deepEqual(installs, []);
  assert.equal(result.ok, false);
  assert.match(result.lines.join("\n"), /UNTRUSTED_KEY/);
});

test("engine switch imports and installs only the staged release tag, then cleans up", async () => {
  const { start, commands, imports, installs, cacheDir } = remoteSwitch(true);
  const result = await start();
  assert.equal(result.ok, true, result.lines.join("\n"));
  assert.ok(commands.some((args) => args.join(" ") === "fetch --depth 1 origin tag codex-v1.0.0"));
  assert.equal(installs.length, 1);
  const [stage] = installs;
  assert.notEqual(stage, cacheDir);
  assert.equal(imports.length, 3);
  for (const file of imports)
    assert.equal(path.dirname(file), path.join(stage, ".playdreams/scripts"));
  assert.ok(!fs.existsSync(stage));
});

test("a user change blocks the switch and writes nothing", async () => {
  const root = project();
  const r = await run(root, " M src/main.ts\n");
  assert.equal(r.ok, false);
  assert.ok(blocked(r), r.lines.join("\n"));
  assert.ok(!pastCheck(r));
  assert.equal(fs.readFileSync(path.join(root, ".playdreams/config.json"), "utf8"), CONFIG);
});

test("--force overrides the dirty-tree block", async () => {
  const r = await run(project(), " M src/main.ts\n", { force: true });
  assert.ok(!blocked(r) && pastCheck(r), r.lines.join("\n"));
});

test("only volatile harness paths dirty: the switch goes on", async () => {
  const r = await run(
    project(),
    "?? .playdreams/var/tracking/model-runs.jsonl\n?? .worktrees/x/a\n",
  );
  assert.ok(!blocked(r) && pastCheck(r), r.lines.join("\n"));
});

test("not a git repo: warns and goes on", async () => {
  const r = await run(project(), new Error("not a git repository"));
  assert.ok(!blocked(r) && pastCheck(r), r.lines.join("\n"));
  assert.ok(r.lines.some((l) => /not a git repo/.test(l)));
});

test("a dry run skips the check", async () => {
  const r = await run(project(), " M src/main.ts\n", { dryRun: true });
  assert.ok(!blocked(r) && pastCheck(r), r.lines.join("\n"));
});

test("a version that is not the target engine's is refused before anything runs", async () => {
  const root = project();
  const r = await run(root, "", { engineVersion: "phaser-4" });
  assert.equal(r.ok, false);
  // Old regex pinned the closed list's wording ("valid for godot: 4.6, 4.7"); the refusal itself is
  // unchanged, it now names the shape and the floor.
  assert.match(
    r.lines.join("\n"),
    /"phaser-4" is not a godot version — godot versions look like 4\.7 \(minimum 4\.6\)/,
  );
  assert.equal(fs.readFileSync(path.join(root, ".playdreams/config.json"), "utf8"), CONFIG);
});

test("a forward --engine-version 4.8 is accepted (past the version check)", async () => {
  const r = await run(project(), "", { engineVersion: "4.8" });
  assert.ok(!r.lines.some((l) => /engine-version\]/.test(l)), r.lines.join("\n"));
  assert.ok(pastCheck(r), r.lines.join("\n"));
});

// The one slow case here (a real install + two switches): a forward godot
// version survives a round trip through another engine.
test("a round trip godot(4.8) -> web -> godot restores 4.8", async () => {
  const source = smallSource();
  const root = installFresh("godot", source);
  const cp = path.join(root, ".playdreams", "config.json");
  const cfg = JSON.parse(fs.readFileSync(cp, "utf8"));
  fs.writeFileSync(
    cp,
    `${JSON.stringify({ ...cfg, engineVersions: { godot: "4.8" } }, null, 2)}\n`,
  );
  const git = (args) => {
    if (args[0] === "status") return "";
    throw new Error(`unexpected git ${args.join(" ")}`);
  };
  const lines = [];
  try {
    for (const engine of ["web", "godot"]) {
      const r = await switchEngine({
        root,
        engine,
        sourceFlag: source,
        allowUnsigned: true,
        gitRunner: git,
      });
      assert.equal(r.ok, true, r.lines.join("\n"));
      lines.push(...r.lines);
    }
    const after = JSON.parse(fs.readFileSync(cp, "utf8"));
    assert.equal(after.engine, "godot");
    // The fake root has no phaser, so web stays unset (no default) and says so.
    assert.deepEqual(after.engineVersions, { godot: "4.8" });
    assert.ok(lines.includes(noVersionLine("web")), lines.join("\n"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
