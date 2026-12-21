// Is a shell write target a TEMP-DIR write (I257)? Used by ownership-guard: a write outside the
// project that lands in os.tmpdir(), the session scratchpad, or `/tmp/` is never an owned file.
//
// Lexical checks are not enough — `%TEMP%\link\scripts\x.gd`, where `link` is a junction or symlink
// into the project, LOOKS like a temp path and writes a project file. So the target is canonicalized
// through the deepest EXISTING ancestor (fs.realpathSync.native) and allowed only when that real path
// is under a real temp root AND not inside the real project dir. Any realpath error means no allowance.
//
// Spelling rules stay as before: only an ABSOLUTE spelling qualifies (the target itself, or a single
// absolute `cd` base) and no `..` segment anywhere — a relative `..` escape stays unverifiable.
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { escapesDir } from "./win-cmd.mjs";

const DOTDOT = /(?:^|[\\/])\.\.(?:[\\/]|$)/;
const WIN = process.platform === "win32";

function isUnder(child, parent) {
  const fold = (p) => (WIN ? p.toLowerCase() : p);
  const rel = relative(fold(parent), fold(child));
  return !!rel && !escapesDir(rel);
}

// Real path of `p`: realpath of its deepest existing ancestor + the not-yet-existing tail.
// null on any error other than "does not exist yet".
export function realOf(p) {
  const tail = [];
  let cur = resolve(p);
  for (;;) {
    try {
      return join(realpathSync.native(cur), ...tail.reverse());
    } catch (e) {
      if (e?.code !== "ENOENT" && e?.code !== "ENOTDIR") return null;
      const parent = dirname(cur);
      if (parent === cur) return null;
      tail.push(basename(cur));
      cur = parent;
    }
  }
}

/**
 * @param {string} target   the write target as spelled
 * @param {{base: string, raw: string|null}} cd  the single `cd` base (raw = its spelling) if any
 * @param {string} [scratchpad]  the session scratchpad dir (payload.scratchpad_dir)
 * @param {string} [projectDir]
 */
export function isTempWrite(target, { base, raw }, scratchpad, projectDir = process.cwd()) {
  const spelled = isAbsolute(target) ? target : raw && isAbsolute(raw) ? `${raw}/${target}` : null;
  if (!spelled || DOTDOT.test(spelled)) return false;
  const fwd = spelled.replaceAll("\\", "/");
  // Git Bash maps `/tmp` to %TEMP% on Windows; elsewhere `/tmp` is itself a temp root.
  const abs =
    WIN && /^\/tmp\//.test(fwd)
      ? join(tmpdir(), fwd.slice(5))
      : isAbsolute(target)
        ? resolve(target)
        : resolve(base, target);
  const real = realOf(abs);
  const project = realOf(projectDir);
  const same = (a, b) => (WIN ? a.toLowerCase() === b.toLowerCase() : a === b);
  if (!real || !project || same(real, project) || isUnder(real, project)) return false;
  const roots = [tmpdir(), scratchpad, WIN ? null : "/tmp"].filter(Boolean).map(realOf);
  return roots.some((r) => r && isUnder(real, r));
}
