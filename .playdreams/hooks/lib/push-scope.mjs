// `cp -r . ../backup; git push`: a push sends what is in its own repository, so a copy that lands
// outside it goes nowhere. True only when that is certain: every other step of the command is a plain
// one listed here, the repository is found, and the real target (links followed) is not in it.
import nodeFs, { existsSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { leaf } from "../../scripts/lib/shell-write-args.mjs";

const GIT_STEP = /^(?:add|commit|push|pull|fetch|status)$/;
const slash = (p) => p.replaceAll("\\", "/");

const NO_RIGHT = new Set(["EACCES", "EPERM"]);
/**
 * The path with every link in its existing part followed; null when a link leads nowhere (broken, a
 * pipe). A folder this process may not look into is an ordinary place: the path stands as typed there.
 */
function real(p, fs = nodeFs) {
  for (let at = p, rest = ""; ; rest = join(at.slice(dirname(at).length), rest), at = dirname(at)) {
    try {
      if (fs.lstatSync(at, { throwIfNoEntry: false }))
        return join(fs.realpathSync.native(at), rest);
    } catch (e) {
      if (!NO_RIGHT.has(e?.code)) return null; // Linux: /dev/stderr -> /proc/self/fd/2 -> pipe:[…]
    }
    if (dirname(at) === at) return p;
  }
}
function repoOf(dir) {
  for (let at = real(dir); at; at = dirname(at)) {
    if (existsSync(join(at, ".git"))) return at;
    if (dirname(at) === at) return null;
  }
  return null;
}
/** Where `target` really lands, seen from `dir`; null when that can't be told. Git Bash writes C:\x as /c/x. */
export const landing = (target, dir, fs) =>
  real(
    resolve(
      dir,
      slash(target).replace(/^\/([A-Za-z])(?=\/|$)/, process.platform === "win32" ? "$1:" : "/$1"),
    ),
    fs,
  );
const holds = (outer, inner) => {
  const fold = (p) => (process.platform === "win32" ? p.toLowerCase() : p);
  return !/^\.\.(?:[\\/]|$)|^[A-Za-z]:/.test(relative(fold(outer), fold(inner)));
};

/** `segs`: the command's steps as typed; `at`: the copy; `target`: where it goes, seen from `dir`. */
export function staysOutOfPush({ cmd, segs, at, target, dir }) {
  if (/GIT_|work-?tree/i.test(cmd) || /[$`*?~]/.test(target)) return false;
  const plain = segs.every(({ w, redirs }, i) => {
    if (i === at) return true;
    const verb = leaf(w[0] ?? "");
    if (redirs.length) return false;
    if (verb === "git") return GIT_STEP.test(w[1] ?? "");
    if (verb === "cd") return i < at && w.length === 2 && !/^-|[$`*?~]/.test(w[1]);
    return /^(?:echo|ls|mkdir)$/.test(verb);
  });
  if (!plain) return false;
  const top = repoOf(dir);
  const lands = landing(target, dir);
  return Boolean(top && lands) && !holds(top, lands) && !holds(lands, top);
}
