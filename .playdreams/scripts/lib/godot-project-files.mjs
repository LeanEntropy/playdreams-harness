// What the studio's Godot pictures need to know about a game's files, without starting Godot.
//   projectStamp(gameDir, { skip })   -> Map(path -> "size time"), as Godot would see the project
//   stampChanges(before, after)       -> the paths that were added, changed or removed
//   godotEditorOpen(gameDir)          -> whether a Godot is open on it: true, false or "maybe"
import { readdir, realpath, stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { execFile } from "./env-child.mjs";
import { systemTool } from "./windows-tools.mjs";

// Godot loads none of these, and notes and logs change all the time.
const NOISE = /\.(md|log|jsonl|tmp|bak)$/i;
// Of Godot's own folder only what an import writes: an open editor rewrites the rest at will.
const IMPORTS = ".godot/imported";
const CLASSES = ".godot/global_script_class_cache.cfg";
const BATCH = 64;
const DEEPEST = 64; // a junction to a volume's own name is no link to Node, and could lead in a circle

const isFolder = (path) =>
  stat(path).then(
    (s) => s.isDirectory(),
    () => false,
  );

export async function projectStamp(gameDir, { skip = [], imports = true } = {}) {
  const left = new Set(skip.map((dir) => resolve(dir)));
  const files = [];
  // Godot also loads from linked folders. Each is read once, under its real path, however many links
  // lead to it, so links in a circle end. One that holds the game itself is no part of it.
  const real = await realpath(gameDir).catch(() => resolve(gameDir));
  const linked = new Set();
  async function follow(at) {
    const to = await realpath(at).catch(() => null);
    if (!to || linked.has(to) || `${real}${sep}`.startsWith(to.endsWith(sep) ? to : `${to}${sep}`))
      return;
    linked.add(to);
    await walk(to, 0);
  }
  /** `rel`: below the game, or the full path of a linked folder. */
  async function walk(rel, depth) {
    const at = resolve(gameDir, rel);
    if (depth > DEEPEST || (left.has(at) && !linked.has(rel))) return;
    const entries = await readdir(at, { withFileTypes: true }).catch(() => []);
    if (rel && entries.some((e) => e.name === ".gdignore")) return;
    const inside = [];
    for (const e of entries) {
      if (e.name.startsWith(".")) continue;
      const path = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) inside.push(walk(path, depth + 1));
      else if (e.isSymbolicLink() && (await isFolder(join(at, e.name))))
        inside.push(follow(join(at, e.name)));
      else if (!NOISE.test(e.name)) files.push(path);
    }
    await Promise.all(inside);
  }
  await walk("", 0);
  if (imports) {
    files.push(CLASSES);
    for (const name of await readdir(join(gameDir, IMPORTS)).catch(() => []))
      files.push(`${IMPORTS}/${name}`);
  }
  const stamp = new Map();
  for (let i = 0; i < files.length; i += BATCH)
    await Promise.all(
      files.slice(i, i + BATCH).map(async (path) => {
        const s = await stat(resolve(gameDir, path)).catch(() => null);
        if (s) stamp.set(path, `${s.size} ${s.mtimeMs}`);
      }),
    );
  return stamp;
}

export function stampChanges(before, after) {
  const changed = [...after].filter(([path, s]) => before.get(path) !== s).map(([path]) => path);
  return [...changed, ...[...before.keys()].filter((path) => !after.has(path))].sort();
}

const LIST =
  "@(Get-CimInstance Win32_Process -Filter \"Name like '%godot%'\" | Select-Object ProcessId,CommandLine) | ConvertTo-Json -Compress";

const listGodots = () =>
  new Promise((done, fail) => {
    const { file, options } = systemTool("powershell");
    execFile(
      file,
      ["-NoProfile", "-NonInteractive", "-Command", LIST],
      { ...options, timeout: 20000 },
      (e, out) => {
        if (e) return fail(e);
        const rows = out.trim() ? JSON.parse(out) : [];
        done((Array.isArray(rows) ? rows : [rows]).map((r) => r.CommandLine));
      },
    );
  });

const plain = (path) => path.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();

/** Of another program only the command line can be seen, not the folder it was started in. */
const fullPath = (path) =>
  (process.platform === "win32" ? /^([a-z]:[\\/]|[\\/]{2})/i : /^\//).test(path);

/** "maybe": it names no project or only a relative path, cannot be read, or plays this game. */
export async function godotEditorOpen(gameDir, { list = listGodots } = {}) {
  const here = plain(resolve(gameDir));
  let lines;
  try {
    lines = await list();
  } catch {
    return "maybe";
  }
  const opened = lines.map((line) => {
    if (typeof line !== "string") return "maybe";
    // The project list, and this studio's own picture process.
    if (/--project-manager|(^|\s)-p(\s|$)|character_preview\.gd/.test(line)) return false;
    const path =
      /--path[\s=]+(?:"([^"]+)"|(\S+))/.exec(line) ??
      /(?:"([^"]+)|(\S+))[\\/]project\.godot/i.exec(line);
    const named = path?.[1] ?? path?.[2];
    const editor = /(^|\s)(-e|--editor)(\s|$)|[\\/]project\.godot/i.test(line);
    if (named && fullPath(named)) return plain(resolve(named)) === here && (editor || "maybe");
    return (editor || !!named) && "maybe";
  });
  return opened.includes(true) || (opened.includes("maybe") && "maybe");
}
