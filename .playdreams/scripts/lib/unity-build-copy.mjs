// The build copy of a Unity project. unity-build.mjs builds there, never in the game folder, because
// Unity 6000.7 writes into the project it builds: ProjectSettings files on the first profile build,
// `.utmp/` and `build/` on every Android build. The copy keeps its own Library, so only the first
// build imports everything.
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { sameProject } from "../unity-project-lock.mjs";
import { escapesDir } from "./win-cmd.mjs";

export const COPY_MARKER = "playdreams-build-copy.json";
/** Made by Unity in the copy, and kept there between builds. */
const KEPT = ["library", "temp", "logs", ".utmp"];
/** Never copied, at the top level only. Folders with a leading dot (.git, .vs) are skipped too. */
const NOT_COPIED = [...KEPT, "builds", "obj", "node_modules"];

/** Is `p` this folder, or inside it? */
export function isInside(dir, p) {
  if (sameProject(dir, p)) return true;
  const rel = path.relative(path.resolve(dir), path.resolve(p));
  return !escapesDir(rel);
}

const isDir = (p) => statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false;

function sameFile(a, b) {
  return b?.isFile() && a.size === b.size && Math.abs(a.mtimeMs - b.mtimeMs) < 2;
}

function mirror(src, dest, { top, avoid, parents, count }) {
  const real = realpathSync(src);
  if (parents.includes(real)) throw new Error(`${src} is a link to a folder that contains it`);
  mkdirSync(dest, { recursive: true });
  const names = readdirSync(src).filter(
    (n) =>
      !(
        top &&
        isDir(path.join(src, n)) &&
        (n.startsWith(".") || NOT_COPIED.includes(n.toLowerCase()))
      ),
  );
  // Deletes come first: on Windows a file renamed only in upper and lower case is the same path.
  const wanted = new Set(names);
  for (const n of readdirSync(dest))
    if (!wanted.has(n) && !(top && (n === COPY_MARKER || KEPT.includes(n.toLowerCase()))))
      rmSync(path.join(dest, n), { recursive: true, force: true });
  for (const n of names) {
    const from = path.join(src, n);
    const to = path.join(dest, n);
    if (avoid.some((a) => sameProject(a, from))) continue;
    const s = statSync(from); // follows links: the copy holds plain files. A broken link throws.
    const d = statSync(to, { throwIfNoEntry: false });
    if (d && d.isDirectory() !== s.isDirectory()) rmSync(to, { recursive: true, force: true });
    if (s.isDirectory())
      mirror(from, to, { top: false, avoid, parents: [...parents, real], count });
    else if (!sameFile(s, d)) {
      if (d) rmSync(to, { force: true });
      copyFileSync(from, to);
      chmodSync(to, 0o644); // a read-only source file (some version control) must stay replaceable
      utimesSync(to, s.atimeMs / 1000, s.mtimeMs / 1000);
      count.copied++;
    }
  }
}

/** `file:` packages outside the project have paths relative to Packages/: make them absolute. */
function fixPackagePaths(project, copy) {
  for (const f of ["manifest.json", "packages-lock.json"]) {
    const file = path.join(copy, "Packages", f);
    if (!existsSync(file)) continue;
    const text = readFileSync(file, "utf8");
    const next = text.replace(/"file:([^"]+)"/g, (all, p) => {
      const abs = path.resolve(project, "Packages", p);
      return path.isAbsolute(p) || isInside(project, abs)
        ? all
        : `"file:${abs.replaceAll("\\", "/")}"`;
    });
    if (next !== text) writeFileSync(file, next);
  }
}

/**
 * Make `copy` equal to `project`, apart from the folders above -> { copied } (files written).
 * Throws when `copy` holds something that is not this project's build copy: this function deletes.
 */
export function syncBuildCopy(project, copy) {
  const marker = path.join(copy, COPY_MARKER);
  if (existsSync(copy) && readdirSync(copy).length) {
    let source = null;
    try {
      source = JSON.parse(readFileSync(marker, "utf8")).source;
    } catch {
      /* no marker: not ours */
    }
    if (!source || !sameProject(source, project))
      throw new Error(`${copy} is not empty and is not the build copy of ${project}`);
  }
  mkdirSync(copy, { recursive: true });
  writeFileSync(marker, `${JSON.stringify({ source: path.resolve(project) })}\n`);
  const count = { copied: 0 };
  mirror(project, copy, { top: true, avoid: [copy], parents: [], count });
  fixPackagePaths(project, copy);
  return count;
}
