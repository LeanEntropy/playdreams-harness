// WHAT COUNTS AS KNOWLEDGE — the single classifier behind the consumption instrumentation.
//
// The harness ships a lot of prose an agent is *supposed* to read: agent-extensions, skills,
// contexts, personas, the doctrine, the design docs, memory. Registration is not liveness: a
// doc that exists, is listed in a persona and is never read teaches nobody. Counting reads is
// the only way to tell the two apart — and a count is only trustworthy if "is this file
// knowledge?" is ONE decidable function, not a regex re-invented at each call site.
//
// PURE module: node:fs/node:path only, no harness imports — the PostToolUse read hook loads it
// on a tool call that fires more often than any other, so it must stay cheap and cycle-free.
import { existsSync, readdirSync } from "node:fs";
import nodePath from "node:path";

/** The fixed vocabulary. `other` is not a kind — an unmatched path returns null. */
export const KNOWLEDGE_KINDS = [
  "extension",
  "skill",
  "context",
  "persona",
  "doctrine",
  "doc",
  "memory",
];

// THE RULE TABLE — data, not regex soup. Each rule is either an `exact` repo-relative path or a
// `dir` prefix (one `*` allowed, matching exactly one path segment) with an optional `ext`
// filter. Order matters only in that `exact` rules are consulted first.
export const KNOWLEDGE_RULES = [
  { kind: "doctrine", exact: "CLAUDE.md" },
  { kind: "doctrine", exact: ".playdreams/harness-doctrine.md" },
  { kind: "doctrine", exact: ".claude/engine-manual.md" },
  { kind: "memory", exact: "MEMORY.md" },
  // mcp-quick-reference.md and scripts-index.md live in here too — they are agent-extension
  // knowledge like the rest of the directory, not a separate category.
  { kind: "extension", dir: ".playdreams/agent-extensions", ext: ".md" },
  { kind: "extension", dir: ".playdreams/engines/*/agent-extensions", ext: ".md" },
  { kind: "skill", dir: ".playdreams/skills" },
  { kind: "skill", dir: ".claude/skills" },
  { kind: "skill", dir: ".playdreams/project-skills" },
  { kind: "context", dir: ".playdreams/contexts" },
  { kind: "context", dir: ".claude/contexts" },
  { kind: "persona", dir: ".playdreams/personas" },
  { kind: "persona", dir: ".claude/agents", ext: ".md" },
  { kind: "doc", dir: "docs", ext: ".md" },
  { kind: "memory", dir: ".playdreams/var/memory" },
];

/** Repo-relative form of `p`, or "" when it is outside `root`. Shared by both classifiers. */
function relativeTo(p, root) {
  const rel = normalizeRel(p);
  if (!rel) return "";
  const base = normalizeRel(root);
  if (!base || !nodePath.isAbsolute(rel.replaceAll("/", nodePath.sep))) return rel;
  const a = process.platform === "win32" ? rel.toLowerCase() : rel;
  const b = process.platform === "win32" ? base.toLowerCase() : base;
  return a.startsWith(`${b}/`) ? rel.slice(base.length + 1) : "";
}

// GAME CODE — not knowledge, but the OTHER half of the gap signal: a skill gap looks like "the
// agent asked for a recipe, got nothing, and then wrote the system by hand". Only the first half
// was observable; marking an authored game-code file makes the second half observable too, with
// one extension test and no new hook. Deliberately extension-only (a `gameDir` lookup would cost
// a read on a hot hook path), and deliberately exclusive of the harness's own trees.
export const GAME_CODE_EXTS = [".gd", ".cs", ".ts", ".tsx", ".tscn"];
const NOT_GAME_CODE = /^(?:\.playdreams|\.claude|_bmad|node_modules|\.worktrees|dist|build)\//;

/**
 * Classify one path as GAME CODE (`{rel}`) or not (`null`). Same input contract as
 * `classifyKnowledgePath`: an absolute path is resolved against `root`, a relative one is taken
 * as repo-relative. Test/spec files are excluded — a test is not the system it tests.
 */
export function classifyGameCodePath(p, root = "") {
  const rel = relativeTo(p, root);
  if (!rel || NOT_GAME_CODE.test(rel)) return null;
  if (/\.(?:test|spec)\.[A-Za-z]+$/.test(rel)) return null;
  return GAME_CODE_EXTS.some((e) => rel.endsWith(e)) ? { rel } : null;
}

/** Forward slashes, no `./` prefix, no doubled or trailing separators. */
export function normalizeRel(p) {
  return String(p ?? "")
    .replaceAll("\\", "/")
    .replace(/\/{2,}/g, "/")
    .replace(/^\.\//, "")
    .replace(/\/+$/, "");
}

// `dir` may contain one `*` standing for exactly one segment. Returns true when `rel` sits
// anywhere UNDER the (expanded) directory.
function underDir(rel, dir) {
  const d = dir.split("/");
  const r = rel.split("/");
  if (r.length <= d.length) return false;
  for (let i = 0; i < d.length; i++) if (d[i] !== "*" && d[i] !== r[i]) return false;
  return true;
}

/**
 * Classify one path. Accepts an absolute path (classified relative to `root`) or an already
 * repo-relative one. Returns `{kind, rel}` for knowledge, `null` for everything else — game
 * code, harness code, and any file outside `root`.
 */
export function classifyKnowledgePath(p, root = "") {
  const rel = relativeTo(p, root);
  if (!rel) return null;
  for (const r of KNOWLEDGE_RULES) if (r.exact === rel) return { kind: r.kind, rel };
  for (const r of KNOWLEDGE_RULES) {
    if (!r.dir || !underDir(rel, r.dir)) continue;
    if (r.ext && !rel.endsWith(r.ext)) continue;
    return { kind: r.kind, rel };
  }
  return null;
}

/** Every file under `dir`, repo-relative. Missing directories yield nothing (never throws). */
function walk(root, dir, out) {
  let entries;
  try {
    entries = readdirSync(nodePath.join(root, dir), { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) walk(root, rel, out);
    else out.push(rel);
  }
  return out;
}

// Expand a rule's single `*` against what is actually on disk.
function expandDirs(root, dir) {
  const i = dir.split("/").indexOf("*");
  if (i < 0) return [dir];
  const parts = dir.split("/");
  const parent = parts.slice(0, i).join("/");
  let entries;
  try {
    entries = readdirSync(nodePath.join(root, parent), { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isDirectory())
    .map((e) => [...parts.slice(0, i), e.name, ...parts.slice(i + 1)].join("/"));
}

/**
 * THE DENOMINATOR. Every knowledge file that exists in `root`, as `{rel, kind}`. Reads with a
 * count of zero are only meaningful against this list — it is what turns "we logged 40 reads"
 * into "these 60 docs were never opened once".
 */
export function knowledgeInventory(root = ".") {
  const seen = new Map();
  const add = (rel) => {
    const hit = classifyKnowledgePath(rel);
    if (hit && !seen.has(hit.rel)) seen.set(hit.rel, { rel: hit.rel, kind: hit.kind });
  };
  for (const r of KNOWLEDGE_RULES) {
    if (r.exact) {
      if (existsSync(nodePath.join(root, r.exact))) add(r.exact);
      continue;
    }
    for (const d of expandDirs(root, r.dir)) for (const f of walk(root, d, [])) add(f);
  }
  return [...seen.values()].sort((a, b) => a.rel.localeCompare(b.rel));
}
