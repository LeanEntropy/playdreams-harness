// Imports a game into Godot when the user clicks "Import in Godot" (design 2026-12-23, 4.3). It does
// what opening the editor does: it updates .godot and writes .import and .uid files. The page's own
// route is the only caller, with the page key; no tool or picture request reaches this file's work.
import { realpathSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { execFile } from "./lib/env-child.mjs";
import { runGodotImport } from "./lib/godot-import.mjs";
import { projectStamp, stampChanges } from "./lib/godot-project-files.mjs";

const SHOWN = 200;
export const MAYBE_OPEN =
  "Godot may have this game open in another window. Switch to it, and it imports by itself, or close it and try again.";
const refusal = (code, error) => ({ ok: false, code, error });

/**
 * A file with its full path, on Windows on a local drive: "godot.exe" or "\\tools\\godot.exe" would
 * depend on the current folder, and a network or device path is not this computer's Godot. Where it
 * comes from does not matter: GODOT_BIN in the project's .env is the documented setting.
 */
export function usableGodot(bin, { platform = process.platform } = {}) {
  const full = platform === "win32" ? /^[a-z]:[\\/](?![\\/])/i : /^\//;
  if (typeof bin !== "string" || !full.test(bin)) return false;
  const path = realpathOf(bin);
  return !!path && full.test(path) && statSync(path).isFile();
}
const realpathOf = (path) => {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
};

/** "4.8" of the Godot at `bin`, or null. */
export const godotVersion = (bin) =>
  new Promise((done) =>
    execFile(
      bin,
      ["--version"],
      { cwd: dirname(bin), windowsHide: true, timeout: 20000 },
      (_e, out) => done(/^(\d+\.\d+)\./m.exec(out ?? "")?.[1] ?? null),
    ),
  );

/**
 * `closePreview()` closes the studio's own Godot, and `still()` says whether the page's project is
 * still the open one. Every check is made here, just before the start, whatever the page showed.
 */
export async function importGame({
  gameDir,
  bin,
  project,
  closePreview,
  editorOpen,
  still,
  version = godotVersion,
  run = runGodotImport,
  stamp = projectStamp,
}) {
  if (!usableGodot(bin))
    return refusal("NO_GODOT", "Godot was not found. Set its path in the project settings.");
  if (!(await closePreview())) return refusal("STUCK", "Godot could not be closed.");
  const found = await version(bin);
  if (!found)
    return refusal(
      "NO_GODOT",
      "Godot did not say its version. Check its path in the project settings.",
    );
  if (project && project !== found)
    return refusal(
      "OTHER_VERSION",
      `This game was made with Godot ${project}, and Godot ${found} was found. Import it in Godot ${project}.`,
    );
  const editor = await editorOpen(gameDir);
  if (editor)
    return refusal(
      "EDITOR_OPEN",
      editor === "maybe"
        ? MAYBE_OPEN
        : "Godot is open. Switch to its editor, which imports by itself.",
    );
  const before = await stamp(gameDir, { imports: false });
  if (!still()) return refusal("STALE", "The project changed. Open the character again.");
  const result = await run({ godotBin: bin, projectDir: gameDir });
  const changed = stampChanges(before, await stamp(gameDir, { imports: false }));
  const files = { changed: changed.slice(0, SHOWN), total: changed.length };
  return result.ok
    ? { ok: true, version: found, ...files }
    : { ...refusal("IMPORT", `Godot could not import the game: ${result.reason}.`), ...files };
}
