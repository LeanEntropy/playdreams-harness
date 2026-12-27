// import-finish — did THIS import pass get to its end? Godot writes .godot/editor/filesystem_cache<N>
// after the first scan of every start, once everything is re-imported, also when there was nothing to
// import (4.6 to 4.8). A cache that an earlier pass filled says nothing about this one; this file does.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const LIST = /^filesystem_cache\d*$/;

/** The time and size of Godot's file list, or null when there is none. */
export function finishStamp(projectDir) {
  const dir = path.join(projectDir, ".godot", "editor");
  try {
    const marks = readdirSync(dir)
      .filter((name) => LIST.test(name))
      .map((name) => {
        const s = statSync(path.join(dir, name));
        return `${name} ${s.mtimeMs} ${s.size}`;
      });
    return marks.length ? marks.sort().join("\n") : null;
  } catch {
    return null;
  }
}

/** The sidecars in `files`: `failed` to import, and those whose imported files are `lost`. */
export function importedFiles(projectDir, files) {
  const out = { failed: [], lost: [] };
  for (const f of files.filter((x) => x.endsWith(".import"))) {
    let text;
    try {
      text = readFileSync(path.join(projectDir, f), "utf8");
    } catch {
      continue;
    }
    const asset = f.replace(/\.import$/, "");
    if (/^valid=false\s*$/m.test(text)) out.failed.push(asset);
    const made = /^dest_files=\[(.*)\]\s*$/m.exec(text)?.[1] ?? "";
    const there = (p) => existsSync(path.join(projectDir, p));
    if (![...made.matchAll(/"res:\/\/([^"]+)"/g)].every(([, p]) => there(p))) out.lost.push(asset);
  }
  return out;
}

const some = (list) => list.slice(0, 5).join(", ") + (list.length > 5 ? ", …" : "");

export const CRASH_NOTE = "Godot crashed while closing, after the import had finished";
export const NO_LIST_NOTE =
  "Godot left no list of files in .godot/editor, so the end of the import could not be checked";
export const failedNote = (failed) =>
  `${failed.length} asset(s) could not be imported by Godot: ${some(failed)}`;
export const lostNote = (lost) =>
  `the imported files of ${lost.length} asset(s) are missing: ${some(lost)}`;
