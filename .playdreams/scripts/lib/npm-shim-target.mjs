// The real target of an npm `cmd-shim` .cmd, so a launcher can spawn it with no cmd.exe in between.
// npm writes a fixed format: the target is a quoted `"%dp0%\<relative path>"` (older shims spell it
// `"%~dp0\<relative path>"`), run with `%*`, and `"%dp0%\node.exe"` names an optional bundled node.
// → { file } for a native .exe/.com target, { file: process.execPath, args: [script] } for a .js/
// .cjs/.mjs target, or null for anything else: not a cmd-shim, a missing target, or a target whose
// canonical path leaves the shim's own directory tree (a crafted `..\` or a junction out).
import nodeFs from "node:fs";
import nodePath from "node:path";
import { escapesDir } from "./win-cmd.mjs";

const P = nodePath.win32;
const TARGET = /"%(?:dp0%|~dp0)\\?([^"%]+)"/gi;

const real = (fs, p) => {
  try {
    return fs.realpathSync?.native ? fs.realpathSync.native(p) : (fs.realpathSync?.(p) ?? p);
  } catch {
    return null;
  }
};

export function shimTarget(cmdFile, fs = nodeFs, execPath = process.execPath) {
  let text;
  try {
    text = String(fs.readFileSync(cmdFile, "utf8"));
  } catch {
    return null;
  }
  if (!text.includes("%*")) return null;
  const rels = [...text.matchAll(TARGET)]
    .map((m) => m[1].replace(/^[\\/]+/, ""))
    .filter((r) => r.toLowerCase() !== "node.exe");
  const rel = rels.at(-1);
  if (!rel) return null;
  const dir = P.dirname(cmdFile);
  const file = P.join(dir, rel);
  if (!fs.existsSync(file)) return null;
  const realDir = real(fs, dir);
  const realFile = real(fs, file);
  if (!realDir || !realFile) return null;
  const inside = P.relative(realDir.toLowerCase(), realFile.toLowerCase());
  if (inside === "" || escapesDir(inside, P)) return null;
  if (/\.(exe|com)$/i.test(file)) return { file };
  if (/\.(js|cjs|mjs)$/i.test(file)) return { file: execPath, args: [file] };
  return null;
}
