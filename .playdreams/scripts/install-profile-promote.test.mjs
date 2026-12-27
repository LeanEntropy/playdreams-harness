// @policy-exempt: real-filesystem installer and updater end-to-end, slow; the full suite runs it
// The art profile across re-installs, on REAL temp dirs: an update keeps the profile and its file
// set, a re-install without flags keeps it, and `install-into.mjs --engine godot` over an art install
// is a supported promotion to a normal full install (installProfile removed, art-only files gone).
// The source is cut down; install-profile-art.test.mjs pins the file set of the full art install.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { hashContent } from "./install-into.mjs";
import { installEnv, preparedProject, smallSource } from "./lib/prepared-project-testkit.mjs";
import { fixedGitDir, makeTempDir } from "./lib/test-tmp.mjs";
import { signedTestSource } from "./lib/update-release-testkit.mjs";

process.env.GIT_DIR = fixedGitDir(); // the installer asks for this checkout's commit
const SRC = smallSource();
const INSTALL = join(SRC, ".playdreams/scripts/install-into.mjs");

const run = (args, cwd = SRC) =>
  execFileSync(process.execPath, args, {
    windowsHide: true,
    cwd,
    encoding: "utf8",
    stdio: "pipe",
    env: installEnv(),
    timeout: 240_000,
  });
const walk = (root, d = root) =>
  readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? walk(root, join(d, e.name))
      : [relative(root, join(d, e.name)).replaceAll("\\", "/")],
  );
const shipped = (root) => walk(root).filter((f) => !f.startsWith(".playdreams/var/"));
const cfg = (root) => JSON.parse(readFileSync(join(root, ".playdreams/config.json"), "utf8"));
const read = (root, rel) => readFileSync(join(root, rel), "utf8");
const artInstall = () => preparedProject(SRC, "--profile", "art").copy("art-promote-");

test("update-harness keeps the art profile, its file set and its settings", () => {
  const t = artInstall();
  const before = shipped(t);
  const settings = read(t, ".claude/settings.json");
  const source = signedTestSource(SRC, t);
  run([join(t, ".playdreams/scripts/update-harness.mjs"), "--source", source, "--force"], t);
  assert.equal(cfg(t).installProfile, "art");
  const after = shipped(t);
  assert.deepEqual(
    {
      added: after.filter((f) => !before.includes(f)),
      gone: before.filter((f) => !after.includes(f)),
    },
    { added: [], gone: [] },
  );
  assert.equal(read(t, ".claude/settings.json"), settings, "no full-harness migration touched it");
  assert.deepEqual(Object.keys(JSON.parse(read(t, ".mcp.json")).mcpServers), ["playdreams"]);
});

test("a re-install without flags keeps the profile; --profile art over a full install is refused", () => {
  const t = artInstall();
  run([INSTALL, t]);
  assert.equal(cfg(t).installProfile, "art");
  assert.ok(!existsSync(join(t, "_bmad")));
  const full = makeTempDir("art-refuse-");
  run([INSTALL, full, "--engine", "web", "--no-tools"]);
  assert.throws(() => run([INSTALL, full, "--profile", "art"]), /full web install/);
  assert.throws(() => run([INSTALL, full, "--profile", "art", "--engine", "web"]), /not both/);
});

test("--engine godot over an art install promotes it to a normal full install", () => {
  const t = artInstall();
  run([INSTALL, t, "--engine", "godot", "--no-tools"]);
  const c = cfg(t);
  assert.equal(c.installProfile, undefined);
  assert.equal(c.engine, "godot");
  const files = shipped(t);
  assert.deepEqual(
    files.filter((f) =>
      /^\.playdreams\/profiles\/|hooks\/art-(pretool|stop)-dispatch\.mjs$/.test(f),
    ),
    [],
    "art-only files are removed",
  );
  for (const rel of ["_bmad/", ".playdreams/engines/godot/", ".claude/agents/civi.md"])
    assert.ok(
      files.some((f) => f.startsWith(rel)),
      rel,
    );
  // The stock art seeds were replaced by the full ones.
  for (const rel of ["CLAUDE.md", ".claude/settings.json", ".claude/commands/jen.md"])
    assert.equal(hashContent(read(t, rel)), hashContent(read(SRC, rel)), rel);
  assert.ok(Object.keys(JSON.parse(read(t, ".mcp.json")).mcpServers).length > 1);
  const check = run([join(t, ".playdreams/scripts/projection-build.mjs"), "--check"], t);
  assert.match(check, /OK/);
});
