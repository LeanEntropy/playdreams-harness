// Windows only: files that a low-integrity program may not read. Such a program (the protected Godot of
// godot-protected-start.mjs, which runs a game's own code) cannot write to the user's files, but by
// default it can read them all, also the session key of any studio. The studio would then write for it.
//   hideFromLow(path) -> boolean     closes a file or folder to them, and checks that it worked
//   secretFolder(besides) -> folder | null
//     where a secret file is made: what is made in it is closed to them before its first byte is
//     written, and stays so when it is renamed. null: not Windows, or it cannot be done here.
// The folder is one per user, set up once per computer. A file cannot be renamed to another drive, so
// for a project on another drive it is `private` in the folder `besides`.
import { lstatSync, mkdirSync, statSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "./env-child.mjs";
import { systemTool } from "./windows-tools.mjs";

const SOURCE = fileURLToPath(new URL("./windows-hide.cs", import.meta.url));
const RUN =
  "$ErrorActionPreference = 'Stop'; Add-Type -TypeDefinition ([IO.File]::ReadAllText($env:PD_HIDE_SOURCE)); " +
  "[PlayDreamsHide]::Hide($env:PD_HIDE_PATH, (Test-Path -LiteralPath $env:PD_HIDE_PATH -PathType Container))";
const LIMIT_MS = 20000;

function run(name, args, more = {}) {
  const { file, options } = systemTool(name);
  const env = { ...options.env, ...more };
  return spawnSync(file, args, { ...options, env, encoding: "utf8", timeout: LIMIT_MS });
}
/** NR appears in no other kind of entry, and icacls prints these letters in every language. The entry
 *  ends its line and begins after a colon, which no file name has: the path is printed there too. */
const hidden = (path) => {
  const { status, stdout } = run("icacls", [path]);
  return status === 0 && /:(\([A-Z]+\))*\([A-Z,]*\bNR\b[A-Z,]*\)\s*$/m.test(stdout);
};

const closeToLow = (path) =>
  run("powershell", ["-NoProfile", "-NonInteractive", "-Command", RUN], {
    PD_HIDE_SOURCE: SOURCE,
    PD_HIDE_PATH: path,
  });

export function hideFromLow(path, { close = closeToLow } = {}) {
  try {
    if (lstatSync(path).isSymbolicLink()) return false;
    if (hidden(path)) return true;
    close(path);
    return hidden(path);
  } catch {
    return false;
  }
}

const done = new Set(); // the folders that are closed, asked once per process

export function secretFolder(
  besides,
  { platform = process.platform, home = () => userInfo().homedir, hide = hideFromLow } = {},
) {
  if (platform !== "win32") return null;
  try {
    let folder = join(home(), "AppData", "Local", "PlayDreams", "studio-keys");
    mkdirSync(folder, { recursive: true });
    if (statSync(folder).dev !== statSync(besides).dev) {
      folder = join(besides, "private");
      mkdirSync(folder, { recursive: true });
    }
    if (!done.has(folder) && hide(folder)) done.add(folder); // a failure is tried again
    return done.has(folder) ? folder : null;
  } catch {
    return null;
  }
}
