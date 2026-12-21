// @policy-test
// A HAND-AUTHORED COMMAND SHIPS ONLY IF LISTED. install-into.mjs copies .claude/commands/*.md by
// managed.files, never by directory, so a new command that is not listed silently never reaches a
// game project (save-context-with-prompt.md and read-video.md both did). Both directions: every
// command on disk is listed, and every listed command exists. Dev-repo only — deliberately NOT in
// managed.files, because an installed project keeps its own unlisted commands in the same folder.
import assert from "node:assert/strict";
import nodeFs, { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { withManifestOverlay } from "./lib/manifest-overlay.mjs";
import { withOverlayFs } from "./lib/private-overlay.mjs";
import { repoRoot } from "./paths.mjs";

const REPO_ROOT = repoRoot(import.meta.url);
const MANIFEST = join(REPO_ROOT, ".playdreams", "template-manifest.json");
const COMMANDS = ".claude/commands/";
// The tree as install() reads it: the checkout seen through its optional private overlay.
const { existsSync, readdirSync } = withOverlayFs(nodeFs, REPO_ROOT);

// + the optional private overlay (lib/manifest-overlay.mjs): its commands are listed there instead.
const manifest = withManifestOverlay(JSON.parse(readFileSync(MANIFEST, "utf8")), REPO_ROOT);
const files = (manifest.managed.files || []).map((p) => p.replaceAll("\\", "/"));
const listed = files.filter((p) => p.startsWith(COMMANDS));

test("MANIFEST POLICY: every .claude/commands/*.md on disk is in managed.files", () => {
  const onDisk = readdirSync(join(REPO_ROOT, COMMANDS))
    .filter((n) => n.endsWith(".md"))
    .map((n) => COMMANDS + n);
  const missing = onDisk.filter((p) => !listed.includes(p));
  assert.deepEqual(
    missing,
    [],
    "these commands exist but are not in managed.files, so install/update never ships them:\n  " +
      missing.join("\n  "),
  );
});

test("MANIFEST POLICY: every listed .claude/commands/* path exists on disk", () => {
  const absent = listed.filter((p) => !existsSync(join(REPO_ROOT, p)));
  assert.deepEqual(
    absent,
    [],
    `listed in managed.files but missing on disk:\n  ${absent.join("\n  ")}`,
  );
});

// A snapshot of Claude Code's built-in slash commands — extend it when Claude Code ships a new one.
// A harness command or skill that takes one of these names is shadowed by (or shadows) the
// built-in: the harness `/status` did, which is why it is `/game-status` now.
const CLAUDE_CODE_BUILTINS = [
  "status",
  "help",
  "clear",
  "compact",
  "config",
  "cost",
  "doctor",
  "init",
  "login",
  "logout",
  "memory",
  "model",
  "permissions",
  "review",
  "agents",
  "mcp",
  "hooks",
  "resume",
  "export",
  "context",
  "add-dir",
  "bug",
  "pr-comments",
  "terminal-setup",
  "vim",
  "release-notes",
  "upgrade",
  "usage",
  "plugin",
  "ide",
  "fast",
  "rewind",
];

function shippedNames() {
  const names = readdirSync(join(REPO_ROOT, COMMANDS))
    .filter((n) => n.endsWith(".md"))
    .map((n) => n.slice(0, -3));
  const skillRoots = [join(REPO_ROOT, ".playdreams", "skills")];
  const engines = join(REPO_ROOT, ".playdreams", "engines");
  for (const e of readdirSync(engines)) skillRoots.push(join(engines, e, "skills"));
  for (const root of skillRoots)
    if (existsSync(root))
      for (const d of readdirSync(root, { withFileTypes: true }))
        if (d.isDirectory()) names.push(d.name);
  return names;
}

test("no harness command or skill takes a Claude Code built-in command's name", () => {
  const names = shippedNames();
  assert.ok(names.includes("game-status"), "sanity: the command scan found /game-status");
  const clashes = names.filter((n) => CLAUDE_CODE_BUILTINS.includes(n));
  assert.deepEqual(clashes, [], `these collide with Claude Code built-ins: ${clashes.join(", ")}`);
});

test("the retired /status command is removed from installed projects on update", () => {
  assert.ok(!existsSync(join(REPO_ROOT, COMMANDS, "status.md")), "status.md is renamed away");
  assert.ok(
    (manifest.managed.removeIfPresent || []).includes(".claude/commands/status.md"),
    "an old install still holds status.md — removeIfPresent must delete it",
  );
});
