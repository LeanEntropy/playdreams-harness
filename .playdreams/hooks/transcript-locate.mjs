// Locating a session transcript on disk: the `~/.claude/projects/<sanitized cwd>` directory name
// Claude Code derives from a session's cwd, and the newest `*.jsonl` under it. Split out of
// precompact-save.mjs (300-line ceiling); the rules and their reasoning are unchanged, and
// precompact-save.mjs re-exports these so existing importers keep working.

import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Claude Code stores a session transcript at
//   ~/.claude/projects/<sanitized cwd>/<sessionId>.jsonl
// and the sanitizer replaces EVERY non-alphanumeric character with "-", ONE dash per
// character: `C:\projects\x` -> `C--projects-x` (the pair is `:` then `\`), and POSIX
// `/home/u/x` -> `-home-u-x`, KEEPING the dash the leading "/" produced.
//
// This used to collapse runs (`/[:\\/]+/g` — one dash for `:\`) and then strip a leading
// dash, so it matched nothing on ANY platform: Windows lost the `C--` double dash, POSIX
// lost its leading one. Every PreCompact run since 2026-06-07 therefore fell through to the
// "no transcript found" branch and the memory layer never ran automatically.
//
// A LONG name is additionally truncated and suffixed — by an algorithm Claude Code owns and we
// cannot see. The first fix GENERATED that form (cap 200 + a hand-rolled 32-bit hash); an
// invented hash never equals the real one, so every deep-path project reintroduced exactly the
// bug above. So we do not generate the truncated name at all: we MATCH against the entries that
// actually exist on disk, and when no entry can be identified we return null — a wrong
// transcript is worse than none.
//
// Every rule below is derived from the real directory names on disk, e.g.
// `C--work-my-game--claude-worktrees-agent-<id>` for
// `C:\work\my-game\.claude\worktrees\agent-<id>` — where the
// two `--` runs are `:`+`\` and `\`+`.` (the dot is sanitized too).
export function sanitizedDirName(root) {
  return root.replace(/[^a-zA-Z0-9]/g, "-");
}

// Whether two path characters may be compared case-insensitively is a property of the
// FILESYSTEM, not a constant. `/home/Game` and `/home/game` are two different projects on Linux,
// and folding them made one project's directory a candidate for the other's. Windows and macOS
// fold; everything else compares exactly. The platform is a parameter so both branches are
// testable on one machine.
const folds = (platform) => platform === "win32" || platform === "darwin";

// One dash per character means entry position i corresponds to root position i, so an entry is
// compared against the RAW root. Tolerant on purpose: a directory written by an OLDER Claude Code
// whose sanitizer preserved characters this one dashes (e.g. `_`) still agrees.
function agrees(e, c, fold) {
  if (!/[a-zA-Z0-9]/.test(c)) return e === "-" || e === c;
  return fold ? e.toLowerCase() === c.toLowerCase() : e === c;
}

function agreeingPrefixLen(entry, root, fold = folds(process.platform)) {
  const n = Math.min(entry.length, root.length);
  let i = 0;
  while (i < n && agrees(entry[i], root[i], fold)) i++;
  return i;
}

// The longest UNTRUNCATED entry observed on a real machine is 119 characters, so Claude Code's
// cap is at least 119 and a truncated entry's kept prefix can never be shorter than that. Used as
// a floor, it stops a short ancestor or sibling name from ever reading as a truncation. (The cap
// is a property of Claude Code, not of a machine, so one observation anywhere bounds it.)
const MIN_TRUNCATED_PREFIX = 119;

// The entries of `~/.claude/projects` that correspond to `root`. Pure, so it can be tested
// against the real names on disk rather than against this function's own output.
export function matchProjectDirs(entries, root, platform = process.platform) {
  const fold = folds(platform);
  const norm = (t) => (fold ? t.toLowerCase() : t);
  const sanitized = norm(sanitizedDirName(root));
  // Windows registers the same tree under whatever case the user typed, so more than one entry
  // can match; the caller takes the newest transcript across all of them.
  const direct = entries.filter(
    (e) =>
      norm(e) === sanitized ||
      (e.length === root.length && agreeingPrefixLen(e, root, fold) === root.length),
  );
  if (direct.length) return direct;

  // Nothing matches in full, so the entry may be TRUNCATED. Identify it by the only thing that is
  // verifiable without knowing the algorithm: a long agreeing prefix that then DIVERGES (the part
  // we do not own). `k < e.length` is what makes this safe — an entry that agrees all the way to
  // its end is an ANCESTOR project's own directory (`C--work-my-game`
  // under a worktree root), never a truncation of this one; `k < root.length` likewise drops a
  // descendant's directory.
  let best = null;
  let tied = false;
  for (const e of entries) {
    const k = agreeingPrefixLen(e, root, fold);
    if (k < MIN_TRUNCATED_PREFIX || k >= e.length || k >= root.length) continue;
    if (!best || k > best.k) {
      best = { e, k };
      tied = false;
    } else if (k === best.k) tied = true;
  }
  // Two entries agreeing equally far are two projects this cannot tell apart (their paths share
  // the truncated prefix and differ only inside the suffix). Identify nothing rather than guess.
  return best && !tied ? [best.e] : [];
}

export function findLatestTranscript(root) {
  const projectsDir = join(homedir(), ".claude", "projects");
  if (!existsSync(projectsDir)) return null;
  const dirs = matchProjectDirs(readdirSync(projectsDir), root);
  let best = null;
  for (const d of dirs) {
    let files;
    try {
      files = readdirSync(join(projectsDir, d));
    } catch {
      continue;
    }
    for (const f of files) {
      if (!f.endsWith(".jsonl")) continue;
      const p = join(projectsDir, d, f);
      try {
        const mtime = statSync(p).mtimeMs;
        if (!best || mtime > best.mtime) best = { path: p, mtime };
      } catch {
        /* raced away */
      }
    }
  }
  return best ? best.path : null;
}
