// Eject's mandatory external backup. No project writes or deletions here.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "./env-child.mjs";

// Neither a Git hook's inherited repository nor a discovery ceiling should
// redirect this check. Only Git's ordinary "outside a repo" result is safe.
function requireOutsideGit(ancestor) {
  const env = { ...process.env, LC_ALL: "C" };
  for (const key of Object.keys(env)) if (/^GIT_/i.test(key)) delete env[key];
  let top;
  try {
    top = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd: ancestor,
      encoding: "utf8",
      stdio: "pipe",
      env,
    });
  } catch (error) {
    if (error.status === 128 && /not a git repository/i.test(error.stderr)) return;
    throw new Error(`Cannot verify backup location with Git. ${error.message}`);
  }
  throw new Error(`Backup would be inside the Git working tree at ${top.trim()}`);
}

// Resolve even a not-yet-created destination through its nearest existing ancestor.
// A lexical check alone misses junctions and symlinked parent directories.
export function outsideBackup(root, destination) {
  const dir = path.resolve(destination);
  let ancestor = dir;
  while (!fs.lstatSync(ancestor, { throwIfNoEntry: false })) {
    const parent = path.dirname(ancestor);
    if (parent === ancestor) throw new Error("Backup volume unavailable");
    ancestor = parent;
  }
  const realAncestor = fs.realpathSync.native(ancestor);
  const physical = path.resolve(realAncestor, path.relative(ancestor, dir));
  for (const [project, candidate] of [
    [root, dir],
    [fs.realpathSync.native(root), physical],
  ]) {
    const rel = path.relative(project, candidate);
    if (!path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${path.sep}`)) {
      throw new Error("Backup must be outside the project");
    }
  }
  if (fs.existsSync(dir) && fs.readdirSync(dir).length) {
    throw new Error("Backup directory is not empty");
  }
  requireOutsideGit(realAncestor);
  return physical;
}

// Backup verification is byte-exact, unlike the normalized stock comparison.
// Bound memory even for large binary art, video and model files.
function digest(file) {
  const hash = createHash("sha256");
  const fd = fs.openSync(file, "r");
  let size = 0;
  try {
    const chunk = Buffer.allocUnsafe(64 * 1024);
    while (true) {
      const n = fs.readSync(fd, chunk);
      if (!n) break;
      hash.update(chunk.subarray(0, n));
      size += n;
    }
  } finally {
    fs.closeSync(fd);
  }
  return { sha256: hash.digest("hex"), size };
}

export function backup({
  root,
  dir,
  inventory,
  copyFile = (from, to) => fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL),
  sourcesUnchanged,
  platform = process.platform,
  username = process.env.USERNAME,
  run = execFileSync,
  warn = console.warn,
}) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (platform === "win32") {
    try {
      if (!username) throw new Error("Missing Windows username");
      run("icacls", [dir, "/inheritance:r", "/grant:r", `${username}:(OI)(CI)F`], {
        stdio: "pipe",
      });
    } catch (error) {
      warn(`[eject] Warning: could not restrict backup permissions at ${dir}. ${error.message}`);
    }
  } else fs.chmodSync(dir, 0o700);
  fs.writeFileSync(path.join(dir, ".gitignore"), "*\n", { flag: "wx", mode: 0o600 });
  for (const rel of inventory) {
    const to = path.join(dir, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
    copyFile(path.join(root, rel), to);
  }

  // Check the whole set after copying. A later copy can corrupt an earlier one.
  const manifest = inventory.map((rel) => {
    const original = digest(path.join(root, rel));
    if (digest(path.join(dir, rel)).sha256 !== original.sha256) {
      throw new Error(`Backup SHA256 mismatch for ${rel}`);
    }
    return { path: rel, ...original };
  });
  // Long copies can overlap a writer creating new state or editing a stock file.
  if (!sourcesUnchanged()) {
    throw new Error("Project files changed during backup. Stop active writers and retry.");
  }
  fs.writeFileSync(
    path.join(dir, "backup-manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    {
      flag: "wx",
      mode: 0o600,
    },
  );
}
