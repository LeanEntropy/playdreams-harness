// unity-ui-detect — record the UI system an EXISTING Unity project already uses, so the harness
// default (UI Toolkit, per the _unity-ui.md decision matrix) never silently switches a UGUI game.
// Run by install() for engine unity (fresh install AND /update-playdreams-harness). Only writes when
// config.json has no `unityUiSystem`; an explicit setting is never overwritten. Evidence: a
// .prefab/.unity file holding a Canvas component (YAML class 223) → ugui; a .uxml/.uss file → uitoolkit.
// Both → the one with more files (noted); a tie or neither → left unset (the matrix default applies).
// Bounded walk of Assets/ only, no spawns.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { resolveUnityDir } from "./unity-art-import.mjs";

export const UITOOLKIT = "uitoolkit";
export const UGUI = "ugui";
const MAX_ENTRIES = 20000;
const MAX_READS = 2000;
// Package-imported samples (TMP Examples ship Canvas scenes) say nothing about the game's own UI.
const SKIP_DIRS = new Set(["Library", "Temp", "obj", "Logs", "TextMesh Pro"]);
const CANVAS = /^--- !u!223 &/m;

export function detectUnityUiSystem(unityDir, fsLike = nodeFs) {
  const counts = { ugui: 0, uitoolkit: 0 };
  const stack = [nodePath.join(unityDir, "Assets")];
  let entries = 0;
  let reads = 0;
  while (stack.length && entries < MAX_ENTRIES) {
    const dir = stack.pop();
    let list;
    try {
      list = fsLike.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of list) {
      if (++entries > MAX_ENTRIES) break;
      const p = nodePath.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) stack.push(p);
        continue;
      }
      const ext = nodePath.extname(e.name).toLowerCase();
      if (ext === ".uxml" || ext === ".uss") counts.uitoolkit++;
      else if ((ext === ".prefab" || ext === ".unity") && reads < MAX_READS) {
        reads++;
        try {
          if (CANVAS.test(fsLike.readFileSync(p, "utf8"))) counts.ugui++;
        } catch {
          /* unreadable asset — no evidence */
        }
      }
    }
  }
  const { ugui, uitoolkit } = counts;
  let system = null;
  if (ugui > uitoolkit) system = UGUI;
  else if (uitoolkit > ugui) system = UITOOLKIT;
  const note =
    ugui && uitoolkit
      ? `both UI systems present (ugui ${ugui}, uitoolkit ${uitoolkit} files)${system ? ` — recorded the majority, ${system}` : " — tie, left unset"}`
      : null;
  return { system, counts, note };
}

// Record the detected system into <targetRoot>/.playdreams/config.json when it has none yet.
// Returns { status: "kept" | "recorded" | "unset" | "no-config", system?, note? }.
export function recordUnityUiSystem({ targetRoot, dryRun = false, fsLike = nodeFs }) {
  const cp = nodePath.join(targetRoot, ".playdreams", "config.json");
  let cfg;
  try {
    cfg = JSON.parse(fsLike.readFileSync(cp, "utf8"));
  } catch {
    return { status: "no-config" };
  }
  if (cfg.unityUiSystem != null) return { status: "kept", system: cfg.unityUiSystem };
  const { system, note } = detectUnityUiSystem(resolveUnityDir(targetRoot, fsLike), fsLike);
  if (!system) return { status: "unset", note };
  if (!dryRun) {
    cfg.unityUiSystem = system;
    fsLike.writeFileSync(cp, `${JSON.stringify(cfg, null, 2)}\n`);
  }
  return { status: "recorded", system, note };
}
