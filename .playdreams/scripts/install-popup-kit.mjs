#!/usr/bin/env node
// Adopt the harness-shipped Popup Kit (bl-004 P5) INTO a Godot game.
// Run FROM a harness-installed project:
//   node .playdreams/scripts/install-popup-kit.mjs [--game-dir <d>] [--dry-run] [--force]
//
// The kit is a SHARED HELPER staged at `.playdreams/code-templates/popup_kit/` (copied there by
// install-into.mjs like ScreenManager.gd / TouchInputHelper.gd). This script activates it in the
// game: it drops the framework tree under `<gameDir>/ui/popup_kit/` (→ res://ui/popup_kit/) and
// registers the `UISkin` autoload in `<gameDir>/project.godot`. After that a game only supplies its
// own skins (res://ui/skins/) + concrete popups — the framework carries no game coupling.
//
// The pure fns (autoloadPath / withUISkinAutoload) are unit-tested (install-popup-kit.test.mjs).
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// The kit installs at this fixed res:// path so every game's autoload + internal res:// self-refs
// (PopupSkinContract.DEFAULT_PATH, the component .tscn ext_resources) resolve identically.
export const KIT_RES_DIR = "ui/popup_kit";
export const AUTOLOAD_NAME = "UISkin";

// The Godot autoload value for the kit's SkinManager (res:// is the installed location).
export function autoloadPath() {
  return `${AUTOLOAD_NAME}="*res://${KIT_RES_DIR}/skin_manager.gd"`;
}

// Idempotently ensure the [autoload] section of a project.godot registers UISkin. Returns the new
// text (unchanged if UISkin was already registered anywhere). Appends UISkin as the last entry of an
// existing [autoload] section; creates the section if the file has none.
export function withUISkinAutoload(text) {
  const src = text == null ? "" : String(text);
  // Already registered (any UISkin=... line) → no-op, preserve the user's exact placement.
  if (/^\s*UISkin\s*=/m.test(src)) return src;
  const line = autoloadPath();
  const lines = src.split(/\r?\n/);
  const headerIdx = lines.findIndex((l) => l.trim() === "[autoload]");
  if (headerIdx === -1) {
    // No [autoload] section: append a fresh one at EOF.
    const base = src.length && !src.endsWith("\n") ? src + "\n" : src;
    return `${base}\n[autoload]\n\n${line}\n`;
  }
  // Find the end of the [autoload] section (next "[section]" header, else EOF).
  let end = lines.length;
  for (let i = headerIdx + 1; i < lines.length; i++) {
    if (/^\[[^\]]+\]\s*$/.test(lines[i].trim())) {
      end = i;
      break;
    }
  }
  // Insert after the last non-blank line within the section so the entry sits with its siblings.
  let insertAt = headerIdx + 1;
  for (let i = headerIdx + 1; i < end; i++) if (lines[i].trim() !== "") insertAt = i + 1;
  lines.splice(insertAt, 0, line);
  return lines.join("\n");
}

// Recursively copy a directory tree (files + subdirs). Never deletes.
function copyTree(fsLike, srcDir, dstDir, { dryRun }) {
  const copied = [];
  for (const e of fsLike.readdirSync(srcDir, { withFileTypes: true })) {
    const s = nodePath.join(srcDir, e.name);
    const d = nodePath.join(dstDir, e.name);
    if (e.isDirectory()) {
      copied.push(...copyTree(fsLike, s, d, { dryRun }));
    } else {
      if (!dryRun) {
        fsLike.mkdirSync(nodePath.dirname(d), { recursive: true });
        fsLike.writeFileSync(d, fsLike.readFileSync(s));
      }
      copied.push(d);
    }
  }
  return copied;
}

// Install decision for the kit tree: "copy" (absent), "skip" (present, no force), "overwrite".
export function installDecision({ destExists = false, force = false } = {}) {
  if (!destExists) return "copy";
  return force ? "overwrite" : "skip";
}

// Do the install. Returns a report. Never deletes.
export function installPopupKit({
  fsLike = nodeFs,
  repoRoot,
  gameDir = ".",
  dryRun = false,
  force = false,
} = {}) {
  const srcDir = nodePath.join(repoRoot, ".playdreams", "code-templates", "popup_kit");
  if (!fsLike.existsSync(srcDir)) {
    return { ok: false, error: `kit source missing: ${srcDir}` };
  }
  const gameRoot = nodePath.join(repoRoot, gameDir);
  const destDir = nodePath.join(gameRoot, "ui", "popup_kit");
  const destExists = fsLike.existsSync(destDir);
  const decision = installDecision({ destExists, force });
  const report = { ok: true, decision, copied: [], autoloadChanged: false, projectGodot: null };

  if (decision !== "skip") {
    report.copied = copyTree(fsLike, srcDir, destDir, { dryRun });
  }

  // Register the UISkin autoload in project.godot (idempotent).
  const pg = nodePath.join(gameRoot, "project.godot");
  report.projectGodot = pg;
  if (fsLike.existsSync(pg)) {
    const existing = fsLike.readFileSync(pg, "utf8");
    const merged = withUISkinAutoload(existing);
    if (merged !== existing) {
      if (!dryRun) fsLike.writeFileSync(pg, merged);
      report.autoloadChanged = true;
    }
  } else {
    report.ok = false;
    report.error = `project.godot not found at ${pg} (pass --game-dir)`;
  }
  return report;
}

// --- CLI ---
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (k) => argv.includes(k);
  const opt = (k) => {
    const i = argv.indexOf(k);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const dryRun = flag("--dry-run");
  const force = flag("--force");
  const repoRoot = nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), "..", "..");
  // Resolve the game dir: --game-dir wins; else config.json gameDir; else ".".
  let gameDir = opt("--game-dir");
  if (!gameDir) {
    try {
      const cfg = JSON.parse(
        nodeFs.readFileSync(nodePath.join(repoRoot, ".playdreams", "config.json"), "utf8"),
      );
      gameDir = cfg.gameDir || ".";
    } catch {
      gameDir = ".";
    }
  }

  const report = installPopupKit({ repoRoot, gameDir, dryRun, force });
  if (!report.ok) {
    console.error(`[popup-kit] FAILED: ${report.error}`);
    process.exit(1);
  }
  console.log(`[popup-kit] ${dryRun ? "DRY RUN — " : ""}game-dir: ${gameDir}`);
  if (report.decision === "skip") {
    console.log(
      `[popup-kit] res://${KIT_RES_DIR} already present — kept (pass --force to overwrite the framework files)`,
    );
  } else {
    console.log(
      `[popup-kit] ${report.decision === "overwrite" ? "overwrote" : "installed"} ${report.copied.length} files → res://${KIT_RES_DIR}`,
    );
  }
  console.log(
    report.autoloadChanged
      ? `[popup-kit] registered autoload ${autoloadPath()}`
      : `[popup-kit] autoload ${AUTOLOAD_NAME} already registered`,
  );
  console.log("[popup-kit] next steps:");
  console.log("  1. Create res://ui/skins/skins.json — see ui/popup_kit/README.md (register your");
  console.log('     skins + an optional top-level "default" skin id applied at boot).');
  console.log("  2. Add a skin: copy ui/popup_kit/skins/_template/ → res://ui/skins/<id>/, edit");
  console.log(
    "     skin.spec.json, then: node .playdreams/scripts/emit-popup-skin.mjs --skin <id>",
  );
  console.log("  3. Author popups: New Inherited Scene from res://ui/popup_kit/popup_base.tscn.");
  console.log(
    "  4. (optional) Persist/override the active skin from your own game code by calling",
  );
  console.log(`     ${AUTOLOAD_NAME}.set_active_by_id(<id>) — the kit reads no game state itself.`);
}
