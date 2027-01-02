// The folder that `store-deploy.mjs bundle` hands to a person. It has to hold this bundle and nothing
// else: an app left there by an earlier run looks as checked as the new one beside it. So the folders
// that bundle makes are emptied first, and the copied app is compared with the hash that was checked.
//
// Nothing that bundle did not make is ever deleted. bundle-report.json lists what it wrote, with
// hashes. Anything else is moved to a folder next to it, or, in a folder the person chose with --out,
// stops the command. No link or junction is followed.
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { sha256File } from "../release-verify-core.mjs";
import { escapesDir } from "./win-cmd.mjs";

export class BundleFolderError extends Error {}
const stop = (msg) => {
  throw new BundleFolderError(msg);
};

const FOLDERS = ["binary", "images", "listing"];
const REPORT = "bundle-report.json";
const PAGES = [REPORT, "CHECKLIST.md", "COPY-PASTE.md"];
const SYSTEM = /^(?:\.DS_Store|Thumbs\.db|desktop\.ini)$/i; // written by the file manager
const slashes = (p) => p.replaceAll("\\", "/");
const info = (p) => lstatSync(p, { throwIfNoEntry: false });

/** Every file and folder under `rel`, folders after what they hold. A link stops the command. */
function walk(outDir, rel, found = { files: [], dirs: [] }) {
  const abs = path.join(outDir, rel);
  const st = info(abs);
  if (!st) return found;
  if (st.isSymbolicLink())
    stop(`${abs} is a link to another place. Nothing was changed. Remove the link and try again`);
  if (st.isDirectory()) {
    for (const name of readdirSync(abs)) walk(outDir, rel ? `${rel}/${name}` : name, found);
    found.dirs.push(rel);
  } else found.files.push(rel);
  return found;
}

/** What the last bundle here wrote: Map of path → hash, or null when there is no such list. */
function lastBundle(outDir) {
  try {
    const { store, files } = JSON.parse(readFileSync(path.join(outDir, REPORT), "utf8"));
    if (!store || !Array.isArray(files)) return null;
    return new Map(files.map((f) => [f.path, f.sha256]));
  } catch {
    return null;
  }
}

const inside = (dir, file) => {
  const rel = path.relative(dir, file);
  return !!rel && !escapesDir(rel);
};
const some = (list) =>
  `${list.slice(0, 5).join(", ")}${list.length > 5 ? ` and ${list.length - 5} more` : ""}`;

/**
 * What emptying the folder means, without changing anything: { mine, other, dirs }. `chosen` is true
 * for a folder given with --out, `sources` are the files that the new bundle is made from.
 */
export function readBundleFolder({ outDir, chosen, sources = [] }) {
  for (const dir of chosen ? [outDir] : [path.dirname(outDir), outDir]) {
    const st = info(dir);
    if (st?.isSymbolicLink()) stop(`${dir} is a link to another place. Nothing was changed`);
    if (st && !st.isDirectory()) stop(`${dir} is a file, not a folder`);
  }
  const used = sources.find((s) => s && inside(outDir, s));
  if (used) stop(`${used} lies in the folder this command empties. Give the original file instead`);
  const last = lastBundle(outDir);
  const { files, dirs } = { files: [], dirs: [] };
  for (const f of FOLDERS) walk(outDir, f, { files, dirs });
  const made = (f) => last?.get(f) === sha256File(path.join(outDir, f));
  const [mine, other] = [[], []];
  for (const f of files) (made(f) || SYSTEM.test(path.basename(f)) ? mine : other).push(f);
  if (chosen && info(outDir)) {
    const beside = readdirSync(outDir).filter(
      (n) => !FOLDERS.includes(n) && !SYSTEM.test(n) && !(last && PAGES.includes(n)),
    );
    const strange = [...beside, ...other];
    if (strange.length)
      stop(
        `${outDir} holds things this command did not make: ${some(strange)}. Nothing was changed. Choose an empty folder with --out, or move them away`,
      );
  }
  return { mine, other, dirs };
}

/** Empty the folder. → { removed, kept }: how many files went, and where the others were moved to. */
export function emptyBundleFolder({ outDir, now = new Date(), ...rest }) {
  const { mine, other, dirs } = readBundleFolder({ outDir, ...rest });
  // First of all, so that a run that stops halfway leaves no page that says "ready".
  for (const p of PAGES) rmSync(path.join(outDir, p), { force: true });
  let kept = null;
  if (other.length) {
    const stamp = now.toISOString().replace(/[:.]/g, "-");
    kept = `${outDir}-kept-${stamp}`;
    if (existsSync(kept)) stop(`${kept} is already there. Try again`);
    for (const f of other) {
      mkdirSync(path.dirname(path.join(kept, f)), { recursive: true });
      renameSync(path.join(outDir, f), path.join(kept, f));
    }
  }
  for (const f of mine) rmSync(path.join(outDir, f));
  for (const d of dirs) rmdirSync(path.join(outDir, d)); // fails when something new is in it
  return { removed: mine.length, kept };
}

/** Copy the app, and keep the copy only when it is the very file that was checked. */
export function copyChecked({ from, to, sha256 }) {
  mkdirSync(path.dirname(to), { recursive: true });
  copyFileSync(from, to);
  if (sha256 && sha256File(to) === sha256) return;
  rmSync(to, { force: true });
  stop(
    `the copy of ${path.basename(from)} is not the file that was checked: it changed meanwhile. There is nothing to upload in this folder. Run the command again`,
  );
}

/** The `files` list of bundle-report.json. */
export const listFiles = (outDir, written) =>
  written
    .filter((f) => !PAGES.includes(f))
    .map((f) => ({ path: f, sha256: sha256File(path.join(outDir, f)) }));

/** The same value with every path of this computer cut down to its part inside the project. */
export function withoutPaths(value, roots) {
  const cut = [
    ...roots.filter(Boolean).map((r) => [path.resolve(r), ""]),
    [os.homedir(), "~/"],
  ].flatMap(([dir, to]) => [
    [dir, to],
    [slashes(dir), to],
  ]);
  const text = (s) => {
    let out = s;
    for (const [dir, to] of cut)
      for (let at = find(out, dir); at >= 0; at = find(out, dir)) {
        const rest = out.slice(at + dir.length);
        const end = /^[^\s"'`;,()|]*/.exec(rest)[0];
        out = `${out.slice(0, at)}${to + slashes(end).replace(/^\/+/, "") || "."}${rest.slice(end.length)}`;
      }
    return out;
  };
  const deep = (v) =>
    typeof v === "string"
      ? text(v)
      : Array.isArray(v)
        ? v.map(deep)
        : v && typeof v === "object"
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x)]))
          : v;
  return deep(value);
}

// Windows does not mind upper or lower case. The folder has to end there: C:/game is not C:/game-2.
function find(text, dir) {
  const same = process.platform === "win32" ? (s) => s.toLowerCase() : (s) => s;
  const [t, d] = [same(text), same(dir)];
  for (let at = t.indexOf(d); at >= 0; at = t.indexOf(d, at + 1))
    if (!/[\w.-]/.test(t[at + d.length] ?? "")) return at;
  return -1;
}
