// SessionStart checks on the REPO itself (not the game): the dev-doc pointer and the git-hooks
// self-install. Both are silent unless their trigger exists, so an installed game project (no
// dev doc, no .githooks/) never sees a line. Cheap by design: reads files only; git is spawned
// ONLY on the rare fix path (hooksPath unset in the harness dev repo), never to read config.

import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { execFileSync } from "../scripts/lib/env-child.mjs";
import { presenceOf } from "../scripts/lib/env-layers.mjs";
import { helperTokenVar } from "../scripts/mcp-headers.mjs";

// The dev tree's name is held apart from its paths: shipped files may not spell a dev-only path
// (ship-boundary leak guard). The line below prints ONLY where that file exists, so it never
// dangles in a game project (same contract as the [queue] line).
const DEV = "harness-dev";
export const DEV_DOC = `${DEV}/_harness-dev.md`;

/** True only in a checkout that carries the dev doc: the harness dev repo, never a game project. */
export function isDevRepo(root) {
  return existsSync(join(root, DEV, "_harness-dev.md"));
}

/** `[harness-dev]` pointer — only in a checkout that carries the dev doc (never a game project). */
export function devDocLine(root) {
  if (!isDevRepo(root)) return null;
  return `[harness-dev] developing the harness: read ${DEV_DOC}; run node ${DEV}/scripts/test-run.mjs before committing.`;
}

/**
 * Where git keeps this checkout's config. `.git` is a directory in a normal clone and a FILE
 * (`gitdir: <path>`) in a worktree, whose shared config lives in the common dir (`commondir`).
 * Returns `{ config, commonDir }` or null when `root` is not a git checkout.
 */
export function locateGitConfig(root) {
  const dotGit = join(root, ".git");
  let st;
  try {
    st = statSync(dotGit);
  } catch {
    return null;
  }
  if (st.isDirectory()) return { config: join(dotGit, "config"), commonDir: dotGit };
  try {
    const m = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dotGit, "utf8"));
    if (!m) return null;
    const gitDir = resolve(root, m[1]);
    let commonDir = gitDir;
    const cd = join(gitDir, "commondir");
    if (existsSync(cd)) commonDir = resolve(gitDir, readFileSync(cd, "utf8").trim());
    return { config: join(commonDir, "config"), commonDir };
  } catch {
    return null;
  }
}

/** The last `core.hooksPath` in a git config text (keys are case-insensitive), or null. */
export function readHooksPath(text) {
  let section = "";
  let value = null;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const sec = /^\[\s*([^\]\s"]+)(?:\s+"[^"]*")?\s*\]/.exec(line);
    if (sec) {
      section = sec[1].toLowerCase();
      continue;
    }
    if (section !== "core") continue;
    const kv = /^hookspath\s*=\s*(.*)$/i.exec(line);
    if (!kv) continue;
    let v = kv[1].replace(/\s+[#;].*$/, "").trim();
    if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) v = v.slice(1, -1);
    value = v.replace(/\\(.)/g, "$1");
  }
  return value;
}

function readConfigHooksPath(file) {
  try {
    return readHooksPath(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

const norm = (p) => resolve(p).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/** True when `value` points at this checkout's `.githooks` (or the main checkout's, from a worktree). */
export function hooksPathOk(value, root, commonDir) {
  if (!value) return false;
  if (!isAbsolute(value)) return norm(join(root, value)) === norm(join(root, ".githooks"));
  const target = norm(value);
  return (
    target === norm(join(root, ".githooks")) ||
    target === norm(join(dirname(commonDir), ".githooks"))
  );
}

function defaultSetHooksPath(root) {
  execFileSync("git", ["config", "--local", "core.hooksPath", ".githooks"], {
    cwd: root,
    stdio: "ignore",
    timeout: 5000,
  });
}

/**
 * `[githooks]` line. Where `.githooks/` exists and the repo-local core.hooksPath is UNSET: in the
 * harness dev repo, set it to `.githooks` (its own tracked hooks; relative, so every worktree runs
 * its own copy). Anywhere else, only warn with the opt-in command and never spawn git: `.githooks/`
 * is branch-mutable code, and enabling it silently would run whatever a branch planted there. A
 * hooksPath already pointing elsewhere — locally, or globally with no local value — is a deliberate
 * user choice (husky, a global hooks dir): warn, never overwrite.
 */
export function gitHooksLine(
  root,
  { home = homedir(), setHooksPath = defaultSetHooksPath, env = process.env } = {},
) {
  if (/^(0|false|no|off)$/i.test(env.HARNESS_GITHOOKS_AUTOSET ?? "")) return null;
  const hooksDir = join(root, ".githooks");
  try {
    if (!statSync(hooksDir).isDirectory()) return null;
  } catch {
    return null;
  }
  const loc = locateGitConfig(root);
  if (!loc) return null;
  const local = readConfigHooksPath(loc.config);
  if (local != null) {
    if (hooksPathOk(local, root, loc.commonDir)) return null;
    return `[githooks] core.hooksPath is "${local}", not .githooks — the gitleaks pre-commit is NOT running. Fix: git config core.hooksPath .githooks`;
  }
  const global = env.GIT_CONFIG_GLOBAL
    ? readConfigHooksPath(env.GIT_CONFIG_GLOBAL)
    : readConfigHooksPath(join(home, ".gitconfig"));
  if (global != null && !hooksPathOk(global, root, loc.commonDir)) {
    return `[githooks] global core.hooksPath "${global}" shadows .githooks — the gitleaks pre-commit is NOT running. Fix: git config core.hooksPath .githooks`;
  }
  if (!isDevRepo(root))
    return "[githooks] this repo ships .githooks/ but they are not enabled (never auto-enabled outside the harness dev repo: hook code comes from the branch). Review them, then opt in: git config core.hooksPath .githooks";
  try {
    setHooksPath(root);
    return "[githooks] set core.hooksPath=.githooks — the gitleaks pre-commit now runs on every commit.";
  } catch {
    return "[githooks] .githooks is not active and setting it failed. Fix: git config core.hooksPath .githooks";
  }
}

// A25: the `${VAR}`s an HTTP MCP server sends (url + headers) in a composed .mcp.json. Claude Code
// fills them from the OS environment ONLY — the project env file and settings `env` never reach
// an HTTP server — so one unset token takes every server naming it down together (401s).
export function httpMcpTokenVars(mcp) {
  const out = [];
  for (const [server, s] of Object.entries(mcp?.mcpServers ?? {})) {
    if (s?.type !== "http" && s?.type !== "sse") continue;
    const text = JSON.stringify([s.url ?? "", s.headers ?? {}]);
    const vars = [...new Set([...text.matchAll(/\$\{([A-Za-z_]\w*)\}/g)].map((m) => m[1]))];
    if (vars.length) out.push({ server, vars });
  }
  return out;
}

function settingsEnvKeys(root) {
  const keys = new Set();
  for (const f of ["settings.json", "settings.local.json"]) {
    try {
      const j = JSON.parse(readFileSync(join(root, ".claude", f), "utf8"));
      for (const k of Object.keys(j?.env ?? {})) keys.add(k);
    } catch {
      /* absent or unreadable settings: no keys */
    }
  }
  return keys;
}

/** `[mcp]` line when an HTTP MCP token var is not in the OS env; null when all are (or no .mcp.json). */
export function mcpTokenLine(root, env = process.env) {
  let mcp;
  try {
    mcp = JSON.parse(readFileSync(join(root, ".mcp.json"), "utf8"));
  } catch {
    return null;
  }
  const viaSettings = settingsEnvKeys(root);
  const unset = [];
  const settingsOnly = [];
  const helped = new Map();
  for (const [server, s] of Object.entries(mcp?.mcpServers ?? {}))
    helped.set(server, helperTokenVar(s));
  for (const { server, vars } of httpMcpTokenVars(mcp))
    for (const v of vars) {
      // A headersHelper (mcp-headers.mjs) reads this token from .env / the publisher file.
      if (!env[v] && helped.get(server) === v && presenceOf(root, [v], { osEnv: env }).present)
        continue;
      if (!env[v]) unset.push(`${v} (${server})`);
      else if (viaSettings.has(v)) settingsOnly.push(`${v} (${server})`);
    }
  if (!unset.length && !settingsOnly.length) return null;
  const what = [
    unset.length ? `unset: ${unset.join(", ")}` : "",
    settingsOnly.length
      ? `${settingsOnly.join(", ")} set only via settings env, which MCP never sees`
      : "",
  ]
    .filter(Boolean)
    .join("; ");
  return `[mcp] HTTP MCP token vars not in the OS environment (${what}). Claude Code fills .mcp.json \${VAR}s from the OS environment only, so those servers fail together (401). Fix: add the token to .env (a server with a headersHelper reads it from there; run node .playdreams/scripts/preflight.mjs to see where each resolves), or setx <VAR> "<token>" (Windows) or export it in your shell profile, then restart Claude Code.`;
}
