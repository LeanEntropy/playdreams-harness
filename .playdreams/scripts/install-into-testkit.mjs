// Shared fixtures for the install-into*.test.mjs and install-customization-*.test.mjs files: the
// repo root, the harness-repo marker, the mock-fs source trees several files install from, and the
// real-fs helpers. No test lives here; it ships beside the tests that import it.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hashContent, SEED_HASHES_PATH } from "./install-into.mjs";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
// HARNESS-REPO-ONLY marker: the dev dir never ships, so its presence means the harness repo.
export const isHarnessRepo = existsSync(join(REPO_ROOT, "harness-dev"));

export const SHOT = "autoloads/screenshot.gd";

// Uses REAL SEED_IF_ABSENT members so install() actually classifies them:
// new-game.md (customized), reconcile.md (current), .mcp.json (state seed), CLAUDE.md (project-owned).
export const NEWG = ".claude/commands/new-game.md";
export const RECON = ".claude/commands/reconcile.md";
export function seedSplitFs(extra = {}) {
  const files = {
    ".playdreams/template-manifest.json": JSON.stringify({
      managed: { files: [NEWG, RECON, ".mcp.json", "CLAUDE.md"], directories: [] },
    }),
    [SEED_HASHES_PATH]: JSON.stringify({
      [NEWG]: [hashContent("v1")],
      [RECON]: [hashContent("recon-current")],
    }),
    [NEWG]: "v2-new", // source = new stock
    [RECON]: "recon-current", // source
    ".mcp.json": "{src}", // source (state seed — no hash list)
    "CLAUDE.md": "harness stock", // source (project-owned — no hash list → never classified/sidecar'd)
    [`target/${NEWG}`]: "hand-edited", // customized (not in stock list, != source)
    [`target/${RECON}`]: "recon-current", // current (identical to source)
    "target/.mcp.json": "{hand}", // state seed → preserved (skipped)
    "target/CLAUDE.md": "my custom claude", // project-owned → preserved, NEVER sidecar'd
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

export function shotFs(extra = {}) {
  const files = {
    ".playdreams/template-manifest.json": JSON.stringify({
      managed: { files: [SHOT], directories: [] },
    }),
    [SHOT]: "extends Node\n",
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

// --- real-fs customization fixtures ---
// The two modules the consumer report documents as silently clobbered, plus the data file.
export const EMIT = ".playdreams/scripts/emit-godot.mjs";
export const UIRES = ".playdreams/scripts/ui-resolve.mjs";
export const GODOT_MAP = ".playdreams/engine-maps/godot.json";
export const HOOK = ".playdreams/hooks/session-banner.mjs";
export const UPGRADE_CMD = ".claude/commands/upgrade-engine.md";
export const MARKER = "\nexport const PROJECT_MARKER = 42;\n";

export const readT = (root, rel) => readFileSync(join(root, rel), "utf8");
export const appendT = (root, rel, text) => writeFileSync(join(root, rel), readT(root, rel) + text);
