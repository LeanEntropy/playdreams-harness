// Launch a Windows command WITHOUT `shell: true`. Node refuses to spawn a .cmd/.bat directly
// (CVE-2024-27980), and `shell: true` hands cmd.exe a line it re-parses: `"` does not escape a quote
// there and `%NAME%` expands even inside double quotes — an injection and a secret disclosure. So:
//   1. resolve the command ourselves over PATH × PATHEXT (never the cwd: no current-dir hijack);
//   2. an .exe/.com (or anything unresolved) spawns directly, args untouched;
//   3. a .cmd/.bat runs through a FIXED `cmd.exe /d /s /c "<line>"` with windowsVerbatimArguments,
//      every argument escaped with cross-spawn's algorithm (qntm.org/cmd), caret-escaped TWICE
//      because a shim re-parses its arguments when it expands %* (npm cmd-shim, fastlane.bat).
// A .bat that does NOT re-parse %* sees leftover carets: a correctness cost, never an injection.
import nodeFs from "node:fs";
import nodePath from "node:path";

const META = /([()\][%!^"`<>&|;, *?])/g;

export const escapeCmdCommand = (cmd) => String(cmd).replace(META, "^$1");

export function escapeCmdArgument(arg, doubleEscape = false) {
  let a = String(arg)
    .replace(/(\\*)"/g, '$1$1\\"') // backslashes before a quote are doubled, the quote escaped
    .replace(/(\\*)$/, "$1$1"); // backslashes before the closing quote are doubled
  a = `"${a}"`.replace(META, "^$1");
  return doubleEscape ? a.replace(META, "^$1") : a;
}

const envGet = (env, name) => {
  const k = Object.keys(env ?? {}).find((x) => x.toUpperCase() === name);
  return k === undefined ? undefined : env[k];
};

// A PATH hit is refused when its CANONICAL path lies inside the canonical cwd: an absolute PATH dir
// can itself be a junction/symlink into the checkout. (An explicit absolute command is caller intent.)
const real = (fs, p) => {
  try {
    return fs.realpathSync?.native ? fs.realpathSync.native(p) : (fs.realpathSync?.(p) ?? p);
  } catch {
    return p;
  }
};
// `cwd` may be several dirs (the child's cwd and this process's): inside ANY of them is refused.
function insideCwd(fs, candidate, cwd, win) {
  const P = win ? nodePath.win32 : nodePath.posix;
  const norm = (x) => (win ? x.replaceAll("/", "\\").toLowerCase() : x);
  const c = norm(real(fs, candidate));
  return [cwd].flat().some((d) => {
    const rel = P.relative(norm(real(fs, d)), c);
    return rel === "" || !escapesDir(rel, P);
  });
}

/** Does a `path.relative` result leave its base? `..evil` is a child dir name, not an escape. */
export const escapesDir = (rel, P = nodePath) =>
  rel === ".." || rel.startsWith(`..${P.sep}`) || P.isAbsolute(rel);

// `skipCwd: true` drops the inside-the-cwd check (no realpath of any cwd is taken) and `noUnc:
// true` searches no \\server\share PATH entry: path detection uses both, so no fs call ever
// reaches a UNC path (an SMB lookup of a spoofable host can leak the user's NTLM hash).
export function resolveWinCommand(
  cmd,
  { env = process.env, fs = nodeFs, cwd = process.cwd(), skipCwd = false, noUnc = false } = {},
) {
  const exts = String(envGet(env, "PATHEXT") || ".COM;.EXE;.BAT;.CMD")
    .split(";")
    .filter(Boolean);
  const hasExt = /\.[^\\/.]+$/.test(cmd);
  const candidates = (base) =>
    (hasExt ? [base] : []).concat(exts.map((e) => base + e.toLowerCase()));
  // Nothing resolves relative to the cwd: a command with a separator must be an absolute path, and
  // only absolute PATH entries are searched (".", "", "tools" are ignored).
  const abs = (p) => /^[A-Za-z]:[\\/]/.test(p) || /^[\\/]{2}[^\\/]/.test(p);
  let bases;
  const explicit = /[\\/:]/.test(cmd);
  if (explicit)
    bases = abs(cmd) ? [cmd] : []; // `C:evil` is drive-relative: refused
  else
    bases = String(envGet(env, "PATH") ?? "")
      .split(";")
      .map((d) => d.trim().replace(/^"(.*)"$/, "$1"))
      .filter(abs)
      .filter((d) => !(noUnc && /^[\\/]{2}/.test(d)))
      .map((d) => nodePath.win32.join(d, cmd));
  for (const b of bases)
    for (const c of candidates(b))
      if (fs.existsSync(c) && (explicit || skipCwd || !insideCwd(fs, c, cwd, true))) return c;
  return null;
}

// The POSIX counterpart, same rules: an absolute path as given, or a bare name searched in ABSOLUTE
// PATH entries only (execvp would search "", "." and relative entries against the cwd).
export function resolvePosixCommand(
  cmd,
  { env = process.env, fs = nodeFs, cwd = process.cwd(), skipCwd = false } = {},
) {
  const isFile = (p) => {
    try {
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  };
  if (cmd.includes("/")) return cmd.startsWith("/") && isFile(cmd) ? cmd : null;
  for (const d of String(env.PATH ?? "").split(":"))
    if (
      d.startsWith("/") &&
      isFile(nodePath.posix.join(d, cmd)) &&
      (skipCwd || !insideCwd(fs, nodePath.posix.join(d, cmd), cwd, false))
    )
      return nodePath.posix.join(d, cmd);
  return null;
}

const defaultComspec = () =>
  nodePath.win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "cmd.exe");

// → { file, args, options } for spawn(file, args, { ...yourOptions, ...options, shell: false }).
// `file` is null when the command is not on PATH: spawning the bare name would let libuv search the
// current directory first, which is exactly the hijack the resolution exists to prevent.
export function winLaunch(cmd, args, { env = process.env, fs = nodeFs, comspec, cwd } = {}) {
  const file = resolveWinCommand(cmd, { env, fs, cwd });
  if (!file || !/\.(cmd|bat)$/i.test(file)) return { file, args, options: {} };
  const line = [escapeCmdCommand(file), ...args.map((a) => escapeCmdArgument(a, true))].join(" ");
  return {
    file: comspec ?? defaultComspec(),
    args: ["/d", "/s", "/c", `"${line}"`],
    options: { windowsVerbatimArguments: true },
  };
}
