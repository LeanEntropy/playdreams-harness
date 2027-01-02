// Capability reporting, check layer 5 (project tokens): the names a capability report must never
// carry beyond the lesson-leak inventory — repo directory, package and product names, app ids,
// every local branch, the project's own MCP server names, the origin remote's owner and repository
// — plus the machine's git user names for the scrub layer. Spawn-free: every value is read from
// files (git metadata included); nothing runs git.
// Plan: the 2026-11-20 capability-reporting plan (maintainer repo) §8.5, §11.
import nodeFs from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { gitConfigText, originUrl } from "./dev-repo.mjs";
import { gameDirRel, readConfig } from "./game-dir-config.mjs";
import { readUserServers } from "./mcp-user.mjs";

// Too generic to be evidence of the project: skipping them keeps honest prose ("the main menu").
const GENERIC = new Set([
  "main",
  "master",
  "dev",
  "develop",
  "trunk",
  "release",
  "game",
  "app",
  "project",
  "untitled",
  "harness",
  "playdreams",
]);
const MIN_CHARS = 3;

const readText = (fsLike, p) => {
  try {
    return String(fsLike.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
};
const listDir = (fsLike, p) => {
  try {
    return fsLike.readdirSync(p, { withFileTypes: true });
  } catch {
    return [];
  }
};
const absFrom = (base, p) => (isAbsolute(p) ? p : resolve(base, p));

/** `{ gitDir, commonDir }` for a checkout or linked worktree at `root`, or null. */
function gitDirs(root, fsLike) {
  const dotGit = join(root, ".git");
  let stat;
  try {
    stat = fsLike.statSync(dotGit);
  } catch {
    return null;
  }
  if (stat.isDirectory()) return { gitDir: dotGit, commonDir: dotGit };
  const m = /^gitdir:\s*(.+?)\s*$/m.exec(readText(fsLike, dotGit) ?? "");
  if (!m) return null;
  const gitDir = absFrom(root, m[1]);
  const common = readText(fsLike, join(gitDir, "commondir"))?.trim();
  return { gitDir, commonDir: common ? absFrom(gitDir, common) : dirname(dirname(gitDir)) };
}

const headBranch = (text) => /^ref:\s*refs\/heads\/(.+?)\s*$/m.exec(text ?? "")?.[1] ?? null;

function looseRefs(fsLike, dir, prefix, out) {
  for (const e of listDir(fsLike, dir)) {
    const name = `${prefix}${e.name}`;
    if (e.isDirectory()) looseRefs(fsLike, join(dir, e.name), `${name}/`, out);
    else if (e.isFile()) out.add(name);
  }
}

/** Every local branch name: HEADs (main and linked worktrees), loose refs and packed refs. */
export function branchNames(root, { fsLike = nodeFs } = {}) {
  const dirs = gitDirs(root, fsLike);
  if (!dirs) return [];
  const out = new Set();
  for (const p of [join(dirs.gitDir, "HEAD"), join(dirs.commonDir, "HEAD")]) {
    const b = headBranch(readText(fsLike, p));
    if (b) out.add(b);
  }
  for (const e of listDir(fsLike, join(dirs.commonDir, "worktrees"))) {
    if (!e.isDirectory()) continue;
    const b = headBranch(readText(fsLike, join(dirs.commonDir, "worktrees", e.name, "HEAD")));
    if (b) out.add(b);
  }
  looseRefs(fsLike, join(dirs.commonDir, "refs", "heads"), "", out);
  const packed = readText(fsLike, join(dirs.commonDir, "packed-refs")) ?? "";
  for (const m of packed.matchAll(/^[0-9a-f]{40,64} refs\/heads\/(.+?)\s*$/gm)) out.add(m[1]);
  return [...out].sort();
}

/** The `[user] name` values of the repo config and the global git configs, spawn-free. */
export function gitUserNamesFs(
  root,
  { fsLike = nodeFs, home = homedir(), env = process.env } = {},
) {
  const xdg = env.XDG_CONFIG_HOME || join(home, ".config");
  const texts = [
    gitConfigText(root, fsLike),
    readText(fsLike, join(home, ".gitconfig")),
    readText(fsLike, join(xdg, "git", "config")),
  ];
  const out = [];
  for (const text of texts) {
    for (const section of String(text ?? "").split(/^(?=\s*\[)/m)) {
      if (!/^\s*\[user\]/i.test(section)) continue;
      for (const m of section.matchAll(/^\s*name\s*=\s*(.+?)\s*$/gim)) {
        const name = m[1].replace(/^"(.*)"$/, "$1").trim();
        if (name && !out.includes(name)) out.push(name);
      }
    }
  }
  return out;
}

/** `[owner, repository]` of an origin URL (https, ssh or scp form), or []. */
function remoteParts(url) {
  const parts = String(url ?? "")
    .replace(/\.git\/?$/, "")
    .replace(/\/+$/, "")
    .split(/[/:]/)
    .filter(Boolean);
  return parts.length >= 3 ? parts.slice(-2) : [];
}

const firstMatch = (text, re) => re.exec(text ?? "")?.[1]?.trim() ?? null;

/** Section 8.5 extra tokens, `[{ token, kind }]`. Throws on a broken mcp-user.json. */
export function projectTokens(root, { fsLike = nodeFs } = {}) {
  const out = [];
  const seen = new Set();
  const add = (token, kind) => {
    const t = String(token ?? "").trim();
    if (t.length < MIN_CHARS || GENERIC.has(t.toLowerCase())) return;
    if (seen.has(`${kind}\n${t}`)) return;
    seen.add(`${kind}\n${t}`);
    out.push({ token: t, kind });
  };

  add(basename(resolve(root)), "project");
  const gameDir = gameDirRel(readConfig(root, fsLike.readFileSync));
  const dirs = [...new Set([resolve(root), resolve(root, gameDir)])];
  for (const dir of dirs) {
    try {
      const name = JSON.parse(readText(fsLike, join(dir, "package.json")) ?? "null")?.name;
      if (typeof name === "string") {
        add(name, "project");
        if (name.includes("/")) add(name.split("/").pop(), "project");
      }
    } catch {}
    add(
      firstMatch(readText(fsLike, join(dir, "project.godot")), /^config\/name\s*=\s*"(.*)"/m),
      "project",
    );
    const unity = readText(fsLike, join(dir, "ProjectSettings", "ProjectSettings.asset"));
    add(firstMatch(unity, /^\s*productName:\s*(.+)$/m), "project");
    add(firstMatch(unity, /^\s*companyName:\s*(.+)$/m), "project");
    const presets = readText(fsLike, join(dir, "export_presets.cfg")) ?? "";
    for (const m of presets.matchAll(
      /^(?:package\/unique_name|application\/bundle_identifier)\s*=\s*"(.*)"/gm,
    ))
      add(m[1], "package-id");
    const appfile = readText(fsLike, join(dir, "fastlane", "Appfile")) ?? "";
    for (const m of appfile.matchAll(/\b(?:package_name|app_identifier)\s*\(?\s*["']([^"']+)["']/g))
      add(m[1], "package-id");
  }
  for (const b of branchNames(root, { fsLike })) {
    add(b, "branch");
    if (b.includes("/")) add(b.split("/").pop(), "branch");
  }
  for (const name of Object.keys(readUserServers(root, { fsLike }))) add(name, "mcp-server");
  for (const part of remoteParts(originUrl(gitConfigText(root, fsLike)))) add(part, "remote");
  return out;
}
