// The one folder that a protected Godot may write to. The game's code can put anything in there, also a
// junction in place of a folder or of the folder itself, so the studio follows no link in it. Its life:
//   1. sweep   leftovers of a studio that crashed: only when that studio and its helper have ended
//   2. create  a new folder with a name of its own, in a parent that keeps normal rights
//   3. fill    `pictures` and the kept shader caches, while no low-integrity program can write there
//   4. open    it to low integrity: the last step before the start
//   5. run     the studio makes and removes nothing in it. A picture is read through a handle that is
//              checked, after it was opened, to be the plain file at that exact place
//   6. end     Windows confirmed that Godot and everything it started has ended; else 1 does the rest
//   7. close   it to low integrity again, against any other such program
//   8. keep    the shader caches, plain files only, and only after a run that drew and did not crash
//   9. remove  it. A link is removed as a link
// The kept caches come from a program that is not trusted. They are bytes for the graphics driver: a
// damaged or made-up one could crash or misuse it. So they are used only by the next protected start of
// the same game, a Godot that ends by itself throws them away, and they are nowhere that the user's own
// Godot looks: it keeps its caches in the user's application data and in the project.
//   privateFolder({ home, key }) -> { folder, pictures, prepare, read, finish }
import { randomBytes } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { execFile } from "./env-child.mjs";
import { systemTool } from "./windows-tools.mjs";

const CACHES = new Set(["shader_cache", "vulkan", "d3d12", "metal"]);
const MAX_FILE = 64n * 1024n * 1024n;
const MAX_CACHE = 512n * 1024n * 1024n;
// What Windows calls the two levels. Contents follow the folder; /L never leaves it through a link.
const LEVEL = { low: ["(OI)(CI)L"], normal: ["(OI)(CI)M", "/T", "/L", "/Q"] };

const stat = (path) => lstatSync(path, { throwIfNoEntry: false, bigint: true });
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
/** A real folder at exactly this path: neither it nor anything above it is a link. */
const plain = (path) => stat(path)?.isDirectory() === true && same(realpathSync.native(path), path);
const mustBePlain = (path) => {
  if (!plain(path)) throw Error("the private folder is not a plain folder");
};

const setLevel = (folder, level) =>
  new Promise((done, fail) => {
    const { file, options } = systemTool("icacls");
    execFile(file, [folder, "/setintegritylevel", ...LEVEL[level]], options, (e) =>
      e ? fail(Error("the private folder could not be prepared")) : done(),
    );
  });

/** The bytes of the plain file at exactly `path`, or null. Safe while the program still runs. */
async function readPlain(path, limit = MAX_FILE) {
  let file;
  try {
    if (!plain(dirname(path)) || !stat(path)?.isFile()) return null;
    file = await open(path, "r");
    const opened = await file.stat({ bigint: true });
    if (!opened.isFile() || opened.nlink !== 1n || opened.size > limit) return null;
    const bytes = await file.readFile();
    // Checked last: whatever was swapped meanwhile, these are the bytes of the file that is there.
    const now = stat(path);
    const mine = now?.isFile() && now.ino === opened.ino && now.dev === opened.dev;
    return mine && same(realpathSync.native(path), path) && plain(dirname(path)) ? bytes : null;
  } catch {
    return null;
  } finally {
    await file?.close();
  }
}

const realOf = (path) => {
  try {
    return realpathSync.native(path);
  } catch {
    return ""; // a link to nowhere
  }
};

/**
 * Removes a folder and all in it. A link is removed itself, and never what it points to. Not every link
 * is reported as one: a junction to \\?\Volume{...} looks like a plain folder. So a folder is only
 * entered when it really is at `real`, its place below the folder that was entered before.
 */
export function removeTree(path, real = join(realOf(dirname(path)), basename(path))) {
  const it = stat(path);
  if (!it) return;
  if (!it.isDirectory()) return unlinkSync(path); // a file, a link or a junction
  if (same(realOf(path), real))
    for (const name of readdirSync(path)) removeTree(join(path, name), join(real, name));
  rmdirSync(path); // of a link only the link: Windows does not follow it here
}

/** Copies the shader caches below `from`: plain files only, new or of another size. */
export async function copyCaches(from, to) {
  let left = MAX_CACHE;
  async function walk(rel, inCache) {
    if (!plain(join(from, rel))) return;
    for (const name of readdirSync(join(from, rel))) {
      const at = join(rel, name);
      const it = stat(join(from, at));
      if (it?.isDirectory()) await walk(at, inCache || CACHES.has(name));
      if (!inCache || !it?.isFile() || stat(join(to, at))?.size === it.size) continue;
      const bytes = await readPlain(join(from, at), left < MAX_FILE ? left : MAX_FILE);
      if (!bytes) continue;
      left -= BigInt(bytes.length);
      mkdirSync(join(to, rel), { recursive: true });
      mustBePlain(join(to, rel));
      const part = join(to, `${at}.${randomBytes(4).toString("hex")}.part`);
      writeFileSync(part, bytes, { flag: "wx" });
      renameSync(part, join(to, at));
    }
  }
  await walk("", false);
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code !== "ESRCH";
  }
};
/** The helper holds this file open for as long as it lives, and its program ends with it. */
export const lockOf = (folder) => `${folder}.lock`;

async function discard(folder, level) {
  if (plain(folder)) await level(folder, "normal");
  removeTree(folder);
  removeTree(lockOf(folder)); // fails while the helper has it open
}

async function sweep(parent, level) {
  for (const name of readdirSync(parent)) {
    const [, folder, pid] = /^([0-9a-f]+-(\d+)-[0-9a-f]+)(?:\.lock)?$/.exec(name) ?? [];
    if (!folder || alive(Number(pid))) continue;
    try {
      removeTree(lockOf(join(parent, folder)));
      await discard(join(parent, folder), level);
    } catch {
      /* still in use: a later start tries again */
    }
  }
}

export function privateFolder({ home, key, level = setLevel }) {
  mkdirSync(join(home, "private"), { recursive: true });
  mkdirSync(join(home, "cache"), { recursive: true });
  const base = realpathSync.native(home);
  const parent = join(base, "private");
  const cache = join(base, "cache", key);
  const folder = join(parent, `${key}-${process.pid}-${randomBytes(6).toString("hex")}`);
  const pictures = join(folder, "pictures");

  return {
    folder,
    pictures,
    /** Steps 1 to 4. */
    async prepare() {
      mustBePlain(parent);
      mustBePlain(dirname(cache));
      await sweep(parent, level);
      mkdirSync(folder); // fails when the name is taken
      mkdirSync(pictures);
      if (stat(cache)) await copyCaches(cache, folder);
      mustBePlain(pictures);
      await level(folder, "low");
    },
    /** Step 5: a picture, or null. */
    read: (name) => readPlain(join(pictures, basename(name))),
    /** Steps 7 to 9, only after 6. `drew`: keep its caches; `died`: it ended by itself, so drop them. */
    async finish({ drew = false, died = false } = {}) {
      try {
        if (plain(folder)) await level(folder, "normal");
        if (died) removeTree(cache);
        else if (drew && plain(folder)) {
          mkdirSync(cache, { recursive: true });
          await copyCaches(folder, cache);
        }
      } catch {
        /* without caches the next start is only slower */
      }
      await discard(folder, async () => {}).catch(() => {}); // else a later start sweeps it
    },
  };
}
