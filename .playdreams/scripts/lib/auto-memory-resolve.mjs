// Where is Claude Code's auto-memory directory for THIS project, and how sure are we? Read-only and
// spawn-free (it runs inside SessionStart). Five states, and only `confirmed` — the operator set
// PLAYDREAMS_AUTO_MEMORY_DIR — may ever authorise a write (auto-memory.mjs --apply). Settings a hook
// can see may be overridden by ones it cannot (policy, --settings, workspace trust), so a settings
// value is a candidate; the <slug> rule is observed, not documented, so a derived path is too.
// Nothing falls back to a guess: an unresolvable answer is `unverifiable`.
// Settings files are parsed, never logged: only autoMemoryEnabled / autoMemoryDirectory / the
// confirmed env entry leave the parser, and a parse error is reduced to a label.
import nodeFs from "node:fs";
import { homedir as osHomedir } from "node:os";
import nodePath from "node:path";
import { isCeiling } from "./git-ceiling.mjs";

export const CONFIRMED_ENV = "PLAYDREAMS_AUTO_MEMORY_DIR";
export const STATES = Object.freeze({
  confirmed: "confirmed",
  settings: "candidate (settings)",
  derived: "candidate (derived)",
  unverifiable: "unverifiable",
  disabled: "disabled",
});

const truthy = (v) => v !== undefined && v !== "" && !/^(0|false|no|off)$/i.test(String(v));

/** Claude Code's observed project-dir rule: every non-alphanumeric character becomes "-". */
export function projectSlug(absPath) {
  return String(absPath).replace(/[^A-Za-z0-9]/g, "-");
}

function isDir(p, fsLike) {
  try {
    return fsLike.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Why a set confirmed value is unusable — a label, never the value. */
function unusable(dir, fsLike) {
  if (!dir) return "not an absolute path";
  try {
    fsLike.statSync(dir);
  } catch {
    return "missing";
  }
  return "not a directory";
}

// A worktree's `.git` is a file naming its gitdir; that gitdir's `commondir` points at the MAIN
// checkout's .git, whose parent is the root Claude Code keys memory by. No commondir (a submodule)
// means the checkout is its own root.
function rootFromGitFile(dir, dotGit, fsLike) {
  try {
    const m = /^gitdir:\s*(.+?)\s*$/m.exec(fsLike.readFileSync(dotGit, "utf8"));
    if (!m) return null;
    const gitdir = nodePath.resolve(dir, m[1]);
    let common;
    try {
      common = fsLike.readFileSync(nodePath.join(gitdir, "commondir"), "utf8").trim();
    } catch {
      return dir;
    }
    return nodePath.dirname(nodePath.resolve(gitdir, common));
  } catch {
    return null;
  }
}

/** The main checkout's root for `start`, found by reading files only (no `git` spawn). */
export function gitRootNoSpawn(start, fsLike = nodeFs) {
  let dir = nodePath.resolve(start);
  for (;;) {
    const dotGit = nodePath.join(dir, ".git");
    let st = null;
    try {
      st = fsLike.statSync(dotGit);
    } catch {
      st = null;
    }
    if (st?.isDirectory()) return dir;
    if (st?.isFile()) return rootFromGitFile(dir, dotGit, fsLike);
    const up = nodePath.dirname(dir);
    if (up === dir || isCeiling(up)) return null;
    dir = up;
  }
}

function readSettings(file, fsLike) {
  let raw;
  try {
    raw = fsLike.readFileSync(file, "utf8");
  } catch {
    return { present: false };
  }
  try {
    const j = JSON.parse(raw);
    const out = { present: true, ok: true };
    if (typeof j?.autoMemoryEnabled === "boolean") out.enabled = j.autoMemoryEnabled;
    if (typeof j?.autoMemoryDirectory === "string") out.directory = j.autoMemoryDirectory;
    const c = j?.env?.[CONFIRMED_ENV];
    if (typeof c === "string") out.confirmed = c;
    else if (c !== undefined && c !== null) out.confirmedMalformed = true;
    return out;
  } catch {
    return { present: true, ok: false };
  }
}

function expandDir(value, home) {
  const v = String(value);
  if (v === "~") return home;
  if (v.startsWith("~/") || v.startsWith("~\\")) return nodePath.join(home, v.slice(2));
  return nodePath.isAbsolute(v) ? nodePath.resolve(v) : null;
}

export function resolveAutoMemory({
  root = ".",
  env = process.env,
  homedir = osHomedir(),
  fsLike = nodeFs,
} = {}) {
  const configDir = env.CLAUDE_CONFIG_DIR
    ? nodePath.resolve(env.CLAUDE_CONFIG_DIR)
    : nodePath.join(homedir, ".claude");
  const files = [
    ["project local", nodePath.join(root, ".claude", "settings.local.json")],
    ["project", nodePath.join(root, ".claude", "settings.json")],
    ["user", nodePath.join(configDir, "settings.json")],
  ];
  const notes = [];
  const settings = files.map(([label, file]) => {
    const s = readSettings(file, fsLike);
    if (s.present && !s.ok) notes.push(`settings unreadable: ${label}`);
    return s;
  });
  const first = (key) => settings.find((s) => s[key] !== undefined)?.[key];
  const out = (state, dir = null, misconfigured = null) => ({ state, dir, notes, misconfigured });

  if (truthy(env.CLAUDE_CODE_DISABLE_AUTO_MEMORY) || first("enabled") === false)
    return out(STATES.disabled);

  // Set but unusable is a MISCONFIGURATION the banner reports (one path-free line); unset is silent.
  const confirmed = env[CONFIRMED_ENV] || settings[0].confirmed;
  if (!confirmed && settings[0].confirmedMalformed) {
    notes.push(`${CONFIRMED_ENV} is not a string`);
    return out(STATES.unverifiable, null, "not a string");
  }
  if (confirmed) {
    const dir = expandDir(confirmed, homedir);
    if (dir && isDir(dir, fsLike)) return out(STATES.confirmed, dir);
    const why = unusable(dir, fsLike);
    notes.push(`${CONFIRMED_ENV} is set but ${why}`);
    return out(STATES.unverifiable, null, why);
  }
  const fromSettings = first("directory");
  if (fromSettings !== undefined) {
    const dir = expandDir(fromSettings, homedir);
    if (dir && isDir(dir, fsLike)) return out(STATES.settings, dir);
    notes.push("autoMemoryDirectory is not an existing absolute directory");
    return out(STATES.unverifiable);
  }
  const named = env.CLAUDE_CONFIG_DIR && env.CLAUDE_CODE_PROJECT_DIR_NAME;
  const projectDir = named
    ? env.CLAUDE_CODE_PROJECT_DIR_NAME
    : projectSlug(gitRootNoSpawn(root, fsLike) ?? nodePath.resolve(root));
  const dir = nodePath.join(configDir, "projects", projectDir, "memory");
  if (isDir(dir, fsLike)) return out(STATES.derived, dir);
  notes.push("the derived auto-memory directory does not exist");
  return out(STATES.unverifiable);
}
